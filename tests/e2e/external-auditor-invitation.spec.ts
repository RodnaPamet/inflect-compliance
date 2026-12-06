/**
 * #6044 (auditor step 15b) — an External auditor end to end, through the
 * product's own paths: an owner invites one from the External auditors pane,
 * sharing two areas; the invitee redeems the invitation and sees exactly those
 * areas in the external-audit workspace; the owner revokes the access, and the
 * same session then sees nothing shared.
 */
import type { Page } from '@playwright/test';
import { test, expect } from './fixtures';
import { createIsolatedTenant, safeGoto } from './e2e-utils';
import { created } from './tenant-members';

/** Sign in with a password and leave the page wherever sign-in landed. */
async function signIn(page: Page, credentials: { ownerEmail: string; ownerPassword: string }): Promise<void> {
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
    await page.waitForURL((url) => !url.pathname.startsWith('/login'), { waitUntil: 'domcontentloaded', timeout: 60_000 });
}

test.describe('External auditor invitation', () => {
    test.describe.configure({ timeout: 240_000 });

    test('invite → redeem → sees the shared areas → revoke → sees nothing', async ({ authedPage: owner, isolatedTenant, browser }, testInfo) => {
        const slug = isolatedTenant.tenantSlug;
        const baseURL = testInfo.project.use.baseURL;
        if (!baseURL) throw new Error('the project needs a baseURL');
        // Registered on their own (which gives them a workspace of their own, tracked for teardown).
        const auditor = await createIsolatedTenant({ baseURL, namePrefix: 'external-auditor' });

        let inviteUrl = '';
        await test.step('the owner invites an External auditor for Risks and Evidence', async () => {
            await owner.goto(`/t/${slug}/admin/external-auditors`);
            await owner.click('#external-auditor-invite-btn');
            await owner.fill('#external-auditor-invite-email', auditor.ownerEmail);
            await owner.click('#external-auditor-invite-view-RISKS');
            await owner.click('#external-auditor-invite-view-EVIDENCE');
            await owner.click('#external-auditor-invite-submit');
            const link = owner.locator('#external-auditor-invite-link');
            await expect(link).toContainText('/invite/', { timeout: 30_000 });
            inviteUrl = (await link.textContent()) ?? '';
            await owner.click('#external-auditor-invite-done');
            await expect(owner.locator('#external-auditors-table')).toContainText(auditor.ownerEmail, { timeout: 30_000 });
        });

        const token = inviteUrl.split('/invite/')[1]?.trim();
        expect(token, 'the invitation link carries its token').toBeTruthy();

        const ctx = await browser.newContext({ baseURL, ignoreHTTPSErrors: true });
        try {
            const theirs = await ctx.newPage();
            await signIn(theirs, auditor);

            await test.step('the invitee redeems it', async () => {
                await created(await theirs.request.post(`/api/invites/${token}`, { failOnStatusCode: false }), 'the redeemed invitation');
            });

            await test.step('signed in again, they see exactly the shared areas', async () => {
                // A fresh sign-in carries the new membership in the session.
                await theirs.context().clearCookies();
                await signIn(theirs, auditor);
                await safeGoto(theirs, `/t/${slug}/external-audit`, { waitUntil: 'domcontentloaded' });
                const areas = theirs.getByTestId('external-audit-areas');
                await expect(areas).toBeVisible({ timeout: 30_000 });
                await expect(areas.getByRole('link')).toHaveCount(2);
                await expect(areas).toContainText('Risks');
                await expect(areas).toContainText('Evidence');
            });

            await test.step('the owner revokes the access', async () => {
                await owner.goto(`/t/${slug}/admin/external-auditors`);
                await owner.locator('#external-auditors-table').getByText(auditor.ownerEmail).first().click();
                await expect(owner.getByTestId('external-auditor-sheet-state')).toHaveText('Active');
                await owner.click('#external-auditor-revoke');
                await owner.getByRole('button', { name: 'Revoke access' }).last().click();
                await expect(owner.locator('#external-auditors-table')).toContainText('Revoked', { timeout: 30_000 });
            });

            await test.step('the same session now sees nothing shared', async () => {
                await theirs.reload({ waitUntil: 'domcontentloaded' });
                await expect(theirs.getByTestId('external-audit-nothing-shared')).toBeVisible({ timeout: 30_000 });
                await expect(theirs.getByTestId('external-audit-areas')).toHaveCount(0);
            });
        } finally {
            await ctx.close();
        }
    });
});
