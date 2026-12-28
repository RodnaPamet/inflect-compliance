/**
 * Infleqt Audit 7a — the inventory register on a phone, in Bulgarian, in the
 * browser from end to end. The client's stock list is sent, accepted and imported
 * through the product's own routes and jobs (`mobile-client-data.spec.ts` does that
 * on the screens), and then the auditor:
 *
 *   opens the inventory from the menu, which marks it and not the audits;
 *   records the balance in the accounts and sees the difference;
 *   finds an item by a part of its name, and opens its rows;
 *   finds a code typed with a Latin letter in place of the client's Cyrillic one;
 *   puts the largest value first, and asks the client for prices.
 *
 * A client reaches none of it. Every screen on the way is held to the phone
 * invariants, and the page to `INVENTORY_ROUTES`' ratchet at both widths. The
 * client workspace is new for each run and removed at the end.
 */
import type { BrowserContext, Page } from '@playwright/test';
import { test, expect } from './fixtures';
import { safeGoto } from './e2e-utils';
import { runA11yScan } from './a11y-scan';
import { FIRM_SLUG, PARTNER, SAME_ORIGIN, addClient, signInClient, signedInContext } from './audit-firm-session';
import { created, expectThumbSized, holdScreen, onPhone, tenantApi } from './mobile-journey-support';
import { INVENTORY_BASELINE, INVENTORY_ROUTES, MOBILE_E2E_CONFIGS, fixedRouteKey } from './mobile-ratchet';
import { failingRoutes, holdInvariants, holdRatchet, measureShown } from './mobile-support';
import { runQueuedImport } from './queued-dataset-import';

const USER_MENU = '[data-testid="top-chrome-user-menu"]';
const LONG_NAME = 'Болт шестостенен поцинкован клас 8.8 с пълна резба за метални конструкции и машини';

/** Sixty items worth 1 to 60, one of them with a long name, one without a cost. */
function stockFile(): Buffer {
    const lines = Array.from({ length: 60 }, (_, i) => `А-${100 + i};${i === 7 ? LONG_NAME : `Артикул ${i}`};${i % 2 ? 'Крепежи' : ''};1;${i === 3 ? '' : i + 1}`);
    return Buffer.from(['Код;Име;Група;Количество;Стойност', ...lines, ''].join('\n'));
}
/** Another list of the same day, for the same accounts. */
const SHOP = Buffer.from(['Код;Име;Група;Количество;Стойност', 'М-1;Каса;;1;5', ''].join('\n'));
/** 1 to 60, less the one without a cost. */
const TOTAL = (60 * 61) / 2 - 4;

/** The element on the page: Next can leave a second, hidden copy of a streamed page after `main`. */
const on = (page: Page, selector: string) => page.getByRole('main').locator(selector);
const go = (page: Page, path: string) => safeGoto(page, path, { waitUntil: 'domcontentloaded' });

