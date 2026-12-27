/**
 * Infleqt Audit 6b — a client's file becomes data of the audit, on a phone, in
 * Bulgarian, in the browser from end to end:
 *
 *   client    uploads the year's sales on the request and submits it;
 *   auditor   accepts the request, starts the import from the file's row, picks
 *             the wrong column for the amount, and imports;
 *             reads why it was refused, goes back with everything still filled
 *             in, picks the right column, and imports;
 *             sees the totals and the rows, and the delete question.
 *
 * The harness runs no worker, so each queued import is run by the job's own body
 * (`run-queued-dataset-import.ts`). Every screen on the way is held to the phone
 * invariants, and the pages themselves to `CLIENT_DATA_ROUTES`' ratchet at both
 * widths. Three of them are scanned with axe here, because no other spec has them
 * in these states. The client workspace is new for each run and removed at the end, as
 * `client-exchange.spec.ts` does.
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { BrowserContext, Page } from '@playwright/test';
import { test, expect } from './fixtures';
import type { MetricCounts } from '../../scripts/mobile-audit/measure';
import { safeGoto, selectComboboxOption } from './e2e-utils';
import { runA11yScan } from './a11y-scan';
import { FIRM_SLUG, PARTNER, SAME_ORIGIN, addClient, signInClient, signedInContext } from './audit-firm-session';
import { created, expectThumbSized, holdScreen, onPhone, tenantApi } from './mobile-journey-support';
import { CLIENT_DATA_BASELINE, CLIENT_DATA_ROUTES, MOBILE_E2E_CONFIGS, fixedRouteKey } from './mobile-ratchet';
import { failingRoutes, holdInvariants, holdRatchet, measureRoute } from './mobile-support';

const run = promisify(execFile);
const ROWS = 40;
/** Initials are no part of its name, on every page: `pm-workspace.ts` leaves it out for the same reason. */
const USER_MENU = '[data-testid="top-chrome-user-menu"]';
const FILE_NAME = 'prodazhbi_po_artikuli_i_dokumenti_vsichki_magazini_ot_skladovata_programa.csv';
const pad = (n: number) => String(n).padStart(2, '0');

/** Sales of this month. The note is a number at first, so only the whole file shows that it is not the amount. */
function salesFile(now: Date): Buffer {
    const month = `${pad(now.getMonth() + 1)}.${now.getFullYear()}`;
    const lines = Array.from({ length: ROWS }, (_, i) => `А-${100 + i};${pad((i % 28) + 1)}.${month};1;${i < 30 ? i + 1 : 'рекламация'};2,50`);
    return Buffer.from(['Код;Дата;Количество;Бележка;Оборот', ...lines, ''].join('\n'));
}

/** The element on the page: Next can leave a second, hidden copy of a streamed page after `main`. */
const on = (page: Page, selector: string) => page.getByRole('main').locator(selector);
const go = (page: Page, path: string) => safeGoto(page, path, { waitUntil: 'domcontentloaded' });

async function pickDay(page: Page, id: string, day: string): Promise<void> {
    await on(page, `#${id}`).click();
    await page.locator(`[data-day="${day}"]:not([data-outside])`).click();
    await expect(page.getByTestId('calendar')).toBeHidden();
}

async function runImport(tenantId: string, datasetId: string): Promise<string> {
    const { stdout } = await run(process.execPath, ['--import', 'tsx', 'tests/e2e/run-queued-dataset-import.ts', tenantId, datasetId], {
        timeout: 180_000,
        maxBuffer: 32 * 1024 * 1024,
        env: {
            ...process.env,
            NODE_ENV: 'test',
            SKIP_ENV_VALIDATION: '1',
            // The key the web tier sealed the request's texts with.
            DATA_ENCRYPTION_KEY: process.env.DATA_ENCRYPTION_KEY ?? 'e2e-deterministic-test-encryption-key-32+-chars',
        },
    });
    const line = stdout.split('\n').find((l) => l.startsWith('RUN_OUTCOME ')) ?? 'RUN_OUTCOME {}';
    return (JSON.parse(line.slice('RUN_OUTCOME '.length)) as { status?: string }).status ?? '';
}

