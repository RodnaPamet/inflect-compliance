/**
 * Infleqt Audit 5: files too large for one request, on an evidence request,
 * in a real browser. The firm attaches a large template; the client, on a
 * phone, sends a large file, is kept from submitting while it is on its way,
 * and submits once it is saved. Both are read back as they were.
 *
 * The harness runs no worker, so the job that records a file is run by
 * `finish-stored-upload.ts`, which calls the worker's own body for it.
 */
import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { Browser, BrowserContext, Page, TestInfo } from '@playwright/test';

import en from '../../messages/en.json';
import { FIRM_SLUG, PARTNER, SAME_ORIGIN, addClient, signInClient, signedInContext } from './audit-firm-session';
import { safeGoto } from './e2e-utils';
import { expect, test } from './fixtures';
import { created, tenantApi } from './tenant-members';

const run = promisify(execFile);
const MB = 1024 * 1024;
const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const main = (page: Page, selector: string) => page.getByRole('main').locator(selector);

async function removeWorkspace(browser: Browser, testInfo: TestInfo, tenantId: string): Promise<void> {
    const { ctx, page } = await signedInContext(browser, testInfo, PARTNER);
    try {
        await page.request.delete(`/api/org/${FIRM_SLUG}/tenants/${tenantId}`, { headers: SAME_ORIGIN, failOnStatusCode: false });
    } finally {
        await ctx.close();
    }
}

