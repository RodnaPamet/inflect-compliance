import { test, expect } from '@playwright/test';
import { safeGoto, waitForHydration } from './e2e-utils';
import { loginAsCiso, SEED_ORG } from './ciso-login';

/**
 * ORG_INITIATIVES — portfolio programme tracking (E2E).
 *
 * Against the seeded `acme-org` Organization and `ciso@acme.com`, its
 * ORG_OWNER, who holds `canConfigureDashboard` and so may create.
 *
 * Both tests were switched off for months as a "server-side hang". The
 * cause was the spec's own sign-in: it filled `#email` / `#password`
 * with every failure swallowed and never checked that it had signed in,
 * so each test went on unauthenticated. It now signs in with the helper
 * the CISO portfolio spec has used in CI all along, which checks that it
 * reached the workspace.
 *
 * The create test goes through the page's own form, as a person does.
 * It adds one initiative to the seeded organization each run; nothing
 * else reads the org's initiatives, so the specs stay independent.
 */
test.describe('Org security initiatives', () => {
    // Both tests sign in as the one seeded org owner; run them in turn.
    test.describe.configure({ mode: 'serial' });

    test('the initiatives surface renders for the org admin', async ({ page }) => {
        await loginAsCiso(page);
        await safeGoto(page, `/org/${SEED_ORG}/initiatives`);
        await waitForHydration(page);
        const main = page.getByRole('main');
        await expect(main.getByRole('heading', { level: 1, name: 'Security initiatives' })).toBeVisible({ timeout: 15000 });
        await expect(main.locator('#org-initiatives-table')).toBeVisible({ timeout: 15000 });
    });

    test('an initiative created on the page appears in the list and the dashboard widget', async ({ page }) => {
        await loginAsCiso(page);
        await safeGoto(page, `/org/${SEED_ORG}/initiatives`);
        await waitForHydration(page);
        const main = page.getByRole('main');

        const title = `MFA rollout ${Date.now()}`;
        await main.getByRole('button', { name: 'New initiative' }).click();
        // The form opens in a dialog, outside the page's main region.
        const dialog = page.getByRole('dialog');
        await dialog.locator('#org-initiative-title').fill(title);
        await dialog.locator('#org-initiative-create-submit').click();

        // Creating opens the new initiative's page.
        await page.waitForURL(new RegExp(`/org/${SEED_ORG}/initiatives/[^/?#]+$`), { timeout: 20000 });
        await expect(page.getByRole('main').getByText(title).first()).toBeVisible({ timeout: 15000 });

        await safeGoto(page, `/org/${SEED_ORG}/initiatives`);
        await waitForHydration(page);
        await expect(
            page.getByRole('main').locator('#org-initiatives-table').getByText(title).first(),
        ).toBeVisible({ timeout: 15000 });

        await safeGoto(page, `/org/${SEED_ORG}`);
        await waitForHydration(page);
        await expect(page.getByRole('main').locator('[data-testid="org-initiatives-widget"]')).toBeVisible({ timeout: 15000 });
    });
});
