/**
 * Mobile layout — the evidence-request screens of an audit firm and its
 * client (Infleqt Audit 4UH, #6460), at 390 and 360 px in Bulgarian.
 *
 * Each configuration opens its own client workspace under the seeded firm
 * (`audit-firm-session.ts`), fills it through the product's own API with the
 * names that break a phone layout (a title of two lines, a file name with no
 * space in it), and then:
 *
 *   1. holds the invariants and the ratchet of `mobile-layout.spec.ts` over
 *      `AUDIT_REQUEST_ROUTES`: the auditors' pages, the client's and the
 *      firm's settings;
 *   2. holds with `holdScreen` each tab of the request page on both sides, My
 *      Day in its sheet, the list's, a draft's and the bell's menus, and the
 *      dialogs: the email question, release, return, accept, reopen, cancel,
 *      restrictions, copy forward, find and replace; the client's email
 *      settings, submit, describe and add colleagues.
 *
 * No dialog is confirmed, so each step starts from the same records. The
 * records are named in Bulgarian, so an English string found on a page is the
 * product's. The firm is shared with other specs, so its request fields are
 * read and never named here. The workspace is removed at the end, as
 * `client-exchange.spec.ts` removes its own.
 */
import type { APIResponse, Browser, BrowserContext, Page, TestInfo } from '@playwright/test';
import { test, expect } from './fixtures';
import { fillPattern } from '../../scripts/mobile-audit/routes';
import type { MetricCounts } from '../../scripts/mobile-audit/measure';
import { safeGoto } from './e2e-utils';
import { FIRM_SLUG, PARTNER, SAME_ORIGIN, addClient, signInClient, signedInContext } from './audit-firm-session';
import { created, expectThumbSized, holdScreen, tenantApi } from './mobile-journey-support';
import { AUDIT_REQUESTS_BASELINE, AUDIT_REQUEST_ROUTES, MOBILE_E2E_CONFIGS, fixedRouteKey, type MobileE2eConfig } from './mobile-ratchet';
import { failingRoutes, holdInvariants, holdRatchet, measureRoute, phoneContext } from './mobile-support';

/** Two lines on a phone, and a file name with nowhere to break. */
const TITLE = 'Писма за потвърждение на салдата от всички банки, с които дружеството и дъщерните му дружества работят';
const FILE_NAME = 'pisma_za_potvarzhdenie_na_saldata_vsichki_banki_i_dashterni_druzhestva_podpisani.csv';
const CSV = { name: FILE_NAME, mimeType: 'text/csv', buffer: Buffer.from('banka,saldo\nA,100\n') };

/** What each route shows once its data is drawn: a page measured while loading would pass for nothing. */
const DRAWN: Readonly<Record<string, string>> = {
    '/t/[tenantSlug]/audits/requests': '#evidence-requests-table',
    '/t/[tenantSlug]/audits/requests/new': '#evidence-request-title',
    '/t/[tenantSlug]/audits/requests/[requestId]': '#evidence-request-client-items-list li',
    '/t/[tenantSlug]/audits/requests/[requestId]/edit': '#evidence-request-title',
    '/t/[tenantSlug]/audits/requests/import': '#evidence-request-import-format',
    '/t/[tenantSlug]/client': '#client-requests-table',
    '/t/[tenantSlug]/client/requests/[requestId]': '#client-request-items-list li',
    '/org/[orgSlug]/settings': '[data-testid="org-request-fields"]',
};

/** The signed-in person on a phone: the same session, a touch context of the configuration's size, theme and language. */
async function onAPhone(browser: Browser, session: BrowserContext, config: MobileE2eConfig, testInfo: TestInfo): Promise<Page> {
    const phone = await phoneContext(browser, config, testInfo);
    const preferences = new Set((await phone.cookies()).map((c) => c.name));
    await phone.addCookies((await session.cookies()).filter((c) => !preferences.has(c.name)));
    return phone.newPage();
}

const ok = async (res: APIResponse, what: string): Promise<void> => {
    if (!res.ok()) throw new Error(`${what} failed: ${res.status()} ${(await res.text()).slice(0, 400)}`);
};

/**
 * The element on the page. While Next streams a page in, the body can hold a
 * second, hidden copy of it after `main`, and a bare `#id` then matches both.
 */
const one = (page: Page, selector: string) => page.locator(selector).first();

