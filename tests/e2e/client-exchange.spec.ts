/**
 * Infleqt Audit 3H (#6241), 4UH (#6460) — the whole exchange between an audit
 * firm and its client, in the browser, with two auditors and two client users.
 *
 *   partner   the seed's audit-firm owner (`partner@acme.com`) opens a client
 *             workspace for this test through the firm console's API, invites a
 *             second auditor and two client users (a manager and a
 *             contributor), and asks for the leaver list on the request form,
 *             with a template file, the firm's own field, a tag and the second
 *             auditor as its primary. On its page the partner keeps a note,
 *             relates last year's request and turns the bell off; a second
 *             request stays a draft with a day it is sent;
 *   boris     (contributor) finds the request and what is due in My Day, takes
 *             the template, is refused a file of a kind the request does not
 *             take before it is sent, uploads one it does take with a
 *             description, corrects the description, comments and submits;
 *   ana       (manager) sees last year's request, which nobody asked of her,
 *             until the partner restricts it to the people asked;
 *   auditor   (the second auditor, whose bell for the request is on) hears of
 *             both, reads the file, its description and the comment, and
 *             returns the request with a reason;
 *   boris     reads the reason and submits again;
 *   partner   accepts it, moves a date in every request of the audit that may
 *             still change, and saves the list as a spreadsheet;
 *   ana       sees the request, accepted, and has nothing to answer.
 *
 * Throughout, the client's frame reaches neither the draft nor anything the
 * firm keeps to itself (its findings, controls and request pages, the notes,
 * tags, related requests, bell, export and find and replace): a page sends a
 * Client to its home, an API answers 403, and the draft reads as not found.
 *
 * The client workspace is new for each run, so nothing here touches another
 * spec's data; it is removed from the firm at the end (the firm's own soft
 * delete). The firm's request field is the one thing shared between runs: its
 * name and value are always the same, so a second run finds them there. Every
 * person but the partner is registered on their own, which gives each a
 * workspace tracked for teardown like any isolated tenant.
 */
import { readFileSync } from 'node:fs';
import type { APIResponse, BrowserContext, Page } from '@playwright/test';
import { test, expect } from './fixtures';
import { safeGoto, selectComboboxOption } from './e2e-utils';
import { addTenantMember, created, tenantApi } from './tenant-members';
import { FIRM_SLUG, PARTNER, SAME_ORIGIN, addClient, signInClient, signedInContext } from './audit-firm-session';

/** The request's status, as the page shows it. */
const status = (page: Page) => page.getByRole('main').getByText(/^(Draft|Open|Submitted|Returned|Accepted)$/).first();

/** An element of the page itself: Next can leave a second, hidden copy of a streamed page outside `main`. */
const on = (page: Page, selector: string) => page.getByRole('main').locator(selector);

const go = (page: Page, path: string) => safeGoto(page, path, { waitUntil: 'domcontentloaded' });

const day = (inDays: number) => new Date(Date.now() + inDays * 86_400_000).toISOString().slice(0, 10);

/** The 15th of next month: always tomorrow or later, and one click ahead in the calendar. */
function nextMonthsFifteenth(): string {
    const now = new Date();
    return new Date(Date.UTC(now.getFullYear(), now.getMonth() + 1, 15)).toISOString().slice(0, 10);
}

/** The firm's request field this test names, in the last slot: the same words every run. */
const FIELD = { slot: 3, name: 'Exchange area', value: 'PR-1 salaries' } as const;

