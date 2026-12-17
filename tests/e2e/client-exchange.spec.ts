/**
 * Infleqt Audit 3H (#6241) — the whole exchange between an audit firm and its
 * client, in the browser, with two auditors and two client users.
 *
 *   partner   the seed's audit-firm owner (`partner@acme.com`) opens a client
 *             workspace for this test through the firm console's API, invites a
 *             second auditor and two client users (a manager and a
 *             contributor), opens one request asked of the contributor and
 *             keeps a second one as a draft;
 *   boris     (contributor) finds the request, is refused a file of a kind the
 *             request does not take before it is sent, uploads one it does
 *             take, comments and submits;
 *   auditor   (the second auditor, a named requester) sees the file and the
 *             comment on the firm's page, and returns the request with a reason;
 *   boris     reads the reason and submits again;
 *   partner   accepts it;
 *   ana       (manager) sees the request, accepted, and has nothing to answer.
 *
 * Throughout, the client's frame reaches neither the draft nor the firm's
 * findings, controls or request pages: a page sends a Client to its home, an
 * API answers 403, and the draft reads as not found.
 *
 * The client workspace is new for each run, so nothing here touches another
 * spec's data; it is removed from the firm at the end (the firm's own soft
 * delete). Every person but the partner is registered on their own, which
 * gives each a workspace tracked for teardown like any isolated tenant.
 */
import type { Browser, BrowserContext, Page, TestInfo } from '@playwright/test';
import { test, expect } from './fixtures';
import { createIsolatedTenant, safeGoto, type IsolatedTenantCredentials } from './e2e-utils';
import { addTenantMember, created, tenantApi } from './tenant-members';
import { totpAt } from './totp';

/** The seed's audit firm and its owner (`prisma/seed.ts`). */
const FIRM_SLUG = 'acme-audit';
const PARTNER = { ownerEmail: 'partner@acme.com', ownerPassword: process.env.SEED_PASSWORD || 'password123' }; // pragma: allowlist secret

const SAME_ORIGIN = { 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'same-origin' };

/** Sign in with a password and leave the page wherever sign-in landed. */
async function signIn(page: Page, credentials: { ownerEmail: string; ownerPassword: string }): Promise<void> {
    await safeGoto(page, '/login', { waitUntil: 'domcontentloaded', timeout: 60_000 });
    const form = page.locator('#credentials-form');
    const email = form.locator('input[type="email"][name="email"]');
    await email.waitFor({ state: 'visible', timeout: 30_000 });
    // Wait for hydration, or the submit is a native form POST.
    await page.waitForFunction(() => {
        const f = document.querySelector('#credentials-form');
        return !!f && Object.keys(f).some((k) => k.startsWith('__reactEvents') || k.startsWith('__reactFiber'));
    }, undefined, { timeout: 30_000 });
    await email.fill(credentials.ownerEmail);
    await form.locator('input[type="password"]').fill(credentials.ownerPassword);
    await form.locator('button[type="submit"]').click();
    await page.waitForURL((url) => !url.pathname.startsWith('/login'), { waitUntil: 'domcontentloaded', timeout: 60_000 });
}

/** A browser context of its own, signed in. */
async function signedInContext(
    browser: Browser,
    testInfo: TestInfo,
    credentials: { ownerEmail: string; ownerPassword: string },
): Promise<{ ctx: BrowserContext; page: Page }> {
    const ctx = await browser.newContext({ baseURL: testInfo.project.use.baseURL, ignoreHTTPSErrors: true });
    const page = await ctx.newPage();
    await signIn(page, credentials);
    return { ctx, page };
}

/**
 * A person at the audited company: registered on their own, invited from the
 * Client people section at `level`, and redeeming the invitation in a session
 * of their own, the product's own path.
 */
async function addClient(
    partner: Page,
    browser: Browser,
    slug: string,
    level: 'MANAGER' | 'CONTRIBUTOR',
    testInfo: TestInfo,
): Promise<IsolatedTenantCredentials> {
    const baseURL = testInfo.project.use.baseURL;
    if (!baseURL) throw new Error('the project needs a baseURL');
    const person = await createIsolatedTenant({ baseURL, namePrefix: `client-exchange-${level.toLowerCase()}` });
    const invite = await created<{ url: string }>(
        await tenantApi(partner, slug)('/admin/client-people', { email: person.ownerEmail, level }),
        `a ${level.toLowerCase()} invitation`,
    );
    const token = invite.url.split('/invite/')[1]?.trim();
    if (!token) throw new Error('the invitation carries no token');
    const { ctx, page } = await signedInContext(browser, testInfo, person);
    try {
        await created(await page.request.post(`/api/invites/${token}`, { failOnStatusCode: false }), 'the redeemed invitation');
    } finally {
        await ctx.close();
    }
    return person;
}

