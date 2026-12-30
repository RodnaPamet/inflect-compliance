/**
 * On a phone, a person moves between a workspace and an organization, both
 * ways, through the account menu.
 *
 * Both top-bar switch pills are hidden below `sm`, and nothing replaced them:
 * a person on an upright phone could not leave the workspace they were in.
 * The account menu lists the same rows there.
 *
 * Read-only on the shared seed: it navigates and submits nothing. The seeded
 * organization owner is also a member of the seeded workspace.
 */
import { test, expect, type Page } from '@playwright/test';
import { signInOrgContext } from '../../scripts/mobile-audit/auth';
import { safeGoto, waitForHydration } from './e2e-utils';
import { MOBILE_E2E_CONFIGS } from './mobile-ratchet';
import { phoneContext } from './mobile-support';

const WORKSPACE = 'acme-corp';
const ORGANIZATION = 'acme-org';

async function openAccountMenu(page: Page): Promise<void> {
    await waitForHydration(page);
    await page.getByTestId('top-chrome-user-menu').click();
    await expect(page.getByTestId('user-menu-manage-workspaces')).toBeVisible();
}

for (const config of MOBILE_E2E_CONFIGS) {
    test(`the account menu switches workspace and organization: ${config}`, async ({ browser }, testInfo) => {
        test.setTimeout(5 * 60_000);
        const context = await phoneContext(browser, config, testInfo);
        try {
            await signInOrgContext(context);
            const page = await context.newPage();

            await test.step('from the workspace to the organization', async () => {
                await safeGoto(page, `/t/${WORKSPACE}/dashboard`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
                await openAccountMenu(page);
                await expect(page.getByTestId(`user-menu-workspace-${WORKSPACE}`)).toHaveAttribute('aria-current', 'page');
                await page.getByTestId(`user-menu-org-${ORGANIZATION}`).click();
                await page.waitForURL((url) => url.pathname.startsWith(`/org/${ORGANIZATION}`), { timeout: 60_000 });
            });

            await test.step('and back to the workspace', async () => {
                await openAccountMenu(page);
                await expect(page.getByTestId(`user-menu-org-${ORGANIZATION}`)).toHaveAttribute('aria-current', 'page');
                await page.getByTestId(`user-menu-workspace-${WORKSPACE}`).click();
                await page.waitForURL((url) => url.pathname === `/t/${WORKSPACE}/dashboard`, { timeout: 60_000 });
            });
        } finally {
            await context.close();
        }
    });
}
