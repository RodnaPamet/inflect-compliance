/**
 * Infleqt Audit 7b — the day of a stock count, on a phone and in Bulgarian, in the
 * browser from end to end. The client's stock list is sent, accepted and imported
 * through the product's own routes and jobs, and then the auditor:
 *
 *   draws a sample by value, after reading what the draw would give;
 *   counts in the store: a sum with the page's own * and +, saved line by line;
 *   goes on without a signal, has the page thrown away with three numbers waiting and one
 *   without its Save, and finds the four again;
 *   adds something that is on no card, corrects a number and says why;
 *   fills the memo of a place at the desk, and prints its sheet;
 *   reads the results of a second count, made for the day of the list: decides the one
 *   difference and concludes, and a manager of the firm reviews it.
 *
 * What the phone keeps has no name, code or place in it, and the page never shows a
 * figure of the book. A client reaches none of it. Every screen is held to the phone
 * invariants, and the four pages to `COUNT_ROUTES`' ratchet at both widths. The client
 * workspace is new for each run and removed after it.
 */
import { randomUUID } from 'node:crypto';
import type { BrowserContext, Page } from '@playwright/test';
import { test, expect } from './fixtures';
import { safeGoto, trackTenantForTeardown } from './e2e-utils';
import { runA11yScan } from './a11y-scan';
import { FIRM_SLUG, PARTNER, SAME_ORIGIN, addClient, signInClient, signedInContext } from './audit-firm-session';
import { created, expectThumbSized, holdScreen, onPhone, tenantApi } from './mobile-journey-support';
import { COUNT_BASELINE, COUNT_ROUTES, MOBILE_E2E_CONFIGS, fixedRouteKey } from './mobile-ratchet';
import { failingRoutes, holdInvariants, holdRatchet, measureShown } from './mobile-support';
import { runQueuedImport } from './queued-dataset-import';
import { addTenantMember } from './tenant-members';

const USER_MENU = '[data-testid="top-chrome-user-menu"]';
const LONG_NAME = 'Болт шестостенен поцинкован клас 8.8 с пълна резба за метални конструкции и машини';
const [NORTH, SOUTH] = ['Склад север', 'Склад юг'] as const;

/** Twelve items worth 100 to 1200, 7,800 together, in two warehouses. The dearest has the long name and a quantity nobody counts. */
function stockFile(): Buffer {
    const lines = Array.from({ length: 12 }, (_, i) => `А-${100 + i};${i === 11 ? LONG_NAME : `Артикул ${i}`};${i % 2 ? SOUTH : NORTH};${i === 11 ? 98765 : 10};${(i + 1) * 100}`);
    return Buffer.from(['Код;Име;Склад;Количество;Стойност', ...lines, ''].join('\n'));
}

/** The element on the page: Next can leave a second, hidden copy of a streamed page after `main`. */
const on = (page: Page, selector: string) => page.getByRole('main').locator(selector);
const go = (page: Page, path: string) => safeGoto(page, path, { waitUntil: 'domcontentloaded' });

