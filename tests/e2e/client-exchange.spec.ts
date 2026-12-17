/**
 * Infleqt Audit 3H (#6241) — the whole exchange between an audit firm and its
 * client, in the browser, with two auditors and two client users.
 *
 *   partner   the seed's audit-firm owner (`partner@acme.com`) opens a client
 *             workspace for this test through the firm console's API, invites a
 *             second auditor and two client users (a manager and a
 *             contributor), opens one request asked of the contributor and
 *             keeps a second one as a draft;
 *   boris     (contributor) finds the request, is refused a file of a kind the
 *             request does not take before it is sent, uploads one it does
 *             take, comments and submits;
 *   auditor   (the second auditor, a named requester) sees the file and the
 *             comment on the firm's page, and returns the request with a reason;
 *   boris     reads the reason and submits again;
 *   partner   accepts it;
 *   ana       (manager) sees the request, accepted, and has nothing to answer.
 *
 * Throughout, the client's frame reaches neither the draft nor the firm's
 * findings, controls or request pages: a page sends a Client to its home, an
 * API answers 403, and the draft reads as not found.
 *
 * The client workspace is new for each run, so nothing here touches another
 * spec's data; it is removed from the firm at the end (the firm's own soft
 * delete). Every person but the partner is registered on their own, which
 * gives each a workspace tracked for teardown like any isolated tenant.
 */
import type { BrowserContext, Page } from '@playwright/test';
import { test, expect } from './fixtures';
import { safeGoto } from './e2e-utils';
import { addTenantMember, created, tenantApi } from './tenant-members';
import { FIRM_SLUG, PARTNER, SAME_ORIGIN, addClient, signInClient, signedInContext } from './audit-firm-session';

/** The request's status, as the page shows it. */
const status = (page: Page) => page.getByRole('main').getByText(/^(Open|Submitted|Returned|Accepted)$/).first();

