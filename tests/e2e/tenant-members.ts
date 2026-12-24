/**
 * Putting a second person in an isolated tenant, and creating records through
 * the tenant API as the signed-in page. Shared by the phone journeys and the
 * evidence-request flow (#6039), which both need somebody other than the
 * owner to act.
 */
import type { APIResponse, Browser, Page, TestInfo } from '@playwright/test';
import { createIsolatedTenant, safeGoto, signInAs, type IsolatedTenantCredentials } from './e2e-utils';
import { inviteTokenOf } from '../helpers/invite-link';

export type TenantMemberRole = 'OWNER' | 'ADMIN' | 'EDITOR' | 'READER' | 'AUDITOR';

/** The JSON body of a create call, or a failure naming what could not be made. */
export async function created<T = { id: string }>(res: APIResponse, what: string): Promise<T> {
    if (!res.ok()) throw new Error(`creating ${what} failed: ${res.status()} ${(await res.text()).slice(0, 400)}`);
    return (await res.json()) as T;
}

/** A POST to the tenant API as the signed-in page. */
export function tenantApi(page: Page, tenantSlug: string) {
    return (path: string, data?: unknown) =>
        page.request.post(`/api/t/${tenantSlug}${path}`, {
            headers: { 'Content-Type': 'application/json' },
            data: data === undefined ? undefined : (data as Record<string, unknown>),
            failOnStatusCode: false,
        });
}

/**
 * A second person in the signed-in owner's tenant: registered on their own
 * (which gives them a tenant of their own, tracked for teardown like every
 * isolated tenant), invited by the owner with `role`, and redeeming the invite
 * from their own browser session — the product's own path, never a database
 * write. `namePrefix` names their own tenant in the tracker.
 */
export async function addTenantMember(
    page: Page,
    browser: Browser,
    tenantSlug: string,
    role: TenantMemberRole,
    testInfo: TestInfo,
    namePrefix = 'tenant-member',
): Promise<IsolatedTenantCredentials> {
    const baseURL = testInfo.project.use.baseURL;
    if (!baseURL) throw new Error('the project needs a baseURL');
    // Its own request context: registering through the page's would replace the owner's session.
    const person = await createIsolatedTenant({ baseURL, namePrefix });
    const invite = await created<{ url: string }>(
        await tenantApi(page, tenantSlug)('/admin/invites', { email: person.ownerEmail, role }),
        'an invite',
    );
    const ctx = await browser.newContext({ baseURL, ignoreHTTPSErrors: true });
    try {
        const theirs = await ctx.newPage();
        await signInAs(theirs, person);
        await created(await theirs.request.post(`/api/invites/${inviteTokenOf(invite.url)}`, { failOnStatusCode: false }), 'the redeemed invite');
    } finally {
        await ctx.close();
    }
    return person;
}

/**
 * Sign a member in and land on `tenantSlug`'s dashboard. A person added with
 * `addTenantMember` holds two memberships (their own workspace and the one they
 * joined), so a sign-in lands on the `/tenants` picker, which `signInAs` treats
 * as a failed login. This picks the workspace there, as the invite flow does.
 */
export async function signInToWorkspace(
    page: Page,
    credentials: { ownerEmail: string; ownerPassword: string },
    tenantSlug: string,
): Promise<void> {
    await safeGoto(page, '/login', { waitUntil: 'domcontentloaded', timeout: 60_000 });
    const form = page.locator('#credentials-form');
    const email = form.locator('input[type="email"][name="email"]');
    await email.waitFor({ state: 'visible', timeout: 30_000 });
    // Wait for hydration, or the submit is a native form POST.
    await page.waitForFunction(() => {
        const f = document.querySelector('form');
        return f && Object.keys(f).some((k) => k.startsWith('__reactEvents') || k.startsWith('__reactFiber'));
    }, { timeout: 30_000 });
    await email.fill(credentials.ownerEmail);
    await form.locator('input[type="password"]').fill(credentials.ownerPassword);
    await form.locator('button[type="submit"]').click();

    await page.waitForURL(/\/(tenants|t\/[^/]+\/dashboard)/, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    const dashboard = `/t/${tenantSlug}/dashboard`;
    if (new URL(page.url()).pathname === '/tenants') {
        // The picker names the workspace, not its slug (#4690); its link carries the slug.
        const link = page.locator(`a[href="${dashboard}"]`).first();
        await link.waitFor({ state: 'visible', timeout: 30_000 });
        await link.click();
    } else if (!new URL(page.url()).pathname.startsWith(dashboard)) {
        await safeGoto(page, dashboard, { waitUntil: 'domcontentloaded' });
    }
    await page.waitForURL(`**${dashboard}`, { waitUntil: 'domcontentloaded', timeout: 30_000 }).catch(() => {
        throw new Error(`signInToWorkspace: expected ${dashboard}, landed on ${page.url()}`);
    });
}