test('a stock count is drawn, made on a phone without a signal, written up at the desk, decided, concluded and reviewed', async ({ browser }, testInfo) => {
    test.setTimeout(15 * 60_000);
    const uid = Date.now().toString(36);
    const slug = `mobile-count-${uid}`;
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
            const res = await page.request.post(`/api/org/${FIRM_SLUG}/tenants`, { data: { name: `Търговия с крепежи ${uid}`, slug }, headers: SAME_ORIGIN, failOnStatusCode: false });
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
        const person = await addClient(firm, browser, slug, 'MANAGER', testInfo, 'mobile-count');
        const clientSession = await signInClient(browser, testInfo, person, slug);
        keep(clientSession.ctx);
        const client = clientSession.page;
        const api = tenantApi(firm, slug);
        const audit = await created(await api('/audits', { title: 'Одит на годишния финансов отчет' }), 'the audit');

        let datasetId = '';
        await test.step('the stock list is sent, accepted, imported and added up', async () => {
            const request = await created(await api('/audits/evidence-requests', { auditId: audit.id, title: 'Наличности', requesteeIds: [person.ownerUserId], open: true }), 'the request');
            const at = `/api/t/${slug}/client/requests/${request.id}`;
            const item = await created(
                await client.request.post(`${at}/files`, { multipart: { file: { name: 'nalichnosti.csv', mimeType: 'text/csv', buffer: stockFile() } }, headers: { 'Sec-Fetch-Site': SAME_ORIGIN['Sec-Fetch-Site'] }, failOnStatusCode: false }),
                'the client’s file',
            );
            expect((await client.request.post(`${at}/submit`, { data: {}, headers: SAME_ORIGIN, failOnStatusCode: false })).ok()).toBe(true);
            const { submittedAt } = (await (await firm.request.get(`/api/t/${slug}/audits/evidence-requests/${request.id}`)).json()) as { submittedAt: string };
            expect((await api(`/audits/evidence-requests/${request.id}/transition`, { transition: 'ACCEPT', expectedSubmittedAt: submittedAt })).ok()).toBe(true);
            const column = (n: number, header: string) => ({ column: n, header });
            const dataset = await created(
                await api('/audits/datasets', {
                    itemId: item.id, datasetKind: 'STOCK_LIST', label: 'Наличности към края на годината', periodEnd: '2025-12-31', currency: 'EUR',
                    mapping: { itemCode: column(1, 'Код'), itemName: column(2, 'Име'), warehouse: column(3, 'Склад'), quantity: column(4, 'Количество'), amount: column(5, 'Стойност') },
                    reading: { headerLine: 1 },
                }),
                'the import',
            );
            datasetId = dataset.id;
            expect(await runQueuedImport(tenantId, dataset.id, { addUp: true })).toBe('READY');
        });

        await onPhone(firm, '360-light-bg', testInfo);

        let countPath = '';
        await test.step('draws a sample by value', async () => {
            await go(firm, `/t/${slug}/audits/inventory?audit=${audit.id}`);
            await on(firm, '#inventory-counts').click();
            await firm.waitForURL('**/audits/inventory/counts?**', { timeout: 60_000 });
            await firm.getByRole('main').getByRole('link', { name: 'Контролно преброяване' }).click();
            await firm.waitForURL('**/counts/new?**', { timeout: 60_000 });
            await expect(on(firm, '#count-tolerable')).toBeVisible({ timeout: 60_000 });
            await firm.fill('#count-label', 'Двата склада към края на годината');
            // 3,000 at a factor of 3.00 is a step of 1,000: three items are worth that or more.
            await firm.fill('#count-tolerable', '3 000');
            await expect(on(firm, '#count-estimate')).toContainText(/1\s?000,00 EUR/);
            await holdScreen(firm, 'the form of a draw');
            await runA11yScan(firm, 'the form of a draw', USER_MENU);
            await expectThumbSized(on(firm, '#count-start'), 'drawing the sample');
            await on(firm, '#count-start').click();
            await expect(on(firm, '#count-enter')).toBeVisible({ timeout: 90_000 });
            countPath = new URL(firm.url()).pathname;
            await holdScreen(firm, 'a test count');
            await runA11yScan(firm, 'a test count', USER_MENU);
        });

        const cards = on(firm, '[data-testid="count-line"]');
        const toCount = on(firm, '[data-testid="count-line"][data-state="TO_COUNT"]');
        await test.step('counts in the store, with a sum', async () => {
            await expectThumbSized(on(firm, '#count-enter'), 'counting');
            await on(firm, '#count-enter').click();
            await firm.waitForURL('**/enter**', { timeout: 60_000 });
            await expect(cards.first()).toBeVisible({ timeout: 60_000 });
            // The day of the count is this browser's today, so nothing is asked about it.
            await expect(on(firm, '#count-not-today')).toHaveCount(0);
            expect(await firm.getByRole('main').innerText()).not.toMatch(/98\s?765|1\s?200/);
            await holdScreen(firm, 'the cards of a count');
            await runA11yScan(firm, 'the cards of a count', USER_MENU);
            const first = toCount.first();
            const field = first.locator('input[inputmode="decimal"]').first();
            await field.fill('3');
            await first.getByRole('button', { name: 'Умножение' }).click();
            // The sign goes where the caret was, and the field keeps the keyboard.
            await expect(field).toBeFocused();
            await firm.keyboard.type('12');
            await first.getByRole('button', { name: 'Събиране' }).click();
            await firm.keyboard.type('4');
            await expect(field).toHaveValue('3*12+4');
            await expect(first).toContainText('40');
            await expect(firm.getByRole('dialog')).toHaveCount(0);
            await holdScreen(firm, 'a number being typed');
            const saveButton = first.getByRole('button', { name: 'Запишете' });
            await expectThumbSized(saveButton, 'saving a number');
            await saveButton.click();
            await expect(on(firm, '[data-testid="count-line"][data-state="COUNTED"]')).toHaveCount(1, { timeout: 30_000 });
            await expect(on(firm, '#count-waiting')).toHaveCount(0, { timeout: 30_000 });
        });

        await test.step('loses the signal, and then the page, with three numbers waiting', async () => {
            const entries = '**/entries';
            await firm.route(entries, (route) => route.abort());
            for (const n of ['5', '6', '7']) {
                const card = toCount.first();
                await card.locator('input[inputmode="decimal"]').first().fill(n);
                await card.getByRole('button', { name: 'Запишете' }).click();
            }
            await expect(on(firm, '#count-waiting')).toContainText('3 числа чакат');
            // One more is typed, and the phone goes into the pocket before its Save.
            const fourth = toCount.first();
            const id = await fourth.getAttribute('id');
            await fourth.locator('input[inputmode="decimal"]').first().fill('8');
            await expect(fourth).toContainText('Още не е записано');
            await holdScreen(firm, 'three numbers waiting');
            const stored = await firm.evaluate(() => JSON.stringify({ ...window.localStorage }));
            expect(stored.match(/inflect:unsent:/g)).toHaveLength(4);
            for (const said of ['Артикул', 'Болт', 'А-1', NORTH, SOUTH]) expect(stored).not.toContain(said);
            await firm.reload({ waitUntil: 'domcontentloaded' });
            await expect(on(firm, '#count-waiting')).toContainText('3 числа чакат', { timeout: 60_000 });
            await firm.unroute(entries);
            await on(firm, '#count-waiting-send').click();
            await expect(on(firm, '#count-waiting')).toContainText('1 число е въведено', { timeout: 30_000 });
            const typed = on(firm, `#${id}`);
            await expect(typed.locator('input[inputmode="decimal"]').first()).toHaveValue('8');
            await typed.getByRole('button', { name: 'Запишете' }).click();
            await expect(on(firm, '#count-waiting')).toHaveCount(0, { timeout: 30_000 });
            expect(await firm.evaluate(() => Object.keys(window.localStorage).filter((key) => key.startsWith('inflect:unsent:')))).toEqual([]);
        });

        await test.step('adds what is on no card, and corrects a number', async () => {
            await firm.fill('#count-search', 'Х-999');
            await expect(cards).toHaveCount(0);
            await on(firm, '#count-add-found').click();
            await expect(on(firm, '#count-found-code')).toHaveValue('Х-999');
            await firm.fill('#count-found-name', 'Кутия без етикет');
            await firm.fill('#count-found-place', NORTH);
            await firm.fill('#count-found-quantity', '2');
            await holdScreen(firm, 'something found in the store');
            await on(firm, '#count-found-save').click();
            await expect(on(firm, '#count-found')).toHaveCount(0, { timeout: 30_000 });
            await firm.fill('#count-search', 'Х-999');
            await expect(cards).toHaveCount(1);
            // Saving empties the search, so the first card is then another one.
            const box = cards.filter({ hasText: 'Х-999' });
            await box.getByRole('button', { name: 'Коригирайте' }).click();
            await box.locator('input[inputmode="decimal"]').first().fill('3');
            await box.getByText('Грешка при въвеждането').click();
            await holdScreen(firm, 'a number being corrected');
            await box.getByRole('button', { name: 'Запишете' }).click();
            await expect(box).toContainText('Грешка при въвеждането', { timeout: 30_000 });
            await expect(on(firm, '#count-waiting')).toHaveCount(0, { timeout: 30_000 });
        });

        await test.step('fills the memo of a place and prints its sheet', async () => {
            await go(firm, `${countPath}?tab=places`);
            const place = on(firm, '[data-testid="count-place"]').filter({ hasText: NORTH });
            await place.getByRole('button', { name: 'Попълнете' }).click({ timeout: 60_000 });
            await firm.fill('#count-place-lastReceiptNo', 'П-77');
            await firm.fill('#count-place-countedByNames', 'Иван Петров');
            await holdScreen(firm, 'the memo of a place');
            await runA11yScan(firm, 'the memo of a place', USER_MENU);
            await on(firm, '#count-place-save').click();
            await expect(place).toContainText('П-77', { timeout: 30_000 });
            await holdScreen(firm, 'the places of a count');
            const pdf = await firm.request.get(`/api/t/${slug}${countPath.replace(`/t/${slug}`, '')}/print`, { failOnStatusCode: false });
            expect([pdf.status(), (await pdf.body()).subarray(0, 4).toString()]).toEqual([200, '%PDF']);
        });

        let resultsPath = '';
        await test.step('decides the difference of a count made for the day of the list, and concludes', async () => {
            const at = '/audits/inventory/counts';
            const count = await created<{ id: string; lines: { id: string; code: string; bookQuantity: string }[] }>(
                await api(at, {
                    auditId: audit.id, label: 'Към деня на списъка', countedOn: '2025-12-31', countMoment: 'END_OF_DAY', commandKey: randomUUID(),
                    draw: { method: 'VALUE', datasetId, tolerable: '3000', certainty: 95, redrawReason: 'Първото преброяване е за друг ден' },
                }),
                'the second count',
            );
            // А-109 is worth 1,000, so it is taken for certain. Two of its ten are not there.
            for (const { id, code, bookQuantity } of count.lines) {
                const res = await api(`${at}/${count.id}/entries`, { lineId: id, kind: 'COUNTED', round: 1, knownParts: 0, typed: code === 'А-109' ? '8' : bookQuantity, countedOn: '2025-12-31', commandKey: randomUUID() });
                expect(res.ok(), `the number of ${code}`).toBe(true);
            }
            resultsPath = `/t/${slug}${at}/${count.id}?tab=results`;
            await go(firm, resultsPath);
            await expect(on(firm, '#count-verdict')).toContainText('Извадката не е достатъчна', { timeout: 60_000 });
            await expect(on(firm, '#count-figures')).toContainText(/завишени с 200,00 EUR/);
            await holdScreen(firm, 'the results of a count');
            await runA11yScan(firm, 'the results of a count', USER_MENU);
            // On a phone a line is a card: its button lies behind the text a finger lands on.
            await on(firm, '#count-results-table [data-row-id]').filter({ hasText: 'Артикул 9' }).click();
            await expect(firm.locator('#count-decision-form')).toBeVisible();
            await holdScreen(firm, 'one line of the results');
            await firm.locator('#count-decision-form').getByText('Стоки на път').click();
            await firm.fill('#count-decision-note', 'Стокова разписка 41 от 30 декември');
            await holdScreen(firm, 'a difference being decided');
            await runA11yScan(firm, 'a difference being decided', USER_MENU);
            await expectThumbSized(firm.locator('#count-decision-save'), 'saving a decision');
            await firm.locator('#count-decision-save').click();
            await expect(firm.locator('#count-line-decision')).toContainText('разписка 41', { timeout: 30_000 });
            await firm.keyboard.press('Escape');
            await expect(firm.getByRole('dialog')).toHaveCount(0);
            await expect(on(firm, '#count-verdict')).toContainText('извадката е достатъчна');
            await expect(on(firm, '#count-figures')).toContainText(/Преди вашите решения: .*200,00 EUR/);
            await firm.fill('#count-conclusion-text', 'Наличностите са верни в рамките на приетото.');
            await expectThumbSized(on(firm, '#count-conclude'), 'concluding');
            await on(firm, '#count-conclude').click();
            await expect(on(firm, '#count-conclusion-last')).toContainText('Непрегледано', { timeout: 30_000 });
            // Nobody reviews what they concluded themselves.
            await expect(on(firm, '#count-review')).toHaveCount(0);
        });

        await test.step('a manager of the firm reviews it', async () => {
            const manager = await addTenantMember(firm, browser, slug, 'ADMIN', testInfo, 'mobile-count-manager');
            const session = await signedInContext(browser, testInfo, manager);
            keep(session.ctx);
            await onPhone(session.page, '360-light-bg', testInfo);
            await go(session.page, resultsPath);
            await on(session.page, '#count-review').click({ timeout: 60_000 });
            await holdScreen(session.page, 'reviewing a conclusion');
            await session.page.getByRole('dialog').getByRole('button', { name: 'Отбележете като прегледано' }).click();
            await expect(on(session.page, '#count-conclusion-last')).toContainText('Прегледано от', { timeout: 30_000 });
            const workbook = await session.page.request.get(`/api/t/${slug}${resultsPath.replace(`/t/${slug}`, '').replace('?tab=results', '')}/export`, { failOnStatusCode: false });
            expect([workbook.status(), (await workbook.body()).subarray(0, 2).toString()]).toEqual([200, 'PK']);
            await go(session.page, `/t/${slug}/audits/inventory?audit=${audit.id}`);
            await expect(on(session.page, '#counts-to-conclude')).toContainText('1 контролно преброяване е без заключение', { timeout: 60_000 });
        });

        for (const config of MOBILE_E2E_CONFIGS) {
            await test.step(`the pages hold — ${config}`, async () => {
                await onPhone(firm, config, testInfo);
                const shown = [
                    { route: COUNT_ROUTES[0]!, at: `/t/${slug}/audits/inventory/counts?audit=${audit.id}`, has: '#counts-table [data-row-id]' },
                    { route: COUNT_ROUTES[1]!, at: `/t/${slug}/audits/inventory/counts/new?audit=${audit.id}`, has: '#count-tolerable' },
                    { route: COUNT_ROUTES[2]!, at: countPath, has: '#count-lines-table [data-row-id]' },
                    { route: COUNT_ROUTES[2]!, at: resultsPath, has: '#count-results-table' },
                    { route: COUNT_ROUTES[2]!, at: `${countPath}?tab=draw`, has: '#count-hits-table [data-row-id]' },
                    { route: COUNT_ROUTES[3]!, at: `${countPath}/enter`, has: '[data-testid="count-line"]' },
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
                holdRatchet('test counts', config, failingRoutes(counts), COUNT_BASELINE[config]);
            });
        }

        await test.step('the client reaches none of it', async () => {
            const res = await client.request.get(`/api/t/${slug}/audits/inventory/counts?auditId=${audit.id}`, { failOnStatusCode: false });
            expect(res.status()).toBe(403);
            await go(client, `${countPath}/enter`);
            await client.waitForURL(`**/t/${slug}/client`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
        });
    } finally {
        for (const ctx of contexts) await ctx.close().catch(() => undefined);
    }
});
