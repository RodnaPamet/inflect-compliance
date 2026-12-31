/**
 * Infleqt Audit 7c — a valuation, on a phone and in Bulgarian, in the browser from end to
 * end. The client's stock list and price list are sent, accepted and imported through the
 * product's own routes and jobs, and then the auditor:
 *
 *   starts a valuation, is told beside each answer what is missing, and says the costs;
 *   reads how much was tested and what is carried above what it can be sold for;
 *   opens an item, follows how its figure was worked out, and decides about it;
 *   concludes, and a manager of the firm reviews it.
 *
 * A client reaches none of it. Every screen is held to the phone invariants, and the three
 * pages to `VALUATION_ROUTES`' ratchet at both widths. The client workspace is new for each
 * run and removed after it.
 */
import type { BrowserContext, Page } from '@playwright/test';
import { test, expect } from './fixtures';
import { safeGoto, trackTenantForTeardown } from './e2e-utils';
import { runA11yScan } from './a11y-scan';
import { FIRM_SLUG, PARTNER, SAME_ORIGIN, addClient, signInClient, signedInContext } from './audit-firm-session';
import { created, expectThumbSized, holdScreen, onPhone, tenantApi } from './mobile-journey-support';
import { MOBILE_E2E_CONFIGS, VALUATION_BASELINE, VALUATION_ROUTES, fixedRouteKey } from './mobile-ratchet';
import { failingRoutes, holdInvariants, holdRatchet, measureShown } from './mobile-support';
import { runQueuedImport } from './queued-dataset-import';
import { addTenantMember } from './tenant-members';

const USER_MENU = '[data-testid="top-chrome-user-menu"]';
const LONG_NAME = 'Болт шестостенен поцинкован клас 8.8 с пълна резба за метални конструкции и машини';

const csv = (rows: string[]) => Buffer.from([...rows, ''].join('\n'));
/** Six items of ten pieces each, 2,700 together. */
const STOCK = csv(['Код;Име;Група;Количество;Стойност', ...[100, 200, 300, 400, 500, 1200].map((value, i) => `В-${i + 1};${i === 5 ? LONG_NAME : `Артикул ${i + 1}`};${i < 3 ? 'Крепежи' : 'Машини'};10;${value}`)]);
/** With VAT. The last sells for 100 without it, and carries 120; the third for 25, and carries 30. The fifth has no price. */
const PRICES = csv(['Код;Цена', 'В-1;240', 'В-2;240', 'В-3;30', 'В-4;240', 'В-6;120']);

/** The element on the page: Next can leave a second, hidden copy of a streamed page after `main`. */
const on = (page: Page, selector: string) => page.getByRole('main').locator(selector);
const go = (page: Page, path: string) => safeGoto(page, path, { waitUntil: 'domcontentloaded' });