test('a client’s stock list is compared to the accounts and read item by item on a phone', async ({ browser }, testInfo) => {
    test.setTimeout(10 * 60_000);
    const uid = Date.now().toString(36);
    const slug = `mobile-stock-${uid}`;
    const contexts: BrowserContext[] = [];

    let tenantId = '';
    await test.step('the partner opens a client workspace for this run', async () => {
        const { ctx, page } = await signedInContext(browser, testInfo, PARTNER);
        try {
            const res = await page.request.post(`/api/org/${FIRM_SLUG}/tenants`, { data: { name: `Търговия с крепежи ${uid}`, slug }, headers: SAME_ORIGIN, failOnStatusCode: false });
            tenantId = (await created<{ tenant: { id: string } }>(res, 'the client workspace')).tenant.id;
        } finally {
            await ctx.close();
        }
    });

    try {
        const partnerSession = await signedInContext(browser, testInfo, PARTNER);
        contexts.push(partnerSession.ctx);
        const firm = partnerSession.page;
        const person = await addClient(firm, browser, slug, 'MANAGER', testInfo, 'mobile-stock');
        const clientSession = await signInClient(browser, testInfo, person, slug);
        contexts.push(clientSession.ctx);
        const client = clientSession.page;
        const api = tenantApi(firm, slug);
        const audit = await created(await api('/audits', { title: 'Одит на годишния финансов отчет' }), 'the audit');

        // The shop's list first: the page opens on the newest of the same day.
        for (const [name, label, file] of [['Магазин', 'Наличности в магазина към края на годината', SHOP], ['Наличности', 'Наличности по склад към края на годината', stockFile()]] as const) await test.step(`a stock list is sent, accepted, imported and added up: ${name}`, async () => {
            const request = await created(await api('/audits/evidence-requests', { auditId: audit.id, title: name, requesteeIds: [person.ownerUserId], open: true }), 'the request');
            const { 'Sec-Fetch-Site': sameOrigin } = SAME_ORIGIN;
            const at = `/api/t/${slug}/client/requests/${request.id}`;
            const item = await created(
                await client.request.post(`${at}/files`, { multipart: { file: { name: 'nalichnosti.csv', mimeType: 'text/csv', buffer: file } }, headers: { 'Sec-Fetch-Site': sameOrigin }, failOnStatusCode: false }),
                'the client’s file',
            );
            expect((await client.request.post(`${at}/submit`, { data: {}, headers: SAME_ORIGIN, failOnStatusCode: false })).ok()).toBe(true);
            const { submittedAt } = (await (await firm.request.get(`/api/t/${slug}/audits/evidence-requests/${request.id}`)).json()) as { submittedAt: string };
            expect((await api(`/audits/evidence-requests/${request.id}/transition`, { transition: 'ACCEPT', expectedSubmittedAt: submittedAt })).ok()).toBe(true);
            const column = (n: number, header: string) => ({ column: n, header });
            const dataset = await created(
                await api('/audits/datasets', {
                    itemId: item.id, datasetKind: 'STOCK_LIST', label, periodEnd: '2025-12-31', currency: 'EUR',
                    mapping: { itemCode: column(1, 'Код'), itemName: column(2, 'Име'), productGroup: column(3, 'Група'), quantity: column(4, 'Количество'), amount: column(5, 'Стойност') },
                    reading: { headerLine: 1 },
                }),
                'the import',
            );
            expect(await runQueuedImport(tenantId, dataset.id, { addUp: true })).toBe('READY');
        });

        await onPhone(firm, '360-light-bg', testInfo);

        await test.step('opens the inventory from the menu', async () => {
            await go(firm, `/t/${slug}/audits`);
            await firm.getByTestId('nav-toggle').first().click();
            const entry = firm.getByRole('dialog').locator(`a[href="/t/${slug}/audits/inventory"]`);
            await entry.click();
            await firm.waitForURL('**/audits/inventory**', { timeout: 60_000 });
            await expect(on(firm, '#inventory-table')).toContainText('А-100', { timeout: 60_000 });
            await holdScreen(firm, 'the inventory register');
            await runA11yScan(firm, 'the inventory register', USER_MENU);
        });

        await test.step('records the balance in the accounts', async () => {
            await expect(on(firm, '#inventory-ledger')).toContainText('Не е съпоставено');
            await expectThumbSized(on(firm, '#inventory-record-balance'), 'recording the balance');
            await on(firm, '#inventory-record-balance').click();
            await firm.fill('#inventory-balance-accounts', '302, 303');
            await firm.fill('#inventory-balance-amount', `${TOTAL + 10},00`);
            await firm.fill('#inventory-balance-source', 'Оборотна ведомост към 31.12.2025');
            await expect(firm.getByRole('dialog')).toContainText('10,00 EUR по-малко');
            // The other list of the day is ticked by its whole row, a thumb high.
            const shop = firm.locator('#inventory-balance-lists label').filter({ hasText: 'в магазина' });
            expect((await shop.boundingBox())!.height).toBeGreaterThanOrEqual(44);
            await shop.getByText('в магазина').click();
            await expect(firm.getByRole('dialog')).toContainText('5,00 EUR по-малко');
            await holdScreen(firm, 'the balance in the accounts');
            await runA11yScan(firm, 'the balance in the accounts', USER_MENU);
            await firm.click('#inventory-balance-save');
            await expect(on(firm, '#inventory-difference')).toContainText('-5,00 EUR', { timeout: 30_000 });
            await on(firm, '#inventory-balance-details').click();
            await expect(on(firm, '#inventory-balance-from')).toContainText('302, 303');
            await holdScreen(firm, 'where the balance is from');
        });

        await test.step('finds an item by a part of its name and opens its rows', async () => {
            await go(firm, `/t/${slug}/audits/inventory?audit=${audit.id}&q=${encodeURIComponent('поцинкован')}`);
            await expect(on(firm, '#inventory-table [data-row-id]')).toHaveCount(1, { timeout: 60_000 });
            await on(firm, '#inventory-table [data-row-id]').click();
            await expect(firm.locator('#inventory-item-rows')).toContainText('9', { timeout: 30_000 });
            await expect(firm).toHaveURL(/[?&]item=/);
            await holdScreen(firm, 'an item of the register');
            await runA11yScan(firm, 'an item of the register', USER_MENU);
            await firm.keyboard.press('Escape');
        });

        await test.step('finds a code typed with a Latin letter in place of the Cyrillic one', async () => {
            await go(firm, `/t/${slug}/audits/inventory?audit=${audit.id}&q=A-107`);
            await expect(on(firm, '#inventory-look-alikes')).toBeVisible({ timeout: 60_000 });
            await expect(on(firm, '#inventory-table [data-row-id]')).toHaveCount(1);
        });

        await test.step('puts the largest value first, and asks the client for prices', async () => {
            await go(firm, `/t/${slug}/audits/inventory?audit=${audit.id}&order=value`);
            await expect(on(firm, '#inventory-table [data-row-id]').first()).toContainText('А-159', { timeout: 60_000 });
            await on(firm, '#inventory-more').click();
            await expect(on(firm, '#inventory-table [data-row-id]')).toHaveCount(60, { timeout: 30_000 });
            // The item without a cost is last, and is not shown as worth nothing.
            await expect(on(firm, '#inventory-table [data-row-id]').last()).toContainText('Няма стойност');
            await on(firm, '#inventory-readiness-open').click();
            await holdScreen(firm, 'what the data is enough for');
            await on(firm, '#inventory-ask-VALUATION').click();
            await firm.waitForURL(/\/audits\/requests\/new\?/, { timeout: 60_000 });
            await expect(on(firm, 'input[value="Продажни цени или доставни цени"]')).toBeVisible({ timeout: 60_000 });
        });

        for (const config of MOBILE_E2E_CONFIGS) {
            await test.step(`the page holds — ${config}`, async () => {
                await onPhone(firm, config, testInfo);
                const key = fixedRouteKey(INVENTORY_ROUTES[0]!);
                await go(firm, `/t/${slug}/audits/inventory?audit=${audit.id}`);
                // The page's own data, or the measurement is of a page still loading.
                await expect(on(firm, '#inventory-readiness-open')).toBeVisible({ timeout: 60_000 });
                await expect(on(firm, '#inventory-table [data-row-id]').first()).toBeVisible({ timeout: 60_000 });
                const closed = await measureShown(firm);
                holdInvariants(key, config, closed.raw);
                await on(firm, '#inventory-readiness-open').click();
                await expect(on(firm, '#inventory-ask-VALUATION')).toBeVisible();
                const opened = await measureShown(firm);
                holdInvariants(key, config, opened.raw);
                holdRatchet('inventory', config, failingRoutes([closed.counts, opened.counts]), INVENTORY_BASELINE[config]);
            });
        }

        await test.step('the client reaches none of it', async () => {
            const res = await client.request.get(`/api/t/${slug}/audits/inventory/readiness?auditId=${audit.id}`, { failOnStatusCode: false });
            expect(res.status()).toBe(403);
            await go(client, `/t/${slug}/audits/inventory`);
            await client.waitForURL(`**/t/${slug}/client`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
        });
    } finally {
        for (const ctx of contexts) await ctx.close().catch(() => undefined);
        if (tenantId) {
            const { ctx, page } = await signedInContext(browser, testInfo, PARTNER);
            try {
                await page.request.delete(`/api/org/${FIRM_SLUG}/tenants/${tenantId}`, { headers: SAME_ORIGIN, failOnStatusCode: false });
            } finally {
                await ctx.close();
            }
        }
    }
});