test('a client’s file is uploaded, accepted, refused, corrected and imported on a phone', async ({ browser }, testInfo) => {
    test.setTimeout(10 * 60_000);
    const uid = Date.now().toString(36);
    const slug = `mobile-data-${uid}`;
    const contexts: BrowserContext[] = [];
    const now = new Date();
    const month = `${now.getFullYear()}-${pad(now.getMonth() + 1)}`;

    let tenantId = '';
    await test.step('the partner opens a client workspace for this run', async () => {
        const { ctx, page } = await signedInContext(browser, testInfo, PARTNER);
        try {
            const res = await page.request.post(`/api/org/${FIRM_SLUG}/tenants`, {
                data: { name: `Търговско дружество за внос и дистрибуция ${uid}`, slug },
                headers: SAME_ORIGIN,
                failOnStatusCode: false,
            });
            tenantId = (await created<{ tenant: { id: string } }>(res, 'the client workspace')).tenant.id;
        } finally {
            await ctx.close();
        }
    });

    try {
        // A fresh sign-in, so the session's memberships carry the new workspace.
        const partnerSession = await signedInContext(browser, testInfo, PARTNER);
        contexts.push(partnerSession.ctx);
        const firm = partnerSession.page;
        const person = await addClient(firm, browser, slug, 'MANAGER', testInfo, 'mobile-data');
        const clientSession = await signInClient(browser, testInfo, person, slug);
        contexts.push(clientSession.ctx);
        const client = clientSession.page;
        const api = tenantApi(firm, slug);
        const audit = await created(await api('/audits', { title: 'Одит на годишния финансов отчет и консолидацията' }), 'the audit');
        const request = await created(
            await api('/audits/evidence-requests', { auditId: audit.id, title: 'Продажби по артикули и документи за годината', requesteeIds: [person.ownerUserId], open: true }),
            'the request',
        );
        await onPhone(firm, '360-light-bg', testInfo);
        await onPhone(client, '360-light-bg', testInfo);

        await test.step('the client uploads the file and submits', async () => {
            await go(client, `/t/${slug}/client/requests/${request.id}`);
            await expect(on(client, '#client-request-submit')).toBeVisible({ timeout: 60_000 });
            await client.setInputFiles('#client-request-file', { name: FILE_NAME, mimeType: 'text/csv', buffer: salesFile(now) });
            await client.click('#client-request-upload-submit');
            await expect(on(client, '#client-request-items-list [data-testid="request-item"]')).toHaveCount(1, { timeout: 60_000 });
            await client.click('#client-request-submit');
            await client.click('#client-request-submit-confirm');
            await expect(on(client, '#client-request-submit')).toHaveCount(0, { timeout: 30_000 });
        });

        await test.step('the auditor accepts it and starts from the file', async () => {
            await go(firm, `/t/${slug}/audits/requests/${request.id}`);
            await expect(on(firm, '[id^="evidence-request-import-"]')).toHaveCount(0);
            await on(firm, '#evidence-request-accept').click({ timeout: 60_000 });
            await firm.locator('[data-modal-confirm]').first().click();
            const link = on(firm, '[id^="evidence-request-import-"]');
            await expect(link).toBeVisible({ timeout: 60_000 });
            await holdScreen(firm, 'accepted request with a file');
            await link.click();
            await firm.waitForURL(/\/audits\/datasets\/new\?item=/, { timeout: 60_000 });
            await expect(on(firm, '#client-data-kind')).toBeVisible({ timeout: 60_000 });
        });
        const importUrl = firm.url();

        const datasetFrom = async (): Promise<string> => {
            await expectThumbSized(on(firm, '#client-data-start'), 'the import form');
            await on(firm, '#client-data-start').click();
            await firm.waitForURL(/\/audits\/datasets\/(?!new)[^/?]+$/, { timeout: 60_000 });
            await expect(on(firm, '#client-data-running')).toBeVisible({ timeout: 60_000 });
            return firm.url().split('/').at(-1)!;
        };

        const refusedId = await test.step('says what the file is, with the wrong column for the amount', async () => {
            await on(firm, '#client-data-kind-SALES_LINES').click();
            await pickDay(firm, 'client-data-from', `${month}-01`);
            await pickDay(firm, 'client-data-to', `${month}-28`);
            await expect(on(firm, '#client-data-column-itemCode')).toContainText('Код');
            await expect(on(firm, '#client-data-start')).toBeDisabled();
            await selectComboboxOption(firm, 'client-data-column-amount', 'Бележка');
            await selectComboboxOption(firm, 'client-data-currency', /EUR/);
            await on(firm, '#client-data-vat-EXCLUDED').click();
            await expect(firm.getByTestId('client-data-sample').first()).toContainText('А-100');
            await holdScreen(firm, 'the import form, answered');
            await runA11yScan(firm, 'the import form', USER_MENU);
            const id = await datasetFrom();
            await holdScreen(firm, 'an import that waits');
            return id;
        });

        await test.step('is refused, and is told where and why', async () => {
            expect(await runImport(tenantId, refusedId)).toBe('REFUSED');
            // The page asks again by itself.
            await expect(on(firm, '#client-data-groups')).toContainText('Бележка', { timeout: 30_000 });
            await expect(on(firm, '#client-data-refusals')).toContainText('рекламация');
            const list = await firm.request.get((await on(firm, '#client-data-refusals-download').getAttribute('href'))!);
            expect(list.status()).toBe(200);
            expect((await list.text()).split('рекламация').length - 1).toBe(ROWS - 30);
            await holdScreen(firm, 'a refused import');
            await runA11yScan(firm, 'a refused import', USER_MENU);
        });

        const completeId = await test.step('corrects the column, and everything else is still filled in', async () => {
            await on(firm, '#client-data-again').click();
            await firm.waitForURL(/[?&]from=/, { timeout: 60_000 });
            await expect(on(firm, '#client-data-column-amount')).toContainText('Бележка', { timeout: 60_000 });
            await selectComboboxOption(firm, 'client-data-column-amount', 'Оборот');
            const id = await datasetFrom();
            expect(await runImport(tenantId, id)).toBe('COMPLETE');
            await expect(on(firm, '#client-data-totals')).toBeVisible({ timeout: 30_000 });
            // 40 lines of 2.50: the sum, not a float's idea of it.
            await expect(on(firm, '#client-data-detail')).toContainText('100,00 EUR');
            await expect(firm.getByTestId('client-data-rows').first()).toContainText('А-100');
            await holdScreen(firm, 'a complete import');
            await on(firm, '#client-data-delete').click();
            await expect(firm.locator('[data-modal-confirm]').first()).toBeVisible();
            await holdScreen(firm, 'the delete question');
            await firm.keyboard.press('Escape');
            return id;
        });

        for (const config of MOBILE_E2E_CONFIGS) {
            await test.step(`the pages hold — ${config}`, async () => {
                await onPhone(firm, config, testInfo);
                const urls: Readonly<Record<string, string>> = {
                    '/t/[tenantSlug]/audits/datasets': `/t/${slug}/audits/datasets?audit=${audit.id}`,
                    '/t/[tenantSlug]/audits/datasets/new': `${new URL(importUrl).pathname}?audit=${audit.id}`,
                    '/t/[tenantSlug]/audits/datasets/[datasetId]': `/t/${slug}/audits/datasets/${completeId}`,
                };
                const drawn: Readonly<Record<string, string>> = {
                    '/t/[tenantSlug]/audits/datasets': '#client-data-table',
                    '/t/[tenantSlug]/audits/datasets/new': '#client-data-files',
                    '/t/[tenantSlug]/audits/datasets/[datasetId]': '#client-data-totals',
                };
                const all: MetricCounts[] = [];
                for (const r of CLIENT_DATA_ROUTES) {
                    const m = await measureRoute(firm, urls[r.route]!, r.state, new Set());
                    await expect(on(firm, drawn[r.route]!)).toBeVisible();
                    holdInvariants(fixedRouteKey(r), config, m.raw);
                    all.push(m.counts);
                }
                holdRatchet('client data', config, failingRoutes(all), CLIENT_DATA_BASELINE[config]);
            });
        }

        await test.step('the list names both, and the client reaches none of it', async () => {
            await go(firm, `/t/${slug}/audits/datasets?audit=${audit.id}`);
            // On a phone a row is one card that opens the record, with no link in it.
            await expect(on(firm, '#client-data-table [data-row-id]')).toHaveCount(2, { timeout: 60_000 });
            await runA11yScan(firm, 'the list of client data', USER_MENU);
            await on(firm, `#client-data-table [data-row-id="${completeId}"]`).click();
            await firm.waitForURL(`**/audits/datasets/${completeId}`, { timeout: 60_000 });
            const res = await client.request.get(`/api/t/${slug}/audits/datasets/${completeId}`, { failOnStatusCode: false });
            expect(res.status()).toBe(403);
            await go(client, `/t/${slug}/audits/datasets`);
            await client.waitForURL(`**/t/${slug}/client`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
        });
    } finally {
        for (const ctx of contexts) await ctx.close().catch(() => undefined);
        if (tenantId) {
            // The firm's own removal; the workspace is not in the isolated-tenant tracker.
            const { ctx, page } = await signedInContext(browser, testInfo, PARTNER);
            try {
                await page.request.delete(`/api/org/${FIRM_SLUG}/tenants/${tenantId}`, { headers: SAME_ORIGIN, failOnStatusCode: false });
            } finally {
                await ctx.close();
            }
        }
    }
});