test('a valuation is started on a phone, read, decided, concluded and reviewed', async ({ browser }, testInfo) => {
    test.setTimeout(15 * 60_000);
    const uid = Date.now().toString(36);
    const slug = `mobile-valuation-${uid}`;
    const contexts: BrowserContext[] = [];
    // Without a limit of its own a press on something covered waits for the whole test.
    const keep = (ctx: BrowserContext) => {
        ctx.setDefaultTimeout(60_000);
        contexts.push(ctx);
    };

    let tenantId = '';
    await test.step('the partner opens a client workspace for this run', async () => {
        const { ctx, page } = await signedInContext(browser, testInfo, PARTNER);
        try {
            const res = await page.request.post(`/api/org/${FIRM_SLUG}/tenants`, { data: { name: `Склад за крепежи ${uid}`, slug }, headers: SAME_ORIGIN, failOnStatusCode: false });
            tenantId = (await created<{ tenant: { id: string } }>(res, 'the client workspace')).tenant.id;
            // Removed when the whole run has ended, never here: removing a workspace signs its
            // people out everywhere, and the partner is signed in to other specs running now.
            trackTenantForTeardown({ tenantId, tenantSlug: slug });
        } finally {
            await ctx.close();
        }
    });

    try {
        const partnerSession = await signedInContext(browser, testInfo, PARTNER);
        keep(partnerSession.ctx);
        const firm = partnerSession.page;
        const person = await addClient(firm, browser, slug, 'MANAGER', testInfo, 'mobile-valuation');
        const clientSession = await signInClient(browser, testInfo, person, slug);
        keep(clientSession.ctx);
        const client = clientSession.page;
        const api = tenantApi(firm, slug);
        const audit = await created(await api('/audits', { title: 'Одит на годишния финансов отчет' }), 'the audit');

        await test.step('the stock list and the price list are sent, accepted, imported and added up', async () => {
            const request = await created(await api('/audits/evidence-requests', { auditId: audit.id, title: 'Наличности и цени', requesteeIds: [person.ownerUserId], open: true }), 'the request');
            const at = `/api/t/${slug}/client/requests/${request.id}`;
            const send = async (name: string, buffer: Buffer) =>
                created(
                    await client.request.post(`${at}/files`, { multipart: { file: { name, mimeType: 'text/csv', buffer } }, headers: { 'Sec-Fetch-Site': SAME_ORIGIN['Sec-Fetch-Site'] }, failOnStatusCode: false }),
                    `the client’s file ${name}`,
                );
            const [stock, prices] = [await send('nalichnosti.csv', STOCK), await send('ceni.csv', PRICES)];
            expect((await client.request.post(`${at}/submit`, { data: {}, headers: SAME_ORIGIN, failOnStatusCode: false })).ok()).toBe(true);
            const { submittedAt } = (await (await firm.request.get(`/api/t/${slug}/audits/evidence-requests/${request.id}`)).json()) as { submittedAt: string };
            expect((await api(`/audits/evidence-requests/${request.id}/transition`, { transition: 'ACCEPT', expectedSubmittedAt: submittedAt })).ok()).toBe(true);
            const column = (n: number, header: string) => ({ column: n, header });
            const shared = { periodEnd: '2025-12-31', currency: 'EUR', reading: { headerLine: 1 } };
            for (const body of [
                { ...shared, itemId: stock.id, datasetKind: 'STOCK_LIST', label: 'Наличности към края на годината', mapping: { itemCode: column(1, 'Код'), itemName: column(2, 'Име'), productGroup: column(3, 'Група'), quantity: column(4, 'Количество'), amount: column(5, 'Стойност') } },
                { ...shared, itemId: prices.id, datasetKind: 'PRICE_LIST', label: 'Ценова листа за магазините', vatBasis: 'INCLUDED', mapping: { itemCode: column(1, 'Код'), unitPrice: column(2, 'Цена') } },
            ]) {
                const dataset = await created(await api('/audits/datasets', body), `the import of ${body.label}`);
                expect(await runQueuedImport(tenantId, dataset.id, { addUp: true })).toBe('READY');
            }
        });

        await onPhone(firm, '360-light-bg', testInfo);

        let runAt = '';
        await test.step('starts a valuation, and is told beside each answer what is missing', async () => {
            await go(firm, `/t/${slug}/audits/inventory?audit=${audit.id}`);
            await expect(on(firm, '#inventory-about-list')).toBeVisible({ timeout: 60_000 });
            await go(firm, `/t/${slug}/audits/inventory/valuation?audit=${audit.id}`);
            await firm.getByRole('main').getByRole('link', { name: 'Оценка', exact: true }).click();
            await firm.waitForURL('**/valuation/new?**', { timeout: 60_000 });
            await expect(on(firm, '#valuation-discount')).toBeVisible({ timeout: 60_000 });
            await holdScreen(firm, 'the form of a valuation');
            await runA11yScan(firm, 'the form of a valuation', USER_MENU);
            await expectThumbSized(on(firm, '#valuation-make'), 'starting the valuation');
            await on(firm, '#valuation-make').click();
            await expect(on(firm, '#valuation-selling-cost-error')).toBeVisible();
            await expect(on(firm, '#valuation-selling-vat')).toBeFocused();
            await holdScreen(firm, 'the form with what is missing');
            await firm.fill('#valuation-selling-vat', '20');
            await firm.fill('#valuation-discount', '0');
            await firm.fill('#valuation-selling-cost', '10');
            await firm.fill('#valuation-completion-cost', '0');
            await on(firm, '#valuation-make').click();
            await expect(on(firm, '#valuation-found')).toBeVisible({ timeout: 90_000 });
            runAt = new URL(firm.url()).pathname;
        });

        await test.step('reads what was found and what was not tested', async () => {
            // 1,200 less 900, and 300 less 225.
            await expect(on(firm, '#valuation-above')).toContainText(/375,00 EUR/);
            await expect(on(firm, '#valuation-tested')).toContainText(/2\s?200,00 EUR/);
            await expect(on(firm, '#valuation-sold')).toContainText('Не се знае');
            await expect(on(firm, '#valuation-not-tested')).toContainText(/500,00 EUR/);
            await expect(on(firm, '#valuation-materials')).toContainText('Материалите за производство');
            await holdScreen(firm, 'the result of a valuation');
            await runA11yScan(firm, 'the result of a valuation', USER_MENU);
        });

        await test.step('opens an item, follows its figure and decides', async () => {
            // On a phone a line is a card: its button lies behind the text a finger lands on.
            await on(firm, '#valuation-table [data-row-id]').filter({ hasText: 'Болт шестостенен' }).click();
            const steps = firm.locator('#valuation-steps-selling li');
            await expect(steps).toHaveCount(5);
            await expect(steps.nth(1)).toContainText(/120,00 ÷ 1,2 = 100,00 EUR/);
            await expect(steps.nth(4)).toContainText(/= 300,00 EUR/);
            await holdScreen(firm, 'an item of a valuation');
            await firm.locator('#valuation-decision-form').getByText('Цената не е обичайна').click();
            await firm.fill('#valuation-decision-note', 'Договор 7 е с друга цена');
            await holdScreen(firm, 'a difference being decided');
            await runA11yScan(firm, 'a difference being decided', USER_MENU);
            await expectThumbSized(firm.locator('#valuation-decision-save'), 'saving a decision');
            await firm.locator('#valuation-decision-save').click();
            await expect(firm.locator('#valuation-item-decision')).toContainText('Договор 7', { timeout: 30_000 });
            await firm.keyboard.press('Escape');
            await expect(firm.getByRole('dialog')).toHaveCount(0);
        });

        await test.step('concludes, and cannot review that', async () => {
            await expect(on(firm, '#valuation-conclusion-open')).toContainText('1');
            await firm.fill('#valuation-conclusion-text', 'Един артикул се отчита за повече, отколкото може да се продаде.');
            await expectThumbSized(on(firm, '#valuation-conclude'), 'concluding');
            await on(firm, '#valuation-conclude').click();
            await expect(on(firm, '#valuation-conclusion-last')).toContainText('Непрегледано', { timeout: 30_000 });
            await expect(on(firm, '#valuation-review')).toHaveCount(0);
        });

        await test.step('a manager of the firm reviews it', async () => {
            const manager = await addTenantMember(firm, browser, slug, 'ADMIN', testInfo, 'mobile-valuation-manager');
            const session = await signedInContext(browser, testInfo, manager);
            keep(session.ctx);
            await onPhone(session.page, '360-light-bg', testInfo);
            await go(session.page, runAt);
            await on(session.page, '#valuation-review').click({ timeout: 60_000 });
            await holdScreen(session.page, 'reviewing a conclusion');
            await session.page.getByRole('dialog').getByRole('button', { name: 'Отбележете като прегледано' }).click();
            await expect(on(session.page, '#valuation-conclusion-last')).toContainText('Прегледано от', { timeout: 30_000 });
            const workbook = await session.page.request.get(`/api/t/${slug}${runAt.replace(`/t/${slug}`, '').replace('/valuation/', '/runs/')}/export`, { failOnStatusCode: false });
            expect([workbook.status(), (await workbook.body()).subarray(0, 2).toString()]).toEqual([200, 'PK']);
            await go(session.page, `/t/${slug}/audits/inventory?audit=${audit.id}`);
            await expect(on(session.page, '#inventory-valuation')).toContainText(/375,00 EUR/, { timeout: 60_000 });
        });

        for (const config of MOBILE_E2E_CONFIGS) {
            await test.step(`the pages hold — ${config}`, async () => {
                await onPhone(firm, config, testInfo);
                const shown = [
                    { route: VALUATION_ROUTES[0]!, at: `/t/${slug}/audits/inventory/valuation?audit=${audit.id}`, has: '#valuations-table [data-row-id]' },
                    { route: VALUATION_ROUTES[1]!, at: `/t/${slug}/audits/inventory/valuation/new?audit=${audit.id}`, has: '#valuation-discount' },
                    { route: VALUATION_ROUTES[2]!, at: runAt, has: '#valuation-table [data-row-id]' },
                ];
                const counts = [];
                for (const { route, at, has } of shown) {
                    await go(firm, at);
                    // The page's own data, or the measurement is of a page still loading.
                    await expect(on(firm, has).first()).toBeVisible({ timeout: 60_000 });
                    const measured = await measureShown(firm);
                    holdInvariants(fixedRouteKey(route), config, measured.raw);
                    counts.push(measured.counts);
                }
                holdRatchet('valuations', config, failingRoutes(counts), VALUATION_BASELINE[config]);
            });
        }

        await test.step('the client reaches none of it', async () => {
            const res = await client.request.get(`/api/t/${slug}/audits/inventory/runs?auditId=${audit.id}&procedure=VALUATION`, { failOnStatusCode: false });
            expect(res.status()).toBe(403);
            await go(client, runAt);
            await client.waitForURL(`**/t/${slug}/client`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
        });
    } finally {
        for (const ctx of contexts) await ctx.close().catch(() => undefined);
    }
});