test.describe('Client exchange', () => {
    test.describe.configure({ timeout: 480_000 });

    test('two auditors and two client users, ask → upload → comment → submit → return → resubmit → accept', async ({ browser }, testInfo) => {
        const uid = Date.now().toString(36);
        const slug = `client-exchange-${uid}`;
        const title = `Leaver list ${uid}`;
        const description = 'Everyone who left before 30 June 2025, with their last working day.';
        const draftTitle = `Board minutes ${uid}`;
        const priorTitle = `Joiner list ${uid}`;
        const tag = `People ${uid}`;
        const note = `HR sends this late every year, ${uid}.`;
        const comment = `The list is from HR's system, ${uid}.`;
        const reason = `The leaving dates are missing, ${uid}.`;
        const template = { name: `leavers-template-${uid}.csv`, mimeType: 'text/csv', buffer: Buffer.from('name,last_day\n') };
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
            const requestsApi = `/api/t/${slug}/audits/evidence-requests`;
            const read = async <T>(page: Page, path: string): Promise<T> => {
                const res = await page.request.get(path, { failOnStatusCode: false });
                expect(res.status(), `GET ${path}`).toBe(200);
                return (await res.json()) as T;
            };

            const { auditId, priorId, draftId } = await test.step('two audits, last year’s request, a draft and the firm’s field', async () => {
                const field = `/api/org/${FIRM_SLUG}/request-fields/${FIELD.slot}`;
                const named = await partner.request.put(field, { data: { name: FIELD.name }, headers: SAME_ORIGIN, failOnStatusCode: false });
                expect(named.ok(), await named.text()).toBe(true);
                const value = await partner.request.post(field, { data: { label: FIELD.value }, headers: SAME_ORIGIN, failOnStatusCode: false });
                expect([201, 409], await value.text()).toContain(value.status());

                const prior = await created(await api('/audits', { title: `Prior year audit ${uid}` }), 'last year’s audit');
                const audit = await created(await api('/audits', { title: `Year-end audit ${uid}` }), 'this year’s audit');
                const askedLastYear = await created(
                    await api('/audits/evidence-requests', {
                        auditId: prior.id,
                        title: priorTitle,
                        dueDate: day(3),
                        requesterIds: [auditor.ownerUserId],
                        requesteeIds: [boris.ownerUserId],
                        open: true,
                    }),
                    'last year’s request',
                );
                const draft = await created(
                    await api('/audits/evidence-requests', {
                        auditId: audit.id,
                        title: draftTitle,
                        description: 'Minutes of every meeting before 30 June 2025.',
                        requesteeIds: [boris.ownerUserId],
                    }),
                    'the draft request',
                );
                return { auditId: audit.id, priorId: askedLastYear.id, draftId: draft.id };
            });

            const requestId = await test.step('the partner asks for the leaver list on the form', async () => {
                await go(partner, `/t/${slug}/audits/requests`);
                // The list groups by audit (4Ua); the draft is the only request of this year's so far.
                await expect(on(partner, `[data-audit-group="${auditId}"] [data-group-count]`)).toHaveAttribute('data-group-count', '1', { timeout: 30_000 });
                await on(partner, '#evidence-requests-new').click();
                await partner.waitForURL(`**/t/${slug}/audits/requests/new**`);
                // The audit first: a form that answers a click keeps what is typed into it.
                await expect(async () => {
                    await selectComboboxOption(partner, 'evidence-requests-new-audit', `Year-end audit ${uid}`);
                    await expect(on(partner, '#evidence-requests-new-audit')).toContainText(`Year-end audit ${uid}`, { timeout: 2_000 });
                }).toPass({ timeout: 60_000 });
                await on(partner, '#evidence-request-title').fill(title);
                await on(partner, '#evidence-request-description').fill(description);

                await partner.setInputFiles('#evidence-request-form-template-file', template);
                await expect(on(partner, '#evidence-request-form-template-list')).toContainText(template.name);
                await selectComboboxOption(partner, `evidence-request-firm-field-${FIELD.slot}`, FIELD.value);

                await on(partner, '#evidence-request-tags').click();
                await partner.getByPlaceholder('Find or type a tag…').fill(tag);
                await partner.getByText(`Create tag “${tag}”`).click();
                await partner.keyboard.press('Escape');

                await selectComboboxOption(partner, 'evidence-request-requesters', new RegExp(auditor.ownerEmail));
                await partner.keyboard.press('Escape');
                await selectComboboxOption(partner, 'evidence-request-requestees', new RegExp(boris.ownerEmail));
                await partner.keyboard.press('Escape');
                await selectComboboxOption(partner, 'evidence-request-primary-requester', new RegExp(auditor.ownerEmail));

                await on(partner, '#evidence-request-request').click();
                await partner.click('#evidence-request-email-skip');
                // Made within seconds of leaving the list, and still in it: the list is read again as it opens.
                await expect(on(partner, `[data-audit-group="${auditId}"]`).getByText(title, { exact: false })).toBeVisible({ timeout: 30_000 });

                const list = await read<{ requests: Array<{ id: string; title: string }> }>(partner, `${requestsApi}?auditId=${auditId}`);
                const made = list.requests.find((r) => r.title === title);
                expect(made, 'the request is on the audit').toBeDefined();
                return made!.id;
            });
            const clientUrl = `/t/${slug}/client/requests/${requestId}`;
            const firmUrl = `/t/${slug}/audits/requests/${requestId}`;

            await test.step('its page: the firm’s field, tag and primary; a note, last year’s request, and the bell off', async () => {
                await go(partner, firmUrl);
                await expect(status(partner)).toHaveText('Open', { timeout: 30_000 });
                await expect(on(partner, `#evidence-request-fact-firm-field-${FIELD.slot}`)).toContainText(FIELD.value);
                await expect(on(partner, '#evidence-request-fact-tags')).toContainText(tag);
                await expect(on(partner, `#evidence-request-requesters-${auditor.ownerUserId}-primary`)).toBeVisible();

                await on(partner, '#evidence-request-note-new').fill(note);
                await on(partner, '#evidence-request-note-add').click();
                await expect(on(partner, '#evidence-request-notes-list')).toContainText(note, { timeout: 30_000 });

                await on(partner, '#evidence-request-bell').click();
                await partner.click('#evidence-request-bell-off');
                await expect(on(partner, '#evidence-request-bell')).toContainText('Bell off', { timeout: 30_000 });

                await on(partner, '#evidence-request-tab-related').click();
                await selectComboboxOption(partner, 'evidence-request-related-pick', new RegExp(priorTitle));
                await on(partner, '#evidence-request-related-link').click();
                await expect(on(partner, `[data-related-id="${priorId}"]`)).toContainText(`Prior year audit ${uid}`, { timeout: 30_000 });
            });

            await test.step('the draft gets a day it is sent', async () => {
                await go(partner, `/t/${slug}/audits/requests/${draftId}`);
                await expect(status(partner)).toHaveText('Draft', { timeout: 30_000 });
                await on(partner, '[data-testid="action-cluster-more"]').click();
                await partner.click('#evidence-request-release');
                await partner.click('#evidence-request-release-on');
                await partner.getByTestId('calendar-next-month').click();
                await partner.locator(`[data-day="${nextMonthsFifteenth()}"]:not([data-outside])`).click();
                await partner.click('#evidence-request-release-confirm');
                await expect(partner.locator('#evidence-request-release-confirm')).toBeHidden({ timeout: 30_000 });
                await go(partner, `/t/${slug}/audits/requests`);
                await expect(on(partner, '[data-testid="evidence-request-releases-on"]')).toHaveCount(1, { timeout: 30_000 });
                const draft = await read<{ release: { on: string } | null }>(partner, `${requestsApi}/${draftId}`);
                expect(draft.release?.on).toBe(nextMonthsFifteenth());
            });

            const auditorSession = await signedInContext(browser, testInfo, auditor);
            contexts.push(auditorSession.ctx);
            const a = auditorSession.page;
            // Before the client acts, or there is nothing to hear.
            const bell = await a.request.put(`${requestsApi}/${requestId}/bell`, { data: { state: 'ON' }, headers: SAME_ORIGIN, failOnStatusCode: false });
            expect(bell.ok(), await bell.text()).toBe(true);

            const borisSession = await signInClient(browser, testInfo, boris, slug);
            contexts.push(borisSession.ctx);
            const b = borisSession.page;

            await test.step('the contributor sees both requests, what is due in My Day, and not the draft', async () => {
                const table = on(b, '#client-requests-table');
                // A row reads "R-<n> - <title>" (4Ua).
                await expect(table.getByText(title, { exact: false })).toBeVisible({ timeout: 30_000 });
                await expect(table.getByText(priorTitle, { exact: false })).toBeVisible();
                await expect(table.getByText(draftTitle, { exact: false })).toHaveCount(0);
                await expect(on(b, `[data-testid="client-requests-my-day-upcoming"] [data-request-id="${priorId}"]`)).toBeVisible();
                await go(b, `/t/${slug}/client/requests/${draftId}`);
                await expect(b.getByText('This request does not exist, or it is not shared with you.')).toBeVisible({ timeout: 30_000 });
            });

            await test.step('the client frame reaches none of the firm’s pages or APIs', async () => {
                for (const path of [`/t/${slug}/findings`, `/t/${slug}/controls`, firmUrl, `/t/${slug}/dashboard`]) {
                    await go(b, path);
                    await b.waitForURL(`**/t/${slug}/client`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
                }
                const one = `/audits/evidence-requests/${requestId}`;
                for (const path of [
                    '/findings',
                    '/controls',
                    '/evidence',
                    one,
                    `${one}/notes`,
                    `${one}/related`,
                    `${one}/bell`,
                    `${one}/templates`,
                    '/audits/evidence-requests/tags',
                    '/audits/evidence-requests/export/xlsx',
                ]) {
                    const res = await b.request.get(`/api/t/${slug}${path}`, { failOnStatusCode: false });
                    expect(res.status(), `GET /api/t/<client>${path}`).toBe(403);
                }
                const refused: Array<[string, APIResponse]> = [];
                const send = { headers: SAME_ORIGIN, failOnStatusCode: false };
                const write = (path: string) => `/api/t/${slug}${path}`;
                refused.push(['tag', await b.request.post(write(`${one}/tags`), { data: { label: tag }, ...send })]);
                refused.push(['restrict', await b.request.put(write(`${one}/restrictions`), { data: { visibility: false }, ...send })]);
                refused.push([
                    'find and replace',
                    await b.request.post(write('/audits/evidence-requests/find-replace/preview'), {
                        data: { auditId, find: 'a', replacement: 'b' },
                        ...send,
                    }),
                ]);
                for (const [what, res] of refused) expect(res.status(), `a Client may not ${what}`).toBe(403);
            });

            await test.step('the contributor takes the template, and sees the firm’s field but nothing it keeps to itself', async () => {
                await go(b, `/t/${slug}/client`);
                await on(b, '#client-requests-table').getByText(title, { exact: false }).click();
                await b.waitForURL(`**${clientUrl}`);
                await expect(status(b)).toHaveText('Open', { timeout: 30_000 });
                await expect(on(b, `#client-request-fact-firm-field-${FIELD.slot}`)).toContainText(FIELD.value);
                await expect(on(b, `#client-request-requesters-${auditor.ownerUserId}-primary`)).toBeVisible();

                const link = on(b, '[data-testid="request-template-download"]');
                await expect(link).toContainText(template.name);
                const file = await b.request.get((await link.getAttribute('href'))!, { failOnStatusCode: false });
                expect(file.status()).toBe(200);
                expect((await file.body()).equals(template.buffer)).toBe(true);

                await expect(b.locator('#client-request-tab-related')).toHaveCount(0);
                for (const kept of [tag, note, priorTitle]) await expect(b.getByText(kept, { exact: false })).toHaveCount(0);
            });

            await test.step('is refused a file of the wrong kind, uploads one with a description, comments and submits', async () => {
                await b.setInputFiles('#client-request-file', {
                    name: 'leavers.exe',
                    mimeType: 'application/x-msdownload',
                    buffer: Buffer.from('MZ'),
                });
                await expect(b.locator('#client-request-upload-refused')).toBeVisible();

                await b.setInputFiles('#client-request-file', {
                    name: `leavers-${uid}.csv`,
                    mimeType: 'text/csv',
                    // Past the 10 MB the framework once cut a request at.
                    buffer: Buffer.concat([
                        Buffer.from('name,last_day\nA. Person,2026-06-30\n'),
                        Buffer.alloc(12 * 1024 * 1024, '\n'),
                    ]),
                });
                await expect(b.locator('#client-request-upload-refused')).toHaveCount(0);
                await b.fill('#client-request-file-description', 'Leavers of the first half.');
                await b.click('#client-request-upload-submit');
                const item = on(b, '#client-request-items-list [data-testid="request-item"]');
                await expect(item).toHaveCount(1, { timeout: 30_000 });
                await expect(item).toContainText('Leavers of the first half.');

                // Only the person who added it changes what it says it is (4Um).
                await item.locator('[id^="client-request-items-describe-"]').click();
                await b.fill('#client-request-describe-text', 'Leavers of the whole year.');
                await b.click('#client-request-describe-save');
                await expect(item).toContainText('Leavers of the whole year.', { timeout: 30_000 });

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

            const anaSession = await signInClient(browser, testInfo, ana, slug);
            contexts.push(anaSession.ctx);
            const m = anaSession.page;

            await test.step('a request restricted to the people asked leaves the manager’s list, and stays with the contributor', async () => {
                await expect(on(m, '#client-requests-table').getByText(priorTitle, { exact: false })).toBeVisible({ timeout: 30_000 });

                await go(partner, `/t/${slug}/audits/requests/${priorId}`);
                await on(partner, '#evidence-request-restrictions-change').click();
                await partner.click('#evidence-request-restrictions-dialog-visibility');
                await partner.click('#evidence-request-restrictions-save');
                await expect(on(partner, '#evidence-request-restriction-visibility')).toBeVisible({ timeout: 30_000 });

                await go(m, `/t/${slug}/client`);
                await expect(on(m, '#client-requests-table').getByText(title, { exact: false })).toBeVisible({ timeout: 30_000 });
                await expect(on(m, '#client-requests-table').getByText(priorTitle, { exact: false })).toHaveCount(0);
                const hidden = await m.request.get(`/api/t/${slug}/client/requests/${priorId}`, { failOnStatusCode: false });
                expect(hidden.status()).toBe(404);

                await go(b, `/t/${slug}/client/requests/${priorId}`);
                await expect(on(b, '#client-request-restriction-visibility')).toBeVisible({ timeout: 30_000 });
            });

            await test.step('the second auditor hears of it, finds it in My Day, reads it all, and returns it', async () => {
                type Bell = { type: string; linkUrl: string | null };
                const about = async (page: Page) =>
                    (await read<Bell[]>(page, `/api/t/${slug}/notifications`)).filter((n) => n.linkUrl?.includes(requestId)).map((n) => n.type);
                // The partner's silence means something only once the auditor's bells are there.
                await expect.poll(() => about(a), { timeout: 30_000 }).toEqual(expect.arrayContaining(['EVIDENCE_REQUEST_UPDATE', 'COMMENT_ADDED']));
                expect(await about(partner)).toEqual([]);
                // The comment's bell leads to the comment, not to the audit it belongs to.
                const told = (await read<Bell[]>(a, `/api/t/${slug}/notifications`)).find((n) => n.type === 'COMMENT_ADDED');
                expect(told?.linkUrl).toBe(`${firmUrl}?tab=discussion`);

                await go(a, `/t/${slug}/audits/requests`);
                const toDecide = on(a, `[data-testid="evidence-requests-my-day-toDecide"] [data-request-id="${requestId}"]`);
                await toDecide.getByRole('link').first().click();
                await a.waitForURL(new RegExp(`/audits/requests/${requestId}`), { timeout: 30_000 });
                await expect(on(a, '#evidence-request-client-items-list')).toContainText(`leavers-${uid}.csv`, { timeout: 30_000 });
                await expect(on(a, '#evidence-request-client-items-list')).toContainText('Leavers of the whole year.');
                // The partner's note: read by the firm, changed only by who wrote it (4Ue).
                await expect(on(a, '#evidence-request-notes-list')).toContainText(note);
                await expect(on(a, '[id^="evidence-request-note-edit-button-"]')).toHaveCount(0);
                await a.click('#evidence-request-tab-discussion');
                await expect(a.getByRole('main').getByText(comment)).toBeVisible({ timeout: 30_000 });
                await a.click('#evidence-request-return');
                await a.fill('#evidence-request-act-text', reason);
                await a.click('#evidence-request-act-confirm');
                await expect(status(a)).toHaveText('Returned', { timeout: 30_000 });

                // Back within seconds, My Day has let it go: the page kept from before is read again.
                await a.goBack();
                await expect(on(a, '[data-testid="evidence-requests-my-day"]').first()).toBeVisible({ timeout: 30_000 });
                await expect(toDecide).toHaveCount(0, { timeout: 30_000 });
            });

            await test.step('the contributor reads the reason and submits again', async () => {
                await go(b, clientUrl);
                await expect(b.locator('#client-request-returned')).toContainText(reason, { timeout: 30_000 });
                // The History tab tells the same story, with the auditor named (decision 108).
                await b.click('#client-request-tab-history');
                await expect(b.locator('#client-request-timeline [data-step="RETURNED"]')).toContainText(reason);
                await b.click('#client-request-submit');
                await b.click('#client-request-submit-confirm');
                await expect(status(b)).toHaveText('Submitted', { timeout: 30_000 });
            });

            await test.step('the partner accepts it', async () => {
                await go(partner, firmUrl);
                await on(partner, '#evidence-request-accept').click();
                await partner.locator('[data-modal-confirm]').click();
                await expect(status(partner)).toHaveText('Accepted', { timeout: 30_000 });
                // What the client sent is now evidence, counted once (4UH).
                await expect(on(partner, '#evidence-request-evidence li')).toHaveCount(1, { timeout: 30_000 });
            });

            await test.step('find and replace moves the date in the draft and leaves the accepted request alone', async () => {
                await go(partner, `/t/${slug}/audits?selected=${auditId}`);
                await partner.locator('#find-replace-evidence-requests-btn').first().click();
                await partner.fill('#find-replace-find', '30 June 2025');
                await partner.fill('#find-replace-replacement', '30 June 2026');
                await partner.click('#find-replace-preview');
                await expect(partner.locator(`#find-replace-pick-${draftId}`)).toBeChecked({ timeout: 30_000 });
                await expect(partner.locator(`#find-replace-skip-${requestId}`)).toBeVisible();
                await expect(partner.locator(`#find-replace-pick-${requestId}`)).toBeDisabled();
                await partner.click('#find-replace-apply');
                await expect(partner.locator('#find-replace-changed')).toContainText('1', { timeout: 30_000 });

                const words = async (id: string) => (await read<{ description: string }>(partner, `${requestsApi}/${id}`)).description;
                expect(await words(draftId)).toContain('30 June 2026');
                expect(await words(requestId)).toBe(description);
            });

            await test.step('the list as a spreadsheet', async () => {
                await go(partner, `/t/${slug}/audits/requests`);
                await expect(on(partner, '#evidence-requests-table')).toBeVisible({ timeout: 30_000 });
                const saved = partner.waitForEvent('download', { timeout: 60_000 });
                await on(partner, '#evidence-requests-export-xlsx').click();
                const file = await saved;
                expect(file.suggestedFilename()).toMatch(/\.xlsx$/);
                // An .xlsx file is a ZIP archive; what is in it is the unit tests' to say.
                expect(readFileSync(await file.path()).subarray(0, 2).toString()).toBe('PK');
            });

            await test.step('both client users see it accepted; the manager has nothing to answer', async () => {
                await go(b, clientUrl);
                await expect(status(b)).toHaveText('Accepted', { timeout: 30_000 });

                await go(m, `/t/${slug}/client`);
                await expect(on(m, '#client-requests-show-accepted')).toBeVisible({ timeout: 30_000 });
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
