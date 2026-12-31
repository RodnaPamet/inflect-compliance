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

/** Make the workspace ask for a second factor at every sign-in. */
async function requireSecondFactor(page: Page, slug: string) {
    const status = await page.evaluate(async (url) => {
        const res = await fetch(url, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ mfaPolicy: 'REQUIRED' }),
        });
        return res.status;
    }, `/api/t/${slug}/security/mfa/policy`);
    expect(status).toBe(200);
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
        await requireSecondFactor(page, slug);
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

/** Show a QR code on the computer, use it on the phone, and type the phone's number on the computer. */
async function byPhone(page: Page, phone: Page) {
    const main = page.getByRole('main');
    const answer = page.waitForResponse((res) => res.url().endsWith('/passkey/phone/start'));
    await main.locator('#mfa-phone-passkey-btn').click();
    const { token } = (await (await answer).json()) as { token: string };
    await expect(main.locator('#mfa-qr-code')).toBeVisible();

    await phone.goto('about:blank'); // only the fragment differs from the last one
    await safeGoto(phone, `/passkey#${token}`, { waitUntil: 'domcontentloaded' });
    await expect(phone.getByRole('button', { name: /^(Add|Use) the passkey$/ })).toBeVisible({ timeout: 30_000 });
    await phone.locator('#phone-passkey-go').click({ timeout: 30_000 });
    const number = await phone.getByTestId('phone-passkey-number').innerText({ timeout: 30_000 });
    expect(number).toMatch(/^\d{6}$/);
    await main.locator('#mfa-phone-passkey-number').fill(number);
    await main.locator('#mfa-phone-passkey-confirm').click();
}

test('a passkey on a phone is added and used by a QR code, from a computer that has none', async ({
    authedPage: page,
    browser,
    baseURL,
    isolatedTenant: { tenantSlug: slug, ownerEmail, ownerPassword },
}) => {
    const phoneContext = await browser.newContext({ baseURL });
    try {
        const phone = await phoneContext.newPage();
        await plugInAuthenticator(phone);
        const main = page.getByRole('main');

        await test.step('add it', async () => {
            await safeGoto(page, `/t/${slug}/security/mfa`, { waitUntil: 'domcontentloaded' });
            await expect(main.locator('#mfa-phone-passkey-btn')).toBeEnabled({ timeout: 30_000 });
            await byPhone(page, phone);
            await expect(main.getByText('Passkey added.')).toBeVisible({ timeout: 30_000 });
        });

        await test.step('sign in with it', async () => {
            await requireSecondFactor(page, slug);
            await signInToTheChallenge(page, slug, ownerEmail, ownerPassword);
            // One passkey button: the QR code is offered once this computer's own
            // passkey prompt has not worked, here closed as a person would.
            await expect(main.locator('#mfa-phone-passkey-btn')).toHaveCount(0);
            await page.evaluate(() => {
                navigator.credentials.get = () => Promise.reject(new DOMException('closed', 'NotAllowedError'));
            });
            await main.locator('#mfa-use-passkey').click();
            await expect(main.getByTestId('mfa-challenge-error')).toBeVisible({ timeout: 30_000 });
            await byPhone(page, phone);
            await page.waitForURL((url) => !url.pathname.includes('/auth/mfa'), {
                waitUntil: 'domcontentloaded',
                timeout: 30_000,
            });
            await safeGoto(page, `/t/${slug}/controls`, { waitUntil: 'domcontentloaded' });
            await expect(page).toHaveURL(new RegExp(`/t/${slug}/controls`));
        });
    } finally {
        await phoneContext.close();
    }
});