/**
 * Sign a Client in and pass the workspace's MFA challenge (a Client always
 * owes a code, Infleqt Audit 2d): enrol an authenticator and answer with the
 * next step's code, as a person does on a first sign-in. The page is left on
 * the client home.
 */
async function signInClient(
    browser: Browser,
    testInfo: TestInfo,
    person: IsolatedTenantCredentials,
    slug: string,
): Promise<{ ctx: BrowserContext; page: Page }> {
    const signedIn = await signedInContext(browser, testInfo, person);
    const { ctx, page } = signedIn;
    const api = `/api/t/${slug}/security/mfa`;
    const post = async (path: string, data: unknown) => {
        const res = await page.request.post(path, { data, headers: SAME_ORIGIN, failOnStatusCode: false });
        if (!res.ok()) throw new Error(`${path} → ${res.status()} ${(await res.text()).slice(0, 200)}`);
        return (await res.json()) as { secret?: unknown; success?: unknown };
    };
    const start = await post(`${api}/enroll/start`, {});
    if (typeof start.secret !== 'string' || !start.secret) throw new Error('MFA enrolment returned no secret');
    const step = Math.floor(Date.now() / 1000 / 30);
    expect((await post(`${api}/enroll/verify`, { code: totpAt(start.secret, step) })).success).toBe(true);
    expect((await post(`${api}/challenge/verify`, { code: totpAt(start.secret, step + 1) })).success).toBe(true);
    // A session read re-runs the jwt callback, which clears the pending workspace
    // and writes the refreshed cookie into the context.
    const session = await page.request.get('/api/auth/session');
    const body = (await session.json().catch(() => null)) as { user?: { mfaPendingTenantIds?: unknown } } | null;
    expect(session.ok()).toBe(true);
    expect(body?.user?.mfaPendingTenantIds ?? []).toEqual([]);
    await safeGoto(page, `/t/${slug}/client`, { waitUntil: 'domcontentloaded' });
    await page.waitForURL(`**/t/${slug}/client`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    return { ctx, page };
}

/** The request's status, as the page shows it. */
const status = (page: Page) => page.getByRole('main').getByText(/^(Open|Submitted|Returned|Accepted)$/).first();

test.describe('Client exchange', () => {
    test.describe.configure({ timeout: 360_000 });

    test('two auditors and two client users, open → upload → comment → submit → return → resubmit → accept', async ({ browser }, testInfo) => {
        const uid = Date.now().toString(36);
        const slug = `client-exchange-${uid}`;
        const title = `Leaver list ${uid}`;
        const draftTitle = `Board minutes ${uid}`;
        const comment = `The list is from HR's system, ${uid}.`;
        const reason = `The leaving dates are missing, ${uid}.`;
        const contexts: BrowserContext[] = [];

        let tenantId = '';
        await test.step('the partner opens a client workspace for this run', async () => {
            const { ctx, page } = await signedInContext(browser, testInfo, PARTNER);
            try {
                const res = await page.request.post(`/api/org/${FIRM_SLUG}/tenants`, {
                    data: { name: `Client exchange ${uid}`, slug },
                    headers: SAME_ORIGIN,
                    failOnStatusCode: false,
                });
                tenantId = (await created<{ tenant: { id: string } }>(res, 'the client workspace')).tenant.id;
            } finally {
                await ctx.close();
            }
        });

        // A fresh sign-in, so the session's memberships carry the new workspace.
        const partnerSession = await signedInContext(browser, testInfo, PARTNER);
        contexts.push(partnerSession.ctx);
        const partner = partnerSession.page;
        try {
            const auditor = await addTenantMember(partner, browser, slug, 'AUDITOR', testInfo, 'client-exchange-auditor');
            const ana = await addClient(partner, browser, slug, 'MANAGER', testInfo);
            const boris = await addClient(partner, browser, slug, 'CONTRIBUTOR', testInfo);

            const api = tenantApi(partner, slug);
            const audit = await created<{ id: string }>(await api('/audits', { title: `Year-end audit ${uid}` }), 'an audit');
            const request = await created<{ id: string }>(
                await api('/audits/evidence-requests', {
                    auditId: audit.id,
                    title,
                    description: 'Everyone who left in the year, with their last working day.',
                    requesterIds: [auditor.ownerUserId],
                    requesteeIds: [boris.ownerUserId],
                    open: true,
                }),
                'the open request',
            );
            const draft = await created<{ id: string }>(
                await api('/audits/evidence-requests', {
                    auditId: audit.id,
                    title: draftTitle,
                    requesteeIds: [boris.ownerUserId],
                }),
                'the draft request',
            );
            const clientUrl = `/t/${slug}/client/requests/${request.id}`;
            const firmUrl = `/t/${slug}/audits/requests/${request.id}`;

            const borisSession = await signInClient(browser, testInfo, boris, slug);
            contexts.push(borisSession.ctx);
            const b = borisSession.page;

            await test.step('the contributor sees the open request and not the draft', async () => {
                const table = b.locator('#client-requests-table');
                await expect(table.getByText(title)).toBeVisible({ timeout: 30_000 });
                await expect(table.getByText(draftTitle)).toHaveCount(0);
                await safeGoto(b, `/t/${slug}/client/requests/${draft.id}`, { waitUntil: 'domcontentloaded' });
                await expect(b.getByText('This request does not exist, or it is not shared with you.')).toBeVisible({ timeout: 30_000 });
            });

            await test.step("the client frame reaches none of the firm's pages or APIs", async () => {
                for (const path of [`/t/${slug}/findings`, `/t/${slug}/controls`, firmUrl, `/t/${slug}/dashboard`]) {
                    await safeGoto(b, path, { waitUntil: 'domcontentloaded' });
                    await b.waitForURL(`**/t/${slug}/client`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
                }
                for (const path of ['/findings', '/controls', '/evidence', `/audits/evidence-requests/${request.id}`]) {
                    const res = await b.request.get(`/api/t/${slug}${path}`, { failOnStatusCode: false });
                    expect(res.status(), `GET /api/t/<client>${path}`).toBe(403);
                }
            });

            await test.step('the contributor is refused a file of the wrong kind, uploads one, comments and submits', async () => {
                await safeGoto(b, `/t/${slug}/client`, { waitUntil: 'domcontentloaded' });
                await b.locator('#client-requests-table').getByText(title).click();
                await b.waitForURL(`**${clientUrl}`);
                await expect(status(b)).toHaveText('Open', { timeout: 30_000 });

                await b.setInputFiles('#client-request-file', {
                    name: 'leavers.exe',
                    mimeType: 'application/x-msdownload',
                    buffer: Buffer.from('MZ'),
                });
                await expect(b.locator('#client-request-upload-refused')).toBeVisible();

                await b.setInputFiles('#client-request-file', {
                    name: `leavers-${uid}.csv`,
                    mimeType: 'text/csv',
                    buffer: Buffer.from('name,last_day\nA. Person,2026-06-30\n'),
                });
                await expect(b.locator('#client-request-upload-refused')).toHaveCount(0);
                await b.click('#client-request-upload-submit');
                await expect(b.locator('#client-request-items-list [data-testid="request-item"]')).toHaveCount(1, { timeout: 30_000 });

                await b.fill('#client-request-comments-new', comment);
                await b.click('#client-request-comments-post');
                await expect(b.getByRole('main').getByText(comment)).toBeVisible({ timeout: 30_000 });

                await b.fill('#client-request-note', 'Attached the list from HR.');
                await b.click('#client-request-submit');
                await expect(status(b)).toHaveText('Submitted', { timeout: 30_000 });
            });

            const auditorSession = await signedInContext(browser, testInfo, auditor);
            contexts.push(auditorSession.ctx);
            const a = auditorSession.page;

            await test.step("the second auditor sees the client's file and comment, and returns it", async () => {
                await safeGoto(a, firmUrl, { waitUntil: 'domcontentloaded' });
                await expect(a.locator('#evidence-request-client-items-list')).toContainText(`leavers-${uid}.csv`, { timeout: 30_000 });
                await expect(a.getByRole('main').getByText(comment)).toBeVisible({ timeout: 30_000 });
                await a.click('#evidence-request-return');
                await a.fill('#evidence-request-act-text', reason);
                await a.click('#evidence-request-act-confirm');
                await expect(status(a)).toHaveText('Returned', { timeout: 30_000 });
            });

            await test.step('the contributor reads the reason and submits again', async () => {
                await safeGoto(b, clientUrl, { waitUntil: 'domcontentloaded' });
                await expect(b.locator('#client-request-returned')).toContainText(reason, { timeout: 30_000 });
                await b.click('#client-request-submit');
                await expect(status(b)).toHaveText('Submitted', { timeout: 30_000 });
            });

            await test.step('the partner accepts it', async () => {
                await safeGoto(partner, firmUrl, { waitUntil: 'domcontentloaded' });
                await partner.click('#evidence-request-accept');
                await partner.locator('[data-modal-confirm]').click();
                await expect(status(partner)).toHaveText('Accepted', { timeout: 30_000 });
            });

            await test.step('both client users see it accepted; the manager has nothing to answer', async () => {
                await safeGoto(b, clientUrl, { waitUntil: 'domcontentloaded' });
                await expect(status(b)).toHaveText('Accepted', { timeout: 30_000 });

                const anaSession = await signInClient(browser, testInfo, ana, slug);
                contexts.push(anaSession.ctx);
                const m = anaSession.page;
                await m.locator('#client-requests-table').getByText(title).click();
                await m.waitForURL(`**${clientUrl}`);
                await expect(status(m)).toHaveText('Accepted', { timeout: 30_000 });
                await expect(m.locator('#client-request-submit')).toHaveCount(0);
                await expect(m.locator('#client-request-upload')).toHaveCount(0);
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
});
