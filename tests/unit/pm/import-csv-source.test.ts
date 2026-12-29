/**
 * A CSV import's file on the staging volume (Islestone module A39a): written once
 * and whole or not at all, read back in the encoding found, and deleted. What each
 * cell means is the reader's (`import-csv-file.test.ts`).
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { csvFileExists, csvFilePath, deleteCsvFile, inspectCsvFile, readCsvRecords, saveCsvUpload } from '@/app-layer/usecases/pm/import-csv-source';
import { isTemporaryStagedName } from '@/lib/pm/files/config';

const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-import-source-'));
const saved = process.env.PM_FILE_UPLOAD_STAGING_PATH;
beforeAll(() => {
    process.env.PM_FILE_UPLOAD_STAGING_PATH = staging;
});
afterAll(() => {
    if (saved === undefined) delete process.env.PM_FILE_UPLOAD_STAGING_PATH;
    else process.env.PM_FILE_UPLOAD_STAGING_PATH = saved;
    fs.rmSync(staging, { recursive: true, force: true });
});

/** Every file on the volume, wherever it lies. */
const held = () => fs.readdirSync(staging, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => path.relative(staging, path.join(f.parentPath, f.name)));
async function* pieces(bytes: Uint8Array, size = 7) {
    for (let i = 0; i < bytes.length; i += size) yield bytes.subarray(i, i + size);
}
const utf8 = (text: string) => new TextEncoder().encode(text);
const save = (bytes: Uint8Array, declared = bytes.length, max?: number) => saveCsvUpload(pieces(bytes), declared, max);

describe('an upload', () => {
    it('is written as it came, with its hash, and read back by its shape', async () => {
        const file = await save(utf8('\ufeffКлюч;Статус\nА-1;Готово\nА-2; готово \nА-3;"Нова;работа"\n'));
        expect(file).toMatchObject({ encoding: 'utf-8', encodingCertain: true, bomLength: 3, sha256: expect.stringMatching(/^[0-9a-f]{64}$/) });
        const { shape, sample, columnValues } = await inspectCsvFile(file.fileId, file);
        expect(shape).toMatchObject({ delimiter: ';', headers: ['Ключ', 'Статус'], rowCount: 3 });
        expect(sample[2]).toEqual(['А-3', 'Нова;работа']);
        // A value once, however it is cased or spaced, under its column's place.
        expect(columnValues['1']).toHaveLength(2);
        const rows: string[][] = [];
        await readCsvRecords(file.fileId, shape, async (batch) => void rows.push(...batch.map((r) => r.cells)));
        expect(rows.map((r) => r[0])).toEqual(['Ключ', 'А-1', 'А-2', 'А-3']);
        await deleteCsvFile(file.fileId);
        expect(await csvFileExists(file.fileId)).toBe(false);
        await expect(deleteCsvFile(file.fileId)).resolves.toBeUndefined();
    });

    it.each([
        ['longer than the bound, as declared', () => save(utf8('Title\nx\n'), 8, 7), 'IMPORT_CSV_FILE_TOO_LARGE'],
        ['longer than the bound, whatever it declared', () => save(utf8('Title\nxxxxxxxx\n'), 5, 10), 'IMPORT_CSV_FILE_TOO_LARGE'],
        ['shorter than it declared', () => save(utf8('Title\nx\n'), 9), 'IMPORT_CSV_FILE_INCOMPLETE'],
        ['empty', () => save(new Uint8Array(0)), 'IMPORT_CSV_FILE_EMPTY'],
    ])('%s is refused, and nothing is kept', async (_name, run, reason) => {
        await expect(run()).rejects.toMatchObject({ reason });
        expect(held()).toEqual([]);
    });

    it('that breaks off is refused as it broke, and nothing is kept', async () => {
        async function* broken() {
            yield utf8('Title\n');
            throw new Error('aborted');
        }
        await expect(saveCsvUpload(broken(), 100)).rejects.toThrow('aborted');
        expect(held()).toEqual([]);
    });

    it('has a temporary name until it is whole, which the file sweep knows if the app stops here (#6906)', async () => {
        const under: string[][] = [];
        async function* body() {
            yield utf8('Title\n');
            // The first piece is written by the time the second is asked for a little later.
            while (held().length === 0) await new Promise((r) => setTimeout(r, 5));
            under.push(held());
            yield utf8('x\n');
        }
        const file = await saveCsvUpload(body(), 8);
        expect(under.map((names) => names.map(isTemporaryStagedName))).toEqual([[true]]);
        expect(held()).toEqual([path.join('imports', `${file.fileId}.csv`)]);
        await deleteCsvFile(file.fileId);
    });

    it('that is not text, has no rows or ends inside a quote is refused when it is read', async () => {
        const reasons = [];
        for (const text of ['Title\n\u0000\n', 'Title\n', 'Title\n"open\n']) {
            const file = await save(utf8(text));
            reasons.push(await inspectCsvFile(file.fileId, file).then(() => 'read', (err: { reason?: string }) => err.reason));
            await deleteCsvFile(file.fileId);
        }
        expect(reasons).toEqual(['IMPORT_CSV_FILE_NOT_TEXT', 'IMPORT_CSV_NO_ROWS', 'IMPORT_CSV_UNTERMINATED_QUOTE']);
    });

    it('is found by its id alone: no other name reaches the volume', () => {
        for (const id of ['../../etc/passwd', '', 'A'.repeat(32), 'a/b', `${'a'.repeat(32)}\n`]) expect(() => csvFilePath(id)).toThrow();
    });
});
