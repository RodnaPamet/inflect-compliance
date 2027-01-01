/**
 * Sign in as the seeded organization owner, `ciso@acme.com` (ORG_OWNER of
 * `acme-org`, AUDITOR of `acme-corp`). Shared by the org specs.
 */
import { type Page } from '@playwright/test';
import { safeGoto } from './e2e-utils';

export const CISO = { email: 'ciso@acme.com', password: 'password123' };
export const SEED_ORG = 'acme-org';
export const SEED_TENANT = 'acme-corp';

/**
 * CISO-aware login helper.
 *
 * `loginAndGetTenant` from `e2e-utils` only succeeds when the user
 * has a single TenantMembership (post-login redirect lands directly
 * on `/t/{slug}/dashboard`). Once test G creates a 2nd tenant, the
 * CISO has two memberships and post-login lands on the `/tenants`
 * picker. This helper handles both cases — single-tenant fast path
 * and multi-tenant picker — and returns the seeded tenant slug.
 */
export async function loginAsCiso(page: Page, preferredTenant = SEED_TENANT): Promise<string> {
    await safeGoto(page, '/login', { timeout: 90_000 });

    const credentialsForm = page.locator('#credentials-form');
    const emailInput = credentialsForm.locator('input[type="email"][name="email"]');
    await emailInput.waitFor({ state: 'visible', timeout: 30_000 });

    // Wait for React hydration so onSubmit is wired up.
    await page.waitForFunction(() => {
        const form = document.querySelector('form');
        return form && Object.keys(form).some(k => k.startsWith('__reactEvents') || k.startsWith('__reactFiber'));
    }, { timeout: 30_000 });

    await emailInput.fill(CISO.email);
    await credentialsForm.locator('input[type="password"]').fill(CISO.password);
    await credentialsForm.locator('button[type="submit"]').click();

    // Post-login lands on either `/t/{slug}/dashboard` (single
    // membership) or `/tenants` (picker). Wait for either, then
    // pivot to the preferred tenant if we hit the picker.
    await page.waitForURL(
        (url) =>
            /\/t\/[^/]+\/dashboard/.test(url.pathname) ||
            url.pathname === '/tenants',
        { waitUntil: 'domcontentloaded', timeout: 60_000 },
    );

    if (page.url().includes('/tenants')) {
        const link = page.locator(`a[href="/t/${preferredTenant}/dashboard"]`).first();
        await link.waitFor({ state: 'visible', timeout: 30_000 });
        await link.click();
        await page.waitForURL(new RegExp(`/t/${preferredTenant}/dashboard`), {
            waitUntil: 'domcontentloaded',
            timeout: 30_000,
        });
    }

    // Verify the tenant chrome rendered.
    await page.locator('aside').first().waitFor({ state: 'visible', timeout: 30_000 });

    const match = new URL(page.url()).pathname.match(/^\/t\/([^/]+)\//);
    if (!match) throw new Error('Could not extract tenant slug from ' + page.url());
    return match[1];
}
