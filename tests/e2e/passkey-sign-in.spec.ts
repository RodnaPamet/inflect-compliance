/**
 * A person adds a passkey, and their next sign-in is held until it is used:
 * the whole ceremony, in a real browser against a virtual authenticator
 * (Chromium's own, over CDP).
 *
 * MUTATING, so it runs in its own isolated tenant. The harness sets
 * AUTH_TEST_MODE, which turns off the every-sign-in floor, so the workspace's
 * own policy asks here; both hold a sign-in at the same challenge.
 *
 * One `test()` with `test.step(...)`: add, then use, is one sequence.
 */
import type { Page } from '@playwright/test';
import { test, expect } from './fixtures';
import { safeGoto, waitForHydration } from './e2e-utils';

/** A device that holds passkeys and confirms the person without asking. */
async function plugInAuthenticator(page: Page) {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('WebAuthn.enable');
    await cdp.send('WebAuthn.addVirtualAuthenticator', {
        options: {
            protocol: 'ctap2',
            transport: 'internal',
            hasResidentKey: true,
            hasUserVerification: true,
            isUserVerified: true,
            automaticPresenceSimulation: true,
        },
    });
}

/** Sign in with the password, up to the second factor. */
async function signInToTheChallenge(page: Page, slug: string, email: string, password: string) {
    await page.context().clearCookies();
    await safeGoto(page, '/login', { waitUntil: 'domcontentloaded' });
    const form = page.locator('#credentials-form');
    await waitForHydration(page, '#credentials-form');
    await form.locator('input[type="email"]').fill(email);
    await form.locator('input[type="password"]').fill(password);
    await form.locator('button[type="submit"]').click();
    await page.waitForURL(`**/t/${slug}/auth/mfa**`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
}

test('a passkey is added, and the next sign-in is held until it is used', async ({
    authedPage: page,
    isolatedTenant: { tenantSlug: slug, ownerEmail, ownerPassword },
}) => {
    const main = page.getByRole('main');
    const passkeys = main.getByTestId('mfa-passkeys');
    await plugInAuthenticator(page);

    await test.step('add a passkey', async () => {
        await safeGoto(page, `/t/${slug}/security/mfa`, { waitUntil: 'domcontentloaded' });
        const add = main.locator('#mfa-add-passkey-btn');
        await expect(add).toBeEnabled({ timeout: 30_000 });
        await add.click();
        await expect(main.getByText('Passkey added.')).toBeVisible({ timeout: 30_000 });
        await expect(passkeys.getByRole('listitem')).toHaveCount(1);
        await expect(passkeys).toContainText('Not used yet');
    });

    await test.step('require a second factor: the passkey counts as the one an owner must hold first', async () => {
        const status = await page.evaluate(async (url) => {
            const res = await fetch(url, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ mfaPolicy: 'REQUIRED' }),
            });
            return res.status;
        }, `/api/t/${slug}/security/mfa/policy`);
        expect(status).toBe(200);
    });

    await test.step('the password alone opens nothing', async () => {
        await signInToTheChallenge(page, slug, ownerEmail, ownerPassword);
        await safeGoto(page, `/t/${slug}/controls`, { waitUntil: 'domcontentloaded' });
        await expect(page).toHaveURL(new RegExp(`/t/${slug}/auth/mfa`));
    });

    await test.step('the passkey finishes the sign-in', async () => {
        await main.locator('#mfa-use-passkey').click();
        await page.waitForURL(`**/t/${slug}/controls`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    });

    await test.step('it shows as used, and as the last factor it cannot be removed', async () => {
        await safeGoto(page, `/t/${slug}/security/mfa`, { waitUntil: 'domcontentloaded' });
        await expect(passkeys.getByRole('listitem')).toHaveCount(1, { timeout: 30_000 });
        await expect(passkeys).toContainText('Last used');
        await expect(passkeys.getByRole('button')).toHaveCount(0);
    });
});
