/**
 * The seed's audit firm, and how its people sign in (Infleqt Audit 3H, 4H):
 * the partner with a password, a client user through the invitation from the
 * Client people section and the workspace's MFA challenge. Shared by the
 * specs that run an audit firm's flows end to end.
 */
import type { Browser, BrowserContext, Page, TestInfo } from '@playwright/test';
import { expect } from './fixtures';
import { createIsolatedTenant, safeGoto, type IsolatedTenantCredentials } from './e2e-utils';
import { created, tenantApi } from './tenant-members';
import { totpAt } from './totp';

/** The seed's audit firm and its owner (`prisma/seed.ts`). */
export const FIRM_SLUG = 'acme-audit';
export const PARTNER = { ownerEmail: 'partner@acme.com', ownerPassword: process.env.SEED_PASSWORD || 'password123' }; // pragma: allowlist secret

export const SAME_ORIGIN = { 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'same-origin' };

/** Sign in with a password and leave the page wherever sign-in landed. */
export async function signIn(page: Page, credentials: { ownerEmail: string; ownerPassword: string }): Promise<void> {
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
export async function signedInContext(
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
export async function addClient(
    partner: Page,
    browser: Browser,
    slug: string,
    level: 'MANAGER' | 'CONTRIBUTOR',
    testInfo: TestInfo,
    namePrefix = 'client-exchange',
): Promise<IsolatedTenantCredentials> {
    const baseURL = testInfo.project.use.baseURL;
    if (!baseURL) throw new Error('the project needs a baseURL');
    const person = await createIsolatedTenant({ baseURL, namePrefix: `${namePrefix}-${level.toLowerCase()}` });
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
export async function signInClient(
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

