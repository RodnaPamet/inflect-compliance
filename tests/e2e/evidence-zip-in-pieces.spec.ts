/**
 * A ZIP too large for one request, imported from a phone: the page sends it in
 * pieces, its import shows on the evidence page and in the form, each accepted
 * file becomes evidence as it was, and the one left out is named with its reason.
 *
 * The harness runs no worker, so the two jobs are run by their own bodies.
 */
import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { Page } from '@playwright/test';
import JSZip from 'jszip';

import bg from '../../messages/bg.json';
import en from '../../messages/en.json';
import { safeGoto } from './e2e-utils';
import { expect, test } from './fixtures';

const run = promisify(execFile);
const MB = 1024 * 1024;
const WORDS = en.evidence.bulkImport;
const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

async function job(script: string, ...args: string[]): Promise<string> {
    const { stdout } = await run(process.execPath, ['--import', 'tsx', `tests/e2e/${script}`, ...args], {
        timeout: 120_000,
        env: {
            ...process.env, NODE_ENV: 'test', AUTH_TEST_MODE: '1', SKIP_ENV_VALIDATION: '1',
            DATA_ENCRYPTION_KEY: process.env.DATA_ENCRYPTION_KEY ?? 'e2e-deterministic-test-encryption-key-32+-chars',
        },
    });
    return stdout;
}
const noSidewaysScroll = async (page: Page) =>
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);

test('a 41 MB archive is sent in pieces and becomes evidence, on a phone', async ({ authedPage: page, isolatedTenant }) => {
    const { tenantSlug, tenantId } = isolatedTenant;
    await page.setViewportSize({ width: 360, height: 740 });
    const folder = await mkdtemp(path.join(tmpdir(), 'evidence-zip-'));
    const file = path.join(folder, 'client-folder-2026.zip');
    const scan = Buffer.from(randomBytes(20 * MB).toString('hex'));
    const zip = new JSZip();
    zip.file('network/site-scan.csv', scan);
    zip.file('policies/access.txt', 'Access is reviewed every quarter.');
    zip.file('tools/setup.exe', 'MZ');
    await writeFile(file, await zip.generateAsync({ type: 'nodebuffer', compression: 'STORE' }));

    const form = page.locator('#bulk-import-form');
    const panel = page.getByTestId('uploads-panel');
    const notice = page.getByTestId('evidence-import-notice');
    const requests: string[] = [];
    page.on('request', (r) => { if (r.method() !== 'GET') requests.push(`${r.method()} ${new URL(r.url()).pathname}`); });
    try {
        await test.step('the form takes it at any size, hands it over and closes', async () => {
            await safeGoto(page, `/t/${tenantSlug}/evidence`);
            const choice = page.locator('#create-evidence-bulk');
            // A click before the page is interactive opens nothing.
            await expect(async () => {
                if (!(await choice.isVisible())) await page.locator('#add-evidence-btn').click();
                await expect(choice).toBeVisible({ timeout: 3_000 });
            }).toPass({ timeout: 60_000 });
            await choice.click();
            await page.locator('#bulk-import-input').setInputFiles(file);
            await page.locator('#bulk-import-folder-input').fill('Client 2026');
            await noSidewaysScroll(page);
            await page.locator('#bulk-import-submit-btn').click();
            await expect(form).toBeHidden({ timeout: 60_000 });
            await expect(panel.getByTestId('upload-row')).toHaveAttribute('data-phase', 'finishing', { timeout: 120_000 });
            expect(requests.filter((r) => r.endsWith('/evidence/imports'))).toEqual([]);
            expect(requests.filter((r) => /\/uploads\/[^/]+\/parts\/\d+$/.test(r)).length).toBeGreaterThan(1);
        });

        await test.step('once it has arrived, its import is under way', async () => {
            const { uploads } = (await (await page.request.get(`/api/t/${tenantSlug}/uploads`)).json()) as { uploads: Array<{ id: string }> };
            expect(await job('finish-stored-upload.ts', tenantId, uploads[0].id)).toContain('UPLOAD_OUTCOME DONE');
            await expect(panel).toContainText(en.uploads.archiveArrived, { timeout: 30_000 });
            await expect(notice).toBeVisible({ timeout: 30_000 });
            await panel.getByRole('button', { name: new RegExp(en.uploads.action.dismiss) }).click();
            await notice.getByRole('button', { name: WORDS.show }).click();
            await expect(form.getByRole('listitem').first()).toContainText(WORDS.states.waiting);
            await noSidewaysScroll(page);
        });

        await test.step('it ends while the form is open, and says what it left out', async () => {
            const { imports } = (await (await page.request.get(`/api/t/${tenantSlug}/evidence/imports`)).json()) as { imports: Array<{ jobId: string }> };
            expect(await job('run-evidence-import.ts', tenantId, imports[0].jobId)).toContain('IMPORT_OUTCOME DONE 2 1');
            const row = form.getByTestId(`evidence-import-${imports[0].jobId}`);
            await expect(row).toContainText(WORDS.states.completed, { timeout: 30_000 });
            await row.locator('summary').click();
            await expect(row).toContainText('tools/setup.exe');
            await expect(row).toContainText(WORDS.leftOutReasons['extension-not-allowed']);
            await noSidewaysScroll(page);
        });

        await test.step('its files are evidence, the same byte for byte', async () => {
            await page.locator('#bulk-import-cancel-btn').click();
            await expect(notice).toContainText('client-folder-2026.zip');
            await expect(page.getByRole('main').getByText('site-scan').first()).toBeVisible({ timeout: 30_000 });
            const { rows } = (await (await page.request.get(`/api/t/${tenantSlug}/evidence`)).json()) as { rows: Array<{ title: string; folder: string; fileRecordId: string }> };
            expect(rows.map((r) => r.folder)).toEqual(['Client 2026', 'Client 2026']);
            const { fileRecordId } = rows.find((r) => r.title.includes('site-scan'))!;
            const [download] = await Promise.all([
                page.waitForEvent('download'),
                page.evaluate((href) => {
                    const a = document.createElement('a');
                    a.href = href;
                    a.download = '';
                    a.click();
                }, `/api/t/${tenantSlug}/evidence/files/${fileRecordId}/download`),
            ]);
            expect(sha256(await readFile(await download.path()))).toBe(sha256(scan));
        });

        await test.step('and the same list is there on another visit, in Bulgarian', async () => {
            await page.context().addCookies([{ name: 'inflect_locale', value: 'bg', url: page.url() }]);
            await safeGoto(page, `/t/${tenantSlug}/evidence`);
            const choice = page.locator('#create-evidence-bulk');
            await expect(async () => {
                if (!(await choice.isVisible())) await page.locator('#add-evidence-btn').click();
                await expect(choice).toBeVisible({ timeout: 3_000 });
            }).toPass({ timeout: 60_000 });
            await choice.click();
            const row = form.getByRole('listitem').first();
            await expect(row).toContainText(bg.evidence.bulkImport.states.completed);
            await row.locator('summary').click();
            await expect(row).toContainText(bg.evidence.bulkImport.leftOutReasons['extension-not-allowed']);
            await noSidewaysScroll(page);
        });
    } finally {
        await rm(folder, { recursive: true, force: true });
    }
});
