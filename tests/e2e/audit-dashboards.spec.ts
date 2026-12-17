/**
 * Infleqt Audit 4H (#6245; owner decision 96) — the three dashboards in the
 * browser, on the seed's audit firm.
 *
 * The partner opens a client workspace for this run and invites a client
 * manager. Before any audit:
 *
 *   - the audit dashboard says the workspace has no audit;
 *   - the firm dashboard lists the client with "No open audit";
 *   - the client's dashboard says nothing has been asked;
 *
 * none of them a row of zeros. Then the partner opens an audit with one
 * overdue request and one due in ten days, both asked of the manager, and a
 * draft. Each dashboard shows exactly those figures, the draft in none of
 * the client's or the firm's.
 *
 * The firm's totals are shared with every other spec running against the
 * seed's firm, so only this client's row is read there.
 */
import type { BrowserContext, Page } from '@playwright/test';
import { test, expect } from './fixtures';
import { safeGoto } from './e2e-utils';
import { created, tenantApi } from './tenant-members';
import { FIRM_SLUG, PARTNER, SAME_ORIGIN, addClient, signInClient, signedInContext } from './audit-firm-session';

/** The page's own content: a streamed duplicate of the page can sit outside it. */
const main = (page: Page) => page.getByRole('main');

/** A UTC day, as the request API takes it, `days` from today. */
function day(days: number): string {
    return new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

test.describe('Audit dashboards', () => {
    test.describe.configure({ timeout: 300_000 });

    test('the audit, firm and client dashboards: empty before an audit, then the figures of one', async ({ browser }, testInfo) => {
        const uid = Date.now().toString(36);
        const slug = `audit-dashboards-${uid}`;
        const clientName = `Dashboards ${uid}`;
        const contexts: BrowserContext[] = [];

        let tenantId = '';
        await test.step('the partner opens a client workspace for this run', async () => {
            const { ctx, page } = await signedInContext(browser, testInfo, PARTNER);
            try {
                const res = await page.request.post(`/api/org/${FIRM_SLUG}/tenants`, {
                    data: { name: clientName, slug },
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
            const manager = await addClient(partner, browser, slug, 'MANAGER', testInfo, 'audit-dashboards');
            const clientSession = await signInClient(browser, testInfo, manager, slug);
            contexts.push(clientSession.ctx);
            const client = clientSession.page;
            const firmRow = () =>
                main(partner).locator('#firm-dashboard-table tr', { has: partner.getByRole('link', { name: clientName }) });

            await test.step('before any audit, every dashboard says so, and none shows zeros', async () => {
                await safeGoto(partner, `/t/${slug}/dashboard`, { waitUntil: 'domcontentloaded' });
                await expect(main(partner).locator('#audit-dashboard-no-audit')).toBeVisible({ timeout: 30_000 });
                await expect(main(partner).locator('#audit-dashboard-overdue')).toHaveCount(0);

                await safeGoto(partner, `/org/${FIRM_SLUG}`, { waitUntil: 'domcontentloaded' });
                await expect(main(partner).getByTestId(`firm-dashboard-gap-${tenantId}`)).toHaveText('No open audit', {
                    timeout: 30_000,
                });

                await expect(main(client).locator('#client-dashboard-nothing')).toBeVisible({ timeout: 30_000 });
                await expect(main(client).locator('#client-dashboard-waiting')).toHaveCount(0);
            });

            const api = tenantApi(partner, slug);
            const audit = await created<{ id: string }>(await api('/audits', { title: `Year-end ${uid}` }), 'an audit');
            const ask = (title: string, dueDate: string, open: boolean) =>
                api('/audits/evidence-requests', {
                    auditId: audit.id,
                    title,
                    dueDate,
                    requesteeIds: [manager.ownerUserId],
                    open,
                });
            await created(await ask(`Bank letters ${uid}`, day(-3), true), 'the overdue request');
            await created(await ask(`Payroll ${uid}`, day(10), true), 'the request due soon');
            await created(await ask(`Board minutes ${uid}`, day(5), false), 'the draft');

            await test.step('the audit dashboard shows the audit and its figures', async () => {
                await safeGoto(partner, `/t/${slug}/dashboard`, { waitUntil: 'domcontentloaded' });
                const value = (id: string) => main(partner).locator(`#${id} [data-metric-card-value]`);
                await expect(value('audit-dashboard-overdue')).toHaveText('1', { timeout: 30_000 });
                await expect(value('audit-dashboard-upcoming')).toHaveText('1');
                await expect(value('audit-dashboard-awaiting')).toHaveText('0');
                await expect(main(partner).locator('#audit-dashboard-upcoming-list')).toContainText(`Payroll ${uid}`);
            });

            await test.step("the firm dashboard's row for this client counts the opened requests, not the draft", async () => {
                await safeGoto(partner, `/org/${FIRM_SLUG}`, { waitUntil: 'domcontentloaded' });
                const cells = firmRow().getByRole('cell');
                await expect(cells.nth(1)).toHaveText(`Year-end ${uid}`, { timeout: 30_000 });
                await expect(cells.nth(2)).toHaveText('1'); // overdue
                await expect(cells.nth(3)).toHaveText('0'); // awaiting review
                await expect(cells.nth(4)).toHaveText('1'); // due in 30 days
                await expect(cells.nth(5)).toHaveText('2'); // open requests
                await expect(firmRow().getByRole('link', { name: clientName })).toHaveAttribute(
                    'href',
                    `/t/${slug}/dashboard?audit=${audit.id}`,
                );
            });

            await test.step("the client's dashboard shows what is asked of them", async () => {
                await safeGoto(client, `/t/${slug}/client`, { waitUntil: 'domcontentloaded' });
                await expect(main(client).locator('#client-dashboard-waiting')).toHaveText('2', { timeout: 30_000 });
                await expect(main(client).locator('#client-dashboard-overdue')).toHaveText('1');
                await expect(main(client).locator('#client-dashboard-upcoming')).toHaveText('1');
                await expect(main(client).locator('#client-dashboard-with-auditor')).toHaveText('0');
                await expect(main(client).locator('#client-dashboard-upcoming-list')).toContainText(`Payroll ${uid}`);
                await expect(main(client).locator('#client-dashboard')).not.toContainText(`Board minutes ${uid}`);
            });
        } finally {
            for (const ctx of contexts) await ctx.close().catch(() => undefined);
            if (tenantId) {
                // The firm's own removal, as in the client exchange spec.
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
