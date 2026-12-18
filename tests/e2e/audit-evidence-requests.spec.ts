/**
 * Evidence requests — E2E (#6039).
 *
 * One scenario across two people in an isolated tenant: the owner, doing the
 * audit's fieldwork, and a client EDITOR asked for evidence.
 *
 *   owner   imports a request from a CSV naming the client, and sends it
 *           without an email;
 *   client  finds it under "Asked of me", uploads a file as evidence, submits;
 *   owner   returns it with a reason;
 *   client  submits again;
 *   owner   accepts it.
 *
 * Each person acts in their own browser context, through the screens; only
 * the audit itself is made through the API. Steps are `test.step`s of one
 * `test()`, so nothing carries between tests.
 */
import type { Page } from '@playwright/test';
import { test, expect } from './fixtures';
import { addTenantMember, created, signInToWorkspace, tenantApi } from './tenant-members';

test.describe('Evidence requests', () => {
    test.describe.configure({ timeout: 240_000 });

    test('import → submit → return → resubmit → accept', async ({ authedPage: owner, isolatedTenant, browser }, testInfo) => {
        const slug = isolatedTenant.tenantSlug;
        const uid = Date.now().toString(36);
        const title = `Access review evidence ${uid}`;

        const audit = await created<{ id: string }>(
            await tenantApi(owner, slug)('/audits', { title: `Evidence request audit ${uid}` }),
            'an audit',
        );
        const client = await addTenantMember(owner, browser, slug, 'EDITOR', testInfo, 'evidence-request-client');

        const status = (page: Page) => page.getByRole('main').getByText(/^(Open|Submitted|Returned|Accepted)$/).first();

        await test.step('the owner imports the request and sends it without an email', async () => {
            await owner.goto(`/t/${slug}/audits/requests/import?audit=${audit.id}`);
            await owner.setInputFiles('#evidence-request-import-file', {
                name: 'requests.csv',
                mimeType: 'text/csv',
                buffer: Buffer.from(
                    `title,description,requestee_emails\n"${title}",Last quarter's review and its sign-off,${client.ownerEmail}\n`,
                ),
            });
            await expect(owner.locator('#evidence-request-import-count')).toContainText('1');
            await owner.click('#evidence-request-import-request');
            await owner.click('#evidence-request-email-skip');
            await expect(owner.locator('#evidence-request-import-created')).toContainText('1 request sent', { timeout: 30_000 });
        });

        const list = await owner.request.get(`/api/t/${slug}/audits/evidence-requests?auditId=${audit.id}`);
        expect(list.ok()).toBe(true);
        const requestId = ((await list.json()) as { requests: Array<{ id: string; title: string }> }).requests.find(
            (r) => r.title === title,
        )?.id;
        expect(requestId, 'the imported request is listed').toBeTruthy();
        const detailUrl = `/t/${slug}/audits/requests/${requestId}`;

        const clientCtx = await browser.newContext({ baseURL: testInfo.project.use.baseURL, ignoreHTTPSErrors: true });
        try {
            const clientPage = await clientCtx.newPage();
            await signInToWorkspace(clientPage, client, slug);

            await test.step('the client finds it under "Asked of me", uploads evidence and submits', async () => {
                await clientPage.goto(`/t/${slug}/audits/requests`);
                // A row reads "R-<n> - <title>" (Infleqt Audit 4Ua).
                const row = clientPage.locator('#evidence-requests-table').getByText(title, { exact: false });
                await expect(row).toBeVisible({ timeout: 30_000 });
                await row.click();
                await clientPage.waitForURL(`**${detailUrl}`);

                await clientPage.setInputFiles('#evidence-request-file', {
                    name: `access-review-${uid}.txt`,
                    mimeType: 'text/plain',
                    buffer: Buffer.from(`Access review ${uid}\n`),
                });
                await expect(clientPage.locator('#evidence-request-evidence li')).toHaveCount(1, { timeout: 30_000 });

                await clientPage.click('#evidence-request-submit');
                await clientPage.fill('#evidence-request-act-text', 'Attached the signed review.');
                await clientPage.click('#evidence-request-act-confirm');
                await expect(status(clientPage)).toHaveText('Submitted');
            });

            await test.step('the owner returns it with a reason', async () => {
                await owner.goto(detailUrl);
                await owner.click('#evidence-request-return');
                await expect(owner.locator('#evidence-request-act-confirm')).toBeDisabled();
                await owner.fill('#evidence-request-act-text', 'The sign-off page is missing.');
                await owner.click('#evidence-request-act-confirm');
                await expect(status(owner)).toHaveText('Returned');
                await expect(owner.getByRole('main').getByText('The sign-off page is missing.').first()).toBeVisible();
            });

            await test.step('the client submits again', async () => {
                await clientPage.goto(detailUrl);
                await expect(status(clientPage)).toHaveText('Returned');
                await clientPage.click('#evidence-request-submit');
                await clientPage.click('#evidence-request-act-confirm');
                await expect(status(clientPage)).toHaveText('Submitted');
            });
        } finally {
            await clientCtx.close();
        }

        await test.step('the owner accepts it', async () => {
            await owner.goto(detailUrl);
            await owner.click('#evidence-request-accept');
            await owner.locator('[data-modal-confirm]').click();
            await expect(status(owner)).toHaveText('Accepted');
            await expect(owner.locator('#evidence-request-accept')).toHaveCount(0);
        });
    });
});