test.describe('Client exchange', () => {
    test.describe.configure({ timeout: 360_000 });

    test('two auditors and two client users, open → upload → comment → submit → return → resubmit → accept', async ({ browser }, testInfo) => {
        const uid = Date.now().toString(36);
        const slug = `client-exchange-${uid}`;
        const title = `Leaver list ${uid}`;
        const draftTitle = `Board minutes ${uid}`;
        const comment = `The list is from HR's system, ${uid}.`;
        const reason = `The leaving dates are missing, ${uid}.`;
        const contexts: BrowserContext[] = [];

        let tenantId = '';
        await test.step('the partner opens a client workspace for this run', async () => {
            const { ctx, page } = await signedInContext(browser, testInfo, PARTNER);
            try {
                const res = await page.request.post(`/api/org/${FIRM_SLUG}/tenants`, {
                    data: { name: `Client exchange ${uid}`, slug },
                    headers: SAME_ORIGIN,
                    failOnStatusCode: false,
                });
                tenantId = (await created<{ tenant: { id: string } }>(res, 'the client workspace')).tenant.id;
            } finally {
                await ctx.close();
            }
        });

        // A fresh sign-in, so the session's memberships carry the new workspace.
        const partnerSession = await signedInContext(browser, testInfo, PARTNER);
        contexts.push(partnerSession.ctx);
        const partner = partnerSession.page;
        try {
            const auditor = await addTenantMember(partner, browser, slug, 'AUDITOR', testInfo, 'client-exchange-auditor');
            const ana = await addClient(partner, browser, slug, 'MANAGER', testInfo);
            const boris = await addClient(partner, browser, slug, 'CONTRIBUTOR', testInfo);

            const api = tenantApi(partner, slug);
            const audit = await created<{ id: string }>(await api('/audits', { title: `Year-end audit ${uid}` }), 'an audit');
            const request = await created<{ id: string }>(
                await api('/audits/evidence-requests', {
                    auditId: audit.id,
                    title,
                    description: 'Everyone who left in the year, with their last working day.',
                    requesterIds: [auditor.ownerUserId],
                    requesteeIds: [boris.ownerUserId],
                    open: true,
                }),
                'the open request',
            );
            const draft = await created<{ id: string }>(
                await api('/audits/evidence-requests', {
                    auditId: audit.id,
                    title: draftTitle,
                    requesteeIds: [boris.ownerUserId],
                }),
                'the draft request',
            );
            const clientUrl = `/t/${slug}/client/requests/${request.id}`;
            const firmUrl = `/t/${slug}/audits/requests/${request.id}`;

            const borisSession = await signInClient(browser, testInfo, boris, slug);
            contexts.push(borisSession.ctx);
            const b = borisSession.page;

            await test.step('the contributor sees the open request and not the draft', async () => {
                const table = b.locator('#client-requests-table');
                // A row reads "R-<n> - <title>" (4Ua).
                await expect(table.getByText(title, { exact: false })).toBeVisible({ timeout: 30_000 });
                await expect(table.getByText(draftTitle, { exact: false })).toHaveCount(0);
                await safeGoto(b, `/t/${slug}/client/requests/${draft.id}`, { waitUntil: 'domcontentloaded' });
                await expect(b.getByText('This request does not exist, or it is not shared with you.')).toBeVisible({ timeout: 30_000 });
            });

            await test.step("the client frame reaches none of the firm's pages or APIs", async () => {
                for (const path of [`/t/${slug}/findings`, `/t/${slug}/controls`, firmUrl, `/t/${slug}/dashboard`]) {
                    await safeGoto(b, path, { waitUntil: 'domcontentloaded' });
                    await b.waitForURL(`**/t/${slug}/client`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
                }
                for (const path of ['/findings', '/controls', '/evidence', `/audits/evidence-requests/${request.id}`]) {
                    const res = await b.request.get(`/api/t/${slug}${path}`, { failOnStatusCode: false });
                    expect(res.status(), `GET /api/t/<client>${path}`).toBe(403);
                }
            });

            await test.step('the contributor is refused a file of the wrong kind, uploads one, comments and submits', async () => {
                await safeGoto(b, `/t/${slug}/client`, { waitUntil: 'domcontentloaded' });
                await b.locator('#client-requests-table').getByText(title, { exact: false }).click();
                await b.waitForURL(`**${clientUrl}`);
                await expect(status(b)).toHaveText('Open', { timeout: 30_000 });

                await b.setInputFiles('#client-request-file', {
                    name: 'leavers.exe',
                    mimeType: 'application/x-msdownload',
                    buffer: Buffer.from('MZ'),
                });
                await expect(b.locator('#client-request-upload-refused')).toBeVisible();

                await b.setInputFiles('#client-request-file', {
                    name: `leavers-${uid}.csv`,
                    mimeType: 'text/csv',
                    buffer: Buffer.from('name,last_day\nA. Person,2026-06-30\n'),
                });
                await expect(b.locator('#client-request-upload-refused')).toHaveCount(0);
                await b.click('#client-request-upload-submit');
                await expect(b.locator('#client-request-items-list [data-testid="request-item"]')).toHaveCount(1, { timeout: 30_000 });

                // The discussion is its own tab (4Ub, decision 106).
                await b.click('#client-request-tab-discussion');
                await b.fill('#client-request-comments-new', comment);
                await b.click('#client-request-comments-post');
                await expect(b.getByRole('main').getByText(comment)).toBeVisible({ timeout: 30_000 });

                // Submit is the header's step, and asks for the note (decision 107).
                await b.click('#client-request-submit');
                await b.fill('#client-request-note', 'Attached the list from HR.');
                await b.click('#client-request-submit-confirm');
                await expect(status(b)).toHaveText('Submitted', { timeout: 30_000 });
            });

            const auditorSession = await signedInContext(browser, testInfo, auditor);
            contexts.push(auditorSession.ctx);
            const a = auditorSession.page;

            await test.step("the second auditor sees the client's file and comment, and returns it", async () => {
                await safeGoto(a, firmUrl, { waitUntil: 'domcontentloaded' });
                await expect(a.locator('#evidence-request-client-items-list')).toContainText(`leavers-${uid}.csv`, { timeout: 30_000 });
                await a.click('#evidence-request-tab-discussion');
                await expect(a.getByRole('main').getByText(comment)).toBeVisible({ timeout: 30_000 });
                await a.click('#evidence-request-return');
                await a.fill('#evidence-request-act-text', reason);
                await a.click('#evidence-request-act-confirm');
                await expect(status(a)).toHaveText('Returned', { timeout: 30_000 });
            });

            await test.step('the contributor reads the reason and submits again', async () => {
                await safeGoto(b, clientUrl, { waitUntil: 'domcontentloaded' });
                await expect(b.locator('#client-request-returned')).toContainText(reason, { timeout: 30_000 });
                // The History tab tells the same story, with the auditor named (decision 108).
                await b.click('#client-request-tab-history');
                await expect(b.locator('#client-request-timeline [data-step="RETURNED"]')).toContainText(reason);
                await b.click('#client-request-submit');
                await b.click('#client-request-submit-confirm');
                await expect(status(b)).toHaveText('Submitted', { timeout: 30_000 });
            });

            await test.step('the partner accepts it', async () => {
                await safeGoto(partner, firmUrl, { waitUntil: 'domcontentloaded' });
                await partner.click('#evidence-request-accept');
                await partner.locator('[data-modal-confirm]').click();
                await expect(status(partner)).toHaveText('Accepted', { timeout: 30_000 });
            });

            await test.step('both client users see it accepted; the manager has nothing to answer', async () => {
                await safeGoto(b, clientUrl, { waitUntil: 'domcontentloaded' });
                await expect(status(b)).toHaveText('Accepted', { timeout: 30_000 });

                const anaSession = await signInClient(browser, testInfo, ana, slug);
                contexts.push(anaSession.ctx);
                const m = anaSession.page;
                // Accepted requests are out of the list until "Show accepted" (4Ua, decision 101).
                await expect(m.locator('#client-requests-table').getByText(title, { exact: false })).toHaveCount(0);
                await m.locator('#client-requests-show-accepted').click();
                await m.waitForURL(`**/t/${slug}/client?accepted=1`);
                await m.locator('#client-requests-table').getByText(title, { exact: false }).click();
                await m.waitForURL(`**${clientUrl}`);
                await expect(status(m)).toHaveText('Accepted', { timeout: 30_000 });
                await expect(m.locator('#client-request-submit')).toHaveCount(0);
                await expect(m.locator('#client-request-upload')).toHaveCount(0);
            });
        } finally {
            for (const ctx of contexts) await ctx.close().catch(() => undefined);
            if (tenantId) {
                // The firm's own removal; the workspace is not in the isolated-tenant
                // tracker, whose teardown would also delete its owner, the seed's partner.
                const { ctx, page } = await signedInContext(browser, testInfo, PARTNER);
                try {
                    await page.request.delete(`/api/org/${FIRM_SLUG}/tenants/${tenantId}`, {
                        headers: SAME_ORIGIN,
                        failOnStatusCode: false,
                    });
                } finally {
                    await ctx.close();
                }
            }
        }
    });
});