test('a firm’s template and a client’s answer of any size', async ({ browser }, testInfo) => {
    test.setTimeout(480_000);
    const uid = Date.now().toString(36);
    const slug = `request-files-${uid}`;
    const folder = await mkdtemp(path.join(tmpdir(), 'request-files-'));
    const contexts: BrowserContext[] = [];
    const file = async (name: string, mb: number) => {
        const bytes = Buffer.from(randomBytes((mb / 2) * MB).toString('hex'));
        await writeFile(path.join(folder, name), bytes);
        return { path: path.join(folder, name), name, hash: sha256(bytes) };
    };
    const template = await file(`template-${uid}.csv`, 26);
    const answer = await file(`ledger-${uid}.csv`, 40);
    let tenantId = '';

    /** Run the job for the one upload this person has waiting at a door. */
    async function save(page: Page, door: string): Promise<void> {
        const row = page.getByTestId('uploads-panel').getByTestId('upload-row');
        await expect(row).toHaveAttribute('data-phase', 'finishing', { timeout: 120_000 });
        const { uploads } = (await (await page.request.get(`/api/t/${slug}${door}`)).json()) as { uploads: Array<{ id: string; status: string }> };
        expect(uploads.map((u) => u.status)).toEqual(['RECEIVED']);
        const { stdout } = await run(process.execPath, ['--import', 'tsx', 'tests/e2e/finish-stored-upload.ts', tenantId, uploads[0].id], {
            timeout: 120_000,
            env: {
                ...process.env, NODE_ENV: 'test', AUTH_TEST_MODE: '1', SKIP_ENV_VALIDATION: '1',
                DATA_ENCRYPTION_KEY: process.env.DATA_ENCRYPTION_KEY ?? 'e2e-deterministic-test-encryption-key-32+-chars',
            },
        });
        expect(stdout).toContain('UPLOAD_OUTCOME DONE');
        await expect(row).toContainText(en.uploads.phase.saved, { timeout: 30_000 });
    }

    try {
        const opener = await signedInContext(browser, testInfo, PARTNER);
        const res = await opener.page.request.post(`/api/org/${FIRM_SLUG}/tenants`, {
            data: { name: `Request files ${uid}`, slug }, headers: SAME_ORIGIN, failOnStatusCode: false,
        });
        tenantId = (await created<{ tenant: { id: string } }>(res, 'the client workspace')).tenant.id;
        await opener.ctx.close();

        // A fresh sign-in, so the session's memberships carry the new workspace.
        const { ctx: partnerContext, page: partner } = await signedInContext(browser, testInfo, PARTNER);
        contexts.push(partnerContext);
        const boris = await addClient(partner, browser, slug, 'CONTRIBUTOR', testInfo, 'request-files');
        const api = tenantApi(partner, slug);
        const audit = await created(await api('/audits', { title: `Year-end ${uid}` }), 'the audit');
        const request = await created(
            await api('/audits/evidence-requests', { auditId: audit.id, title: `Ledger ${uid}`, requesteeIds: [boris.ownerUserId], open: true }),
            'the request',
        );

        await test.step('the firm attaches a large template', async () => {
            await safeGoto(partner, `/t/${slug}/audits/requests/${request.id}`, { waitUntil: 'domcontentloaded' });
            await expect(partner.getByText(en.requestTemplates.fileHint)).toBeVisible({ timeout: 60_000 });
            await expect(async () => {
                await partner.setInputFiles('#evidence-request-template-file', template.path);
                await expect(main(partner, '#evidence-request-template-attach-submit')).toBeEnabled({ timeout: 2_000 });
            }).toPass({ timeout: 60_000 });
            await main(partner, '#evidence-request-template-attach-submit').click();
            await save(partner, '/audits/evidence-requests/template-uploads');
            await expect(main(partner, '#evidence-request-templates')).toContainText(template.name, { timeout: 30_000 });
        });

        const client = await signInClient(browser, testInfo, boris, slug);
        contexts.push(client.ctx);
        const phone = client.page;
        await phone.setViewportSize({ width: 360, height: 740 });
        let line: 'up' | 'down' = 'up';
        let parts = 0;
        await phone.route(/\/client\/uploads\/[^/]+\/parts\/\d+$/, async (route) => {
            if (line === 'down') return route.abort('connectionreset');
            await route.continue();
            // The rest waits, so there is a file on its way to submit past.
            if ((parts += 1) === 1) line = 'down';
        });

        await test.step('the client takes it, and sends a large file from a phone', async () => {
            await safeGoto(phone, `/t/${slug}/client/requests/${request.id}`, { waitUntil: 'domcontentloaded' });
            const link = main(phone, '[data-testid="request-template-download"]');
            await expect(link).toContainText(template.name, { timeout: 60_000 });
            const got = await phone.request.get((await link.getAttribute('href'))!);
            expect(sha256(await got.body())).toBe(template.hash);

            await expect(main(phone, '#client-request-upload')).toContainText('Any size.');
            await expect(async () => {
                await phone.setInputFiles('#client-request-file', answer.path);
                await expect(main(phone, '#client-request-upload-submit')).toBeEnabled({ timeout: 2_000 });
            }).toPass({ timeout: 60_000 });
            await main(phone, '#client-request-file-title').fill('General ledger');
            await main(phone, '#client-request-upload-submit').click();
            await expect(phone.getByTestId('uploads-panel').getByTestId('upload-row')).toHaveAttribute('data-phase', 'waiting', { timeout: 60_000 });
            await expect(main(phone, '#client-request-file-title')).toHaveValue('');
            expect(await phone.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
            // The panel lies over the bottom of the screen; the end of the page still scrolls clear of it.
            const clear = await phone.evaluate(() => {
                window.scrollTo(0, document.documentElement.scrollHeight);
                const top = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
                return top('[data-testid="uploads-panel"]').top - top('main').bottom;
            });
            expect(clear).toBeGreaterThanOrEqual(0);
            await testInfo.attach('phone', { body: await phone.screenshot(), contentType: 'image/png' });
        });

        await test.step('cannot submit while it is on its way, and can once it is saved', async () => {
            const submit = async () => {
                await phone.locator('#client-request-submit').first().click();
                await phone.fill('#client-request-note', 'The whole ledger.');
                await phone.click('#client-request-submit-confirm');
            };
            await submit();
            await expect(phone.getByText(/^A file is still on its way to this evidence request/).first()).toBeVisible({ timeout: 30_000 });
            await phone.click('#client-request-submit-back');
            line = 'up';
            await save(phone, '/client/uploads');
            await expect(main(phone, '#client-request-items-list')).toContainText('General ledger', { timeout: 30_000 });
            await submit();
            await expect(phone.getByRole('main').getByText('Submitted', { exact: true }).first()).toBeVisible({ timeout: 30_000 });
        });

        await test.step('the firm reads the file as it was', async () => {
            const { clientItems } = (await (await partner.request.get(`/api/t/${slug}/audits/evidence-requests/${request.id}`)).json()) as { clientItems: Array<{ id: string; fileName: string }> };
            expect(clientItems.map((i) => i.fileName)).toEqual([answer.name]);
            const got = await partner.request.get(`/api/t/${slug}/audits/evidence-requests/${request.id}/client-items/${clientItems[0].id}/download`);
            expect(sha256(await got.body())).toBe(answer.hash);
        });
    } finally {
        for (const ctx of contexts) await ctx.close().catch(() => undefined);
        await rm(folder, { recursive: true, force: true });
        // Tidying up never speaks in place of what failed above.
        if (tenantId) await removeWorkspace(browser, testInfo, tenantId).catch((err: unknown) => console.warn(String(err)));
    }
});
