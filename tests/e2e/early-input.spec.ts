/**
 * E2E: a tap on a page whose scripts are still on their way is done once they are there
 * (`src/lib/early-input.ts`).
 *
 * The scripts are held back here, as on a slow connection, so the tap is early on every
 * run and not only on a slow day. Without the keeping both tests wait in vain.
 */
import { expect, test, type Page } from '@playwright/test';

import { loginAndGetTenant, safeGoto } from './e2e-utils';

/** Keeps the page's scripts from arriving until the returned function is called. */
async function holdScripts(page: Page): Promise<() => void> {
    let release!: () => void;
    const released = new Promise<void>((resolve) => { release = resolve; });
    await page.route('**/_next/static/chunks/**', async (route) => {
        await released;
        await route.continue();
    });
    return release;
}

test.describe('A tap before the scripts of the page have arrived', () => {
    test.beforeEach(async ({ page }) => {
        const slug = await loginAndGetTenant(page);
        await safeGoto(page, `/t/${slug}/dashboard`);
    });

    for (const { what, trigger, opens } of [
        { what: 'opens the dialog of a button', trigger: '#new-risk-btn', opens: '#risk-title' },
        { what: 'opens a menu', trigger: '[data-testid="top-chrome-user-menu"]', opens: '[data-testid="user-menu-display-email"]' },
    ]) {
        test(what, async ({ page }) => {
            const release = await holdScripts(page);
            await safeGoto(page, new URL('risks', page.url()).pathname);
            await page.locator(trigger).click();
            await expect(page.locator(opens)).toHaveCount(0);
            release();
            await expect(page.locator(opens)).toBeVisible({ timeout: 30_000 });
        });
    }
});