/** Press `trigger`, wait for `shown`, and let a sheet or drawer finish sliding in. */
async function opens(page: Page, trigger: string, shown: string): Promise<void> {
    await one(page, trigger).click();
    await expect(one(page, shown)).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(600);
}

for (const config of MOBILE_E2E_CONFIGS) {
    test(`evidence-request screens hold on a phone — ${config}`, async ({ browser }, testInfo) => {
        test.setTimeout(8 * 60_000);
        const uid = `${Date.now().toString(36)}-${config.slice(0, 3)}`;
        const slug = `mobile-requests-${uid}`;
        const workspace = `Търговско дружество за внос и дистрибуция ${uid}`;
        const contexts: BrowserContext[] = [];

        let tenantId = '';
        await test.step('the partner opens a client workspace for this run', async () => {
            const { ctx, page } = await signedInContext(browser, testInfo, PARTNER);
            try {
                const res = await page.request.post(`/api/org/${FIRM_SLUG}/tenants`, {
                    data: { name: workspace, slug },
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
            const partner = partnerSession.page;
            const manager = await addClient(partner, browser, slug, 'MANAGER', testInfo, 'mobile-requests');
            const clientSession = await signInClient(browser, testInfo, manager, slug);
            contexts.push(clientSession.ctx);

            const { requestId, freeId, submittedId, acceptedId, draftId, auditId } = await test.step('a year of requests, with long names', async () => {
                const api = tenantApi(partner, slug);
                const REQUESTS = '/audits/evidence-requests';
                const lastYear = await created(await api('/audits', { title: 'Одит на годишния финансов отчет за 2025 г.' }), 'last year’s audit');
                const audit = await created(await api('/audits', { title: 'Одит на годишния финансов отчет за 2026 г. и консолидация' }), 'this year’s audit');
                const ask = async (what: string, data: Record<string, unknown>) =>
                    (await created(await api(REQUESTS, { auditId: audit.id, requesteeIds: [manager.ownerUserId], ...data }), what)).id;

                const prior = await ask('last year’s request', { auditId: lastYear.id, title: `${TITLE} за 2025 г.`, requesteeIds: [] });
                const open = await ask('the open request', {
                    title: TITLE,
                    description: 'Салдата към края на годината, с подпис на упълномощено лице от всяка банка.\nПо едно писмо за всяка сметка.',
                    dueDate: new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10),
                    tags: ['Парични средства', 'Външни потвърждения от трети лица'],
                    restrictions: { colleagues: true },
                    open: true,
                });
                const submitted = await ask('the submitted request', { title: `${TITLE} (втора заявка)`, open: true });
                const accepted = await ask('the accepted request', { title: `${TITLE} (приета заявка)`, open: true });
                const free = await ask('a request of nobody else’s', { title: `${TITLE} (още една заявка)`, open: true });
                const draft = await ask('the draft', { title: `${TITLE} (чернова)` });

                const template = await partner.request.post(`/api/t/${slug}${REQUESTS}/${open}/templates`, { multipart: { file: CSV }, failOnStatusCode: false });
                await ok(template, 'attaching a template');
                await ok(await api(`${REQUESTS}/${open}/notes`, { text: 'Две от банките отговарят само на хартия.' }), 'adding a note');
                await ok(await api(`${REQUESTS}/${open}/related`, { requestId: prior }), 'relating last year’s request');

                const client = clientSession.page.request;
                const own = `/api/t/${slug}/client/requests`;
                const send = { headers: SAME_ORIGIN, failOnStatusCode: false };
                const file = await client.post(`${own}/${open}/files`, {
                    multipart: { file: CSV, description: 'Писмата на първите три банки.' },
                    headers: { 'Sec-Fetch-Site': 'same-origin' },
                    failOnStatusCode: false,
                });
                await ok(file, 'the client’s upload');
                const link = { url: `https://banka.example/pisma/${FILE_NAME}`, title: null };
                await ok(await client.post(`${own}/${open}/links`, { data: link, ...send }), 'the client’s link');
                await ok(await client.post(`${own}/${open}/comments`, { data: { body: `Останалите писма са в ${FILE_NAME}.` }, ...send }), 'the client’s comment');
                for (const answered of [submitted, accepted]) {
                    await ok(await client.post(`${own}/${answered}/links`, { data: link, ...send }), 'the client’s second link');
                    await ok(await client.post(`${own}/${answered}/submit`, { data: { responseNote: `Приложени са в ${FILE_NAME}.` }, ...send }), 'the client’s submission');
                }
                // An acceptance is what makes evidence of the client's items: nobody else links any here.
                // It names the submission it was made on, as the page does.
                const read = await partner.request.get(`/api/t/${slug}${REQUESTS}/${accepted}`, { failOnStatusCode: false });
                await ok(read, 'reading the submission');
                const { submittedAt } = (await read.json()) as { submittedAt: string };
                await ok(await api(`${REQUESTS}/${accepted}/transition`, { transition: 'ACCEPT', expectedSubmittedAt: submittedAt }), 'accepting it');
                return { requestId: open, freeId: free, submittedId: submitted, acceptedId: accepted, draftId: draft, auditId: audit.id };
            });

            const firm = await onAPhone(browser, partnerSession.ctx, config, testInfo);
            contexts.push(firm.context());
            const client = await onAPhone(browser, clientSession.ctx, config, testInfo);
            contexts.push(client.context());

            // The people and the firm are named in English by the seed and the fixtures.
            const names = ['Acme Audit', 'Paula Partner', manager.ownerName, workspace];
            const values = { tenantSlug: slug, requestId, orgSlug: FIRM_SLUG };
            const counts: MetricCounts[] = [];
            const perRoute: Record<string, MetricCounts> = {};
            for (const fixed of AUDIT_REQUEST_ROUTES) {
                const key = fixedRouteKey(fixed);
                await test.step(key, async () => {
                    const page = fixed.route.startsWith('/t/[tenantSlug]/client') ? client : firm;
                    const url = fillPattern(fixed.route, values);
                    expect(url, `${fixed.route}: no value for one of its segments`).not.toBeNull();
                    const m = await measureRoute(page, url!, fixed.state, new Set(names));
                    await expect(one(page, DRAWN[fixed.route]), `${key}: measured before its data was drawn`).toBeVisible({ timeout: 1_000 });
                    holdInvariants(key, config, m.raw);
                    counts.push(m.counts);
                    perRoute[key] = m.counts;
                });
            }
            await testInfo.attach('mobile-counts.json', { body: JSON.stringify(perRoute, null, 2), contentType: 'application/json' });
            expect(counts).toHaveLength(AUDIT_REQUEST_ROUTES.length);
            holdRatchet('AUDIT_REQUEST_ROUTES', config, failingRoutes(counts), AUDIT_REQUESTS_BASELINE[config]);

            const requests = `/t/${slug}/audits/requests`;
            const hold = (page: Page, label: string) => holdScreen(page, label, names);
            const go = (page: Page, url: string) => safeGoto(page, url, { waitUntil: 'domcontentloaded' });

            await test.step('the list: one action, the rest in the menu', async () => {
                await go(firm, requests);
                await expect(one(firm, '#evidence-requests-table')).toBeVisible({ timeout: 30_000 });
                await expectThumbSized(one(firm, '#evidence-requests-new'), 'the list');
                await opens(firm, '[data-testid="page-actions-more-slot"] button', '[data-testid="page-actions-menu"]');
                await expect(one(firm, '[data-testid="evidence-requests-export-xlsx-menu-item"]')).toBeVisible();
                await hold(firm, 'list menu');
                await go(firm, requests);
                await opens(firm, '#evidence-requests-my-day-summary', '#evidence-requests-sheet-my-day');
                await hold(firm, 'my day');
            });

            await test.step('each tab of the request page', async () => {
                await go(firm, `${requests}/${requestId}`);
                for (const tab of ['discussion', 'history', 'related', 'documents']) {
                    await opens(firm, `#evidence-request-tab-${tab}`, `#evidence-request-tab-${tab}[aria-selected="true"]`);
                    await hold(firm, `request tab ${tab}`);
                }
            });

            await test.step('an accepted request: the evidence it became', async () => {
                await go(firm, `${requests}/${acceptedId}`);
                await expect(one(firm, '#evidence-request-evidence li')).toBeVisible({ timeout: 30_000 });
                await hold(firm, 'accepted request');
            });

            await test.step('the dialogs of the request page', async () => {
                await go(firm, `${requests}/${requestId}`);
                await opens(firm, '#evidence-request-restrictions-change', '#evidence-request-restrictions-save');
                await hold(firm, 'restrictions dialog');
                await go(firm, `${requests}/${requestId}`);
                await opens(firm, '#evidence-request-bell', '[data-testid="evidence-request-bell-menu"]');
                await hold(firm, 'bell menu');

                await go(firm, `${requests}/${submittedId}`);
                await opens(firm, '#evidence-request-return', '#evidence-request-act-text');
                await hold(firm, 'return dialog');
                await go(firm, `${requests}/${submittedId}`);
                await opens(firm, '#evidence-request-accept', '[data-modal-confirm]');
                await hold(firm, 'accept dialog');

                await go(firm, `${requests}/${acceptedId}`);
                await opens(firm, '#evidence-request-reopen', '#evidence-request-act-text');
                await hold(firm, 'reopen dialog');

                await go(firm, `${requests}/${draftId}`);
                await opens(firm, '[data-testid="action-cluster-more"]', '#evidence-request-release');
                await hold(firm, 'request menu');
                await opens(firm, '#evidence-request-release', '#evidence-request-release-confirm');
                await hold(firm, 'release dialog');
                await go(firm, `${requests}/${draftId}`);
                await opens(firm, '#evidence-request-open', '#evidence-request-email-skip');
                await hold(firm, 'email question');
                await go(firm, `${requests}/${draftId}`);
                await opens(firm, '[data-testid="action-cluster-more"]', '#evidence-request-cancel');
                await opens(firm, '#evidence-request-cancel', '[data-modal-confirm]');
                await hold(firm, 'cancel dialog');
            });

            await test.step('the audit’s own list: copy forward, find and replace', async () => {
                await go(firm, `/t/${slug}/audits?selected=${auditId}`);
                await expect(one(firm, `#audit-evidence-request-link-${requestId}`)).toBeVisible({ timeout: 30_000 });
                await hold(firm, 'audit sheet');
                await opens(firm, '#copy-forward-evidence-requests-btn', '#copy-forward-list');
                await hold(firm, 'copy forward dialog');
                await one(firm, '#copy-forward-cancel').click();
                await expect(one(firm, '#copy-forward-list')).toBeHidden();
                await opens(firm, '#find-replace-evidence-requests-btn', '#find-replace-find');
                await one(firm, '#find-replace-find').fill('Писма за потвърждение');
                await opens(firm, '#find-replace-preview', '#find-replace-list');
                await hold(firm, 'find and replace dialog');
            });

            await test.step('the client’s list, tabs and dialogs', async () => {
                await go(client, `/t/${slug}/client`);
                await opens(client, '#client-email-settings-open', '[role="dialog"]');
                await hold(client, 'client email settings');
                await go(client, `/t/${slug}/client`);
                await opens(client, '#client-requests-my-day-summary', '#client-requests-sheet-my-day');
                await hold(client, 'client my day');

                await go(client, `/t/${slug}/client/requests/${requestId}`);
                for (const tab of ['discussion', 'history', 'documents']) {
                    await opens(client, `#client-request-tab-${tab}`, `#client-request-tab-${tab}[aria-selected="true"]`);
                    await hold(client, `client tab ${tab}`);
                }
                await expectThumbSized(one(client, '#client-request-submit'), 'the client’s request');
                await opens(client, '#client-request-submit', '#client-request-submit-form');
                await hold(client, 'client submit dialog');

                await go(client, `/t/${slug}/client/requests/${requestId}`);
                await opens(client, '[id^="client-request-items-describe-"]', '#client-request-describe-form');
                await hold(client, 'client describe dialog');
                // Not the first request: the firm locked its people.
                await go(client, `/t/${slug}/client/requests/${freeId}`);
                await opens(client, '#client-request-add-colleagues', '[role="dialog"]');
                await hold(client, 'client colleagues dialog');
            });
        } finally {
            for (const ctx of contexts) await ctx.close().catch(() => undefined);
            if (tenantId) {
                // The firm's own removal; the workspace is not in the isolated-tenant
                // tracker, whose teardown would also delete its owner, the seed's partner.
                const { ctx, page } = await signedInContext(browser, testInfo, PARTNER);
                try {
                    await page.request.delete(`/api/org/${FIRM_SLUG}/tenants/${tenantId}`, {
                        headers: SAME_ORIGIN,
                        failOnStatusCode: false,
                    });
                } finally {
                    await ctx.close();
                }
            }
        }
    });
}
