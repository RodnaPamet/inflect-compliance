/**
 * A file too large for one request, in a real browser: its parts are cut and
 * sent by the page, the connection drops and comes back, the page is reloaded
 * half way and the person picks the file again, and what is downloaded at the
 * end is the file they had, byte for byte.
 *
 * The harness runs no worker, so the job that records the file is run by
 * `finish-stored-upload.ts`, which calls the worker's own body for it.
 */
import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import en from '../../messages/en.json';
import { reloadUntilVisible, safeGoto } from './e2e-utils';
import { expect, test } from './fixtures';

const run = promisify(execFile);
const MB = 1024 * 1024;
const WORDS = en.uploads;
const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

test('a 40 MB file survives a dropped connection and a reload, and downloads as it was', async ({ authedPage: page, isolatedTenant }) => {
    const { tenantSlug, tenantId } = isolatedTenant;
    const folder = await mkdtemp(path.join(tmpdir(), 'uploads-in-pieces-'));
    const file = path.join(folder, 'site-scan.csv');
    const bytes = Buffer.from(randomBytes(20 * MB).toString('hex'));
    await writeFile(file, bytes);
    const other = path.join(folder, 'other.csv');
    await writeFile(other, 'not it');

    const panel = page.getByTestId('uploads-panel');
    const row = panel.getByTestId('upload-row');
    const arrived: number[] = [];
    let line: 'up' | 'drops once' | 'down' | 'stays up' = 'drops once';
    try {
        await page.route(/\/uploads\/[^/]+\/parts\/\d+$/, async (route) => {
            const part = Number(/(\d+)$/.exec(route.request().url())![1]);
            if (line === 'down' || (line === 'drops once' && part === 2)) {
                if (line === 'drops once') line = 'up';
                return route.abort('connectionreset');
            }
            const answer = await route.fetch();
            if (answer.ok()) arrived.push(part);
            // The rest of the file waits for a page that is not there yet.
            if (line !== 'stays up' && arrived.length === 2) line = 'down';
            await route.fulfill({ response: answer });
        });

        await test.step('the form hands it over and closes', async () => {
            await safeGoto(page, `/t/${tenantSlug}/evidence`);
            const upload = page.locator('#create-evidence-upload');
            // A click before the page is interactive opens nothing.
            await expect(async () => {
                if (!(await upload.isVisible())) await page.locator('#add-evidence-btn').click();
                await expect(upload).toBeVisible({ timeout: 3_000 });
            }).toPass({ timeout: 60_000 });
            await upload.click();
            await page.locator('#file-input').setInputFiles(file);
            await page.locator('#upload-title-input').fill('Site scan');
            await page.locator('#submit-upload-btn').click();
            await expect(panel).toBeVisible({ timeout: 60_000 });
            await expect(page.locator('#upload-form')).toBeHidden();
        });

        await test.step('a dropped connection is tried again by itself', async () => {
            await expect.poll(() => arrived.length, { timeout: 60_000 }).toBe(2);
            await expect(row).toHaveAttribute('data-phase', 'waiting', { timeout: 60_000 });
            await expect(row).toContainText(WORDS.phase.waiting);
            // The keyboard stays on the button, whatever it says next.
            await row.getByRole('button').first().focus();
            await page.keyboard.press('Enter');
            await expect(row).toHaveAttribute('data-phase', 'waiting', { timeout: 60_000 });
            await expect(row.getByRole('button').first()).toBeFocused();
        });

        const before = [...arrived];
        await test.step('after a reload it is offered again, and only the same file goes on', async () => {
            // The browser asks before it leaves a page that is sending.
            page.on('dialog', (dialog) => dialog.accept());
            await page.reload({ waitUntil: 'domcontentloaded' });
            await expect(row).toContainText(WORDS.phase['needs-file'], { timeout: 60_000 });
            line = 'stays up';
            arrived.length = 0;
            await panel.getByTestId('upload-file-again').setInputFiles(other);
            await expect(row).toContainText(WORDS.problem.OTHER_FILE);
            await panel.getByTestId('upload-file-again').setInputFiles(file);
            await expect(row).toHaveAttribute('data-phase', 'finishing', { timeout: 60_000 });
            expect([...before, ...arrived].sort()).toEqual([1, 2, 3, 4, 5]);
        });

        await test.step('it becomes evidence', async () => {
            const list = await page.request.get(`/api/t/${tenantSlug}/uploads`);
            const [upload] = ((await list.json()) as { uploads: Array<{ id: string; status: string }> }).uploads;
            expect(upload.status).toBe('RECEIVED');
            const { stdout } = await run(process.execPath, ['--import', 'tsx', 'tests/e2e/finish-stored-upload.ts', tenantId, upload.id], {
                timeout: 120_000,
                env: {
                    ...process.env, NODE_ENV: 'test', AUTH_TEST_MODE: '1', SKIP_ENV_VALIDATION: '1',
                    DATA_ENCRYPTION_KEY: process.env.DATA_ENCRYPTION_KEY ?? 'e2e-deterministic-test-encryption-key-32+-chars',
                },
            });
            expect(stdout).toContain('UPLOAD_OUTCOME DONE');
            await expect(row).toContainText(WORDS.phase.saved, { timeout: 30_000 });
            await row.getByRole('button', { name: new RegExp(WORDS.action.dismiss) }).focus();
            await page.keyboard.press('Enter');
            await expect(panel).toBeHidden();
            await expect(page.getByRole('main')).toBeFocused();
        });

        await test.step('and is listed and downloads as it was', async () => {
            const listed = page.getByRole('main').getByText('Site scan').first();
            await reloadUntilVisible(page, listed);
            const rows = (await (await page.request.get(`/api/t/${tenantSlug}/evidence`)).json()) as { rows: Array<{ title: string; fileRecordId: string }> };
            const { fileRecordId } = rows.rows.find((r) => r.title === 'Site scan')!;
            const [download] = await Promise.all([
                page.waitForEvent('download'),
                page.evaluate((href) => {
                    const a = document.createElement('a');
                    a.href = href;
                    a.download = '';
                    a.click();
                }, `/api/t/${tenantSlug}/evidence/files/${fileRecordId}/download`),
            ]);
            expect(sha256(await readFile(await download.path()))).toBe(sha256(bytes));
        });
    } finally {
        await rm(folder, { recursive: true, force: true });
    }
});
