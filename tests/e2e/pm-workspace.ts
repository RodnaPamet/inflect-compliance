/**
 * A workspace that holds the PM module, for one test (Islestone module HN).
 *
 * `isolatedTenant` (`fixtures.ts`) cannot give one: a module is granted to an
 * organization, and a self-registered workspace has none. So this follows the
 * audit firm's specs (`audit-firm-session.ts`): the owner of the seed's PM
 * organization (`prisma/pm-workspace-seed.ts`) opens a workspace of it through
 * the organization's own API, and the workspace holds the module by the
 * organization's grant. The slug is one of those the release flag names
 * (`pm-workspace-names.ts`). Tracked for the teardown like any isolated tenant.
 *
 * ```ts
 * import { test, expect } from './pm-workspace';
 *
 * test('create a project', async ({ pmPage, pmWorkspace }) => {
 *     await pmPage.goto(`/t/${pmWorkspace.slug}/pm/projects`);
 * });
 * ```
 *
 * A spec that only reads signs in as `PM_OWNER` and uses the seeded workspace,
 * `PM_SEED_WORKSPACE`, as `acme-corp` is used elsewhere.
 */
/* eslint-disable react-hooks/rules-of-hooks -- Playwright's fixture callback is named `use`; nothing here is React. */
import type { APIRequestContext, Page } from '@playwright/test';

import { SAME_ORIGIN, signIn } from './audit-firm-session';
import { trackTenantForTeardown } from './e2e-utils';
import { test as base } from './fixtures';
import { PM_E2E_WORKSPACE_SLUGS } from './pm-workspace-names';
import { created } from './tenant-members';

/** The seed's PM organization, its workspace and its owner (`prisma/pm-workspace-seed.ts`). */
export const PM_ORG_SLUG = 'acme-pm';
export const PM_SEED_WORKSPACE = 'acme-projects';
export const PM_OWNER = { ownerEmail: 'pm-owner@acme.com', ownerPassword: process.env.SEED_PASSWORD || 'password123' }; // pragma: allowlist secret

export interface PmWorkspace {
    slug: string;
    tenantId: string;
    /** The owner's user id: the person the page is signed in as. */
    ownerUserId: string;
}

/**
 * Open a workspace under the first of the named slugs that is free. Two tests
 * that ask for one at once are told apart by the slug's own unique key: the
 * second is answered 409 and takes the next.
 */
async function openPmWorkspace(api: APIRequestContext): Promise<Omit<PmWorkspace, 'ownerUserId'>> {
    for (const slug of PM_E2E_WORKSPACE_SLUGS) {
        const res = await api.post(`/api/org/${PM_ORG_SLUG}/tenants`, { data: { name: `PM test ${slug}`, slug }, headers: SAME_ORIGIN, failOnStatusCode: false });
        if (res.status() === 409) continue;
        const { tenant } = await created<{ tenant: { id: string } }>(res, `the PM workspace ${slug}`);
        return { slug, tenantId: tenant.id };
    }
    throw new Error(`All ${PM_E2E_WORKSPACE_SLUGS.length} PM test workspaces are taken: raise the number in pm-workspace-names.ts and .env.e2e.example.`);
}

export const test = base.extend<{ pmWorkspace: PmWorkspace; pmPage: Page }>({
    pmWorkspace: async ({ page }, use) => {
        await signIn(page, PM_OWNER);
        const opened = await openPmWorkspace(page.request);
        const session = (await (await page.request.get('/api/auth/session')).json()) as { user: { id: string } };
        trackTenantForTeardown({ tenantId: opened.tenantId, tenantSlug: opened.slug, modules: ['PM'] });
        // A fresh sign-in, so the session's memberships carry the new workspace.
        await page.context().clearCookies();
        await signIn(page, PM_OWNER);
        await use({ ...opened, ownerUserId: session.user.id });
    },
    /** The page, signed in as the workspace's owner. */
    pmPage: async ({ page, pmWorkspace }, use) => {
        await page.goto(`/t/${pmWorkspace.slug}/pm`);
        await use(page);
    },
});

export { expect } from '@playwright/test';

/**
 * The chrome's account button, left out of the module's axe scans: it shows a
 * person's initials and is named "Account menu for <name>", which does not hold
 * them (WCAG 2.5.3). That is the Platform's to settle, for every page (H's note
 * in `islestone-module.md` lists it). The scans over `acme-corp` do not see it:
 * axe takes its owner's initials, "AA", for a text-size symbol.
 */
export const ACCOUNT_BUTTON = 'button[aria-label^="Account menu for"]';

/** The module's own API as the signed-in page: `(method, path, body)`, refusing any answer but the one expected. */
export function pmApi(page: Page, slug: string) {
    return async function call<T = { id: string }>(method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, data?: unknown, expected = method === 'POST' ? 201 : 200): Promise<T> {
        const res = await page.request.fetch(`/api/t/${slug}/pm${path}`, { method, headers: SAME_ORIGIN, data: data as Record<string, unknown> | undefined, failOnStatusCode: false });
        if (res.status() !== expected) throw new Error(`${method} ${path} → ${res.status()} ${(await res.text()).slice(0, 400)}`);
        return (await res.json()) as T;
    };
}
