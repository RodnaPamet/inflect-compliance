/**
 * Files a client may send by malice or by accident, through the real reader and
 * the real import into a real database (Infleqt Audit 6H). Each ends in a
 * refusal by its name with nothing stored, or in the right data; the file's own
 * words are in no log, no audit row and no error.
 */
import { appendFileSync, readdirSync, truncateSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import type { PrismaClient } from '@prisma/client';

jest.mock('@/app-layer/jobs/queue', () => ({ enqueue: jest.fn(async () => undefined) }));
jest.mock('@/lib/audit-datasets/quiet-hours', () => jest.requireActual('../helpers/dataset-work').hours);
jest.mock('@/app-layer/jobs/worker-stopping', () => jest.requireActual('../helpers/dataset-work').worker);
jest.mock('@/app-layer/services/upload-disk-room', () => jest.requireActual('../helpers/dataset-work').disk);

import { prismaTestClient } from '../helpers/db';
import { SALES, clientDataWorld, csvOf, type ClientDataWorld, type StatedImport } from '../helpers/client-data-world';
import { makeZip } from '../helpers/make-zip';
import { sheetXml, textRow, workbook, workbookEntries, type WorkbookParts } from '../helpers/xlsx-parts';
import { DATASET_CELL_TEXT_MAX } from '@/lib/audit-datasets/limits';
import { runDatasetImport } from '@/app-layer/services/audit-dataset-run';
import { exportDatasetRefusals, listDatasetRefusals, previewImport } from '@/app-layer/usecases/audit-dataset-import';
import { deleteAuditDataset } from '@/app-layer/usecases/audit-datasets';
import { toCsv } from '@/lib/csv/format-csv';
import { logger } from '@/lib/observability/logger';
import { getProviderByName } from '@/lib/storage';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(240_000);

/** In every hostile file, in cells that are taken and in cells that are refused, so that a log or a trail that quotes one is caught. */
const WORD = 'тайна-дума';
const GOOD: (string | number)[] = [WORD, '14.03.2025', 1, 5];
const SHEET = 'xl/worksheets/sheet1.xml';
const bookOf = (data: string, more: WorkbookParts = {}) => Buffer.from(workbook({ sheets: [{ name: 'S', data }], ...more }));
const HEAD = textRow(1, ...SALES);
const LINE = (line: number, code = WORD) => textRow(line, code, '14.03.2025', '1', '5');

/** As wide as a sheet can be, filled to its end. */
const WIDE = [[...SALES, ...Array.from({ length: 16_380 }, (_, i) => `c${i}`)], [...GOOD, ...Array.from({ length: 16_380 }, () => 'x')]].map((cells) => cells.map(String));

let world: ClientDataWorld;
let copies: string[];
const copiesOnDisk = () => readdirSync(tmpdir()).filter((name) => name.startsWith('tabular-'));
let A: string;
let B: string;
let said: unknown[];
let since: Date;

beforeAll(async () => {
    world = await clientDataWorld(prisma, 2);
    [A, B] = world.tenants as [string, string];
});
beforeEach(() => {
    said = [];
    since = new Date();
    copies = copiesOnDisk();
    for (const level of ['debug', 'info', 'warn', 'error'] as const) jest.spyOn(logger, level).mockImplementation((...args: unknown[]) => void said.push(args));
});
afterEach(async () => {
    jest.restoreAllMocks();
    const trail = await prisma.auditLog.findMany({ where: { tenantId: { in: world.tenants }, createdAt: { gte: since } } });
    const bells = await prisma.notification.findMany({ where: { tenantId: { in: world.tenants } } });
    await world.clearDatasets();
    expect(JSON.stringify([said, trail.filter(({ entity }) => entity.startsWith('AuditDataset')), bells])).not.toContain(WORD);
    expect(copiesOnDisk()).toEqual(copies);
});
afterAll(async () => {
    await world?.remove();
    await prisma.$disconnect();
});

/** How an import of it ends, and every line that is in the database afterwards. */
async function runOf(id: string, tenantId = A) {
    let outcome;
    try {
        outcome = await runDatasetImport({ tenantId, datasetId: id });
    } catch (err) {
        said.push((err as Error).message, (err as Error).stack);
        throw err;
    }
    const dataset = await prisma.auditDataset.findUniqueOrThrow({ where: { id } });
    const stored = await prisma.auditDatasetSalesRow.findMany({ where: { datasetId: id }, orderBy: { lineNo: 'asc' } });
    return { id, outcome, dataset, stored };
}
const imported = async (bytes: Buffer | string, stated: StatedImport = {}, tenantId = A) => runOf(await world.start(tenantId, (await world.sent(tenantId, bytes)).itemId, stated), tenantId);

/** What refuses it: the start, which reads what a file is and its first lines, or the job, which reads all of it. */
async function refusedAs(bytes: Buffer | string, stated: StatedImport = {}) {
    const { itemId } = await world.sent(A, bytes);
    let id: string;
    try {
        id = await world.start(A, itemId, stated);
    } catch (err) {
        said.push((err as Error).message);
        expect(await prisma.auditDataset.count({ where: { tenantId: A } })).toBe(0);
        return { by: 'start', code: (err as { details?: { reason?: string } }).details?.reason };
    }
    const { outcome, stored, dataset } = await runOf(id);
    expect([stored.length, dataset.rowsStored, dataset.contentHash]).toEqual([0, 0, null]);
    return { by: 'job', code: 'code' in outcome ? outcome.code : outcome.status };
}

describe('a file made to break the reader', () => {
    it.each<[string, () => Buffer, string, string]>([
        ['a workbook that unpacks past what it says', () => Buffer.from(makeZip(workbookEntries({ sheets: [{ name: 'S', data: '' }] }).map((e) => (e.name === SHEET ? { ...e, text: sheetXml(HEAD + LINE(2) + ' '.repeat(30_000_000)), statedBytes: 400 } : e)))), 'TABULAR_ARCHIVE_BOMB', 'job'],
        ['a workbook with a picture that is a thousand times its size', () => bookOf(HEAD + LINE(2), { parts: [{ name: 'xl/media/image1.png', bytes: Buffer.alloc(40 * 1024 ** 2, 32) }] }), 'TABULAR_ARCHIVE_BOMB', 'job'],
        ['a sheet of 16,384 columns', () => bookOf(WIDE.map((cells, i) => textRow(i + 1, ...cells)).join('')), 'HAS_REFUSED_ROWS', 'job'],
        ['a text file of 16,384 columns', () => Buffer.from(csvOf(...WIDE)), 'HAS_REFUSED_ROWS', 'job'],
        ['a million shared texts', () => bookOf(HEAD + LINE(2), { strings: Array.from({ length: 1_000_000 }, (_, i) => `<si><t>${WORD} номер ${i} с дълго име</t></si>`).join('') }), 'TABULAR_SHARED_STRINGS_TOO_LARGE', 'job'],
        ['a text that says it is a workbook', () => Buffer.from(`PK\u0003\u0004${WORD};1;2`), 'TABULAR_ARCHIVE_DAMAGED', 'job'],
        ['a program renamed .csv', () => Buffer.concat([Buffer.from('\u007fELF'), Buffer.from(WORD), Buffer.alloc(5_000)]), 'TABULAR_NOT_A_TABLE', 'start'],
        ['a table with a program after it', () => Buffer.concat([Buffer.from(csvOf(SALES) + csvOf(GOOD).repeat(200_000)), Buffer.alloc(500)]), 'TABULAR_NOT_A_TABLE', 'job'],
        ['an encrypted workbook that is still a ZIP', () => Buffer.from(makeZip(workbookEntries({ sheets: [{ name: 'S', data: HEAD + LINE(2) }] }).map((e) => (e.name === SHEET ? { ...e, encrypted: true } : e)))), 'TABULAR_PASSWORD_PROTECTED', 'job'],
        ['an entity that names a file of the server', () => bookOf('', { parts: [{ name: SHEET, text: `<!DOCTYPE x [<!ENTITY a SYSTEM "file:///etc/passwd">]>${sheetXml(HEAD + LINE(2, '&a;'))}` }] }), 'TABULAR_XML_NOT_ALLOWED', 'job'],
    ])('refuses %s', async (_what, bytes, code, by) => {
        const file = bytes();
        expect(await refusedAs(file)).toEqual({ by, code });
        // The page opens it in the web app before anybody imports it: by name too, or its first rows.
        const { itemId } = await world.sent(A, file);
        const shown = await previewImport(world.ctxOf(A), { itemId }).then(({ headers }) => headers.length, (err: { details?: { reason?: string } }) => err.details?.reason);
        expect([code, SALES.length, 500]).toContain(shown);
    });

    // The memory it takes is measured where nothing else is: tests/unit/tabular/memory.test.ts.
    it.each<[string, (long: string) => string, { by: string; code: string }, unknown[]]>([
        ['a column that is not mapped', (long) => csvOf(SALES, [...GOOD, long]), { by: 'job', code: 'HAS_REFUSED_ROWS' }, [[2, 'ROW_TOO_LONG']]],
        ['a column that is mapped', (long) => csvOf(SALES, [WORD, '14.03.2025', 1, long]), { by: 'job', code: 'HAS_REFUSED_ROWS' }, [[2, 'CELL_TOO_LONG']]],
        // The auditor is not told to try another encoding: the first 4 MB end inside a letter.
        ['the line of headers', (long) => csvOf([...SALES.slice(0, 3), long], GOOD), { by: 'start', code: 'TABULAR_NOT_A_TABLE' }, []],
    ])('refuses a text of 20 million characters in %s', async (_where, file, how, refused) => {
        expect(await refusedAs(file('я'.repeat(20_000_000)))).toEqual(how);
        if (how.by === 'start') return;
        const { id } = await prisma.auditDataset.findFirstOrThrow({ where: { tenantId: A } });
        const { refusals } = await listDatasetRefusals(world.ctxOf(A), id, { after: 0 });
        expect(refusals.map(({ lineNo, code }) => [lineNo, code])).toEqual(refused);
        for (const { cellText } of refusals) expect(cellText?.length ?? 0).toBeLessThanOrEqual(DATASET_CELL_TEXT_MAX);
    });

    it('reads the sheets of a workbook with macros, and never what it runs', async () => {
        const bin = Buffer.from(`Sub Auto_Open() ${WORD}`);
        const { outcome, stored } = await imported(bookOf(HEAD + LINE(2), { parts: [{ name: 'xl/vbaProject.bin', bytes: bin }] }), { sheet: 'S' });
        expect(outcome).toEqual({ status: 'COMPLETE' });
        expect(stored).toHaveLength(1);
    });
});

describe('a file that is not the one that was accepted', () => {
    const FILE = csvOf(SALES, ...Array.from({ length: 6_000 }, (_, i) => [`${WORD}-${i}`, '14.03.2025', 1, 5]));

    /** Change the stored bytes when the job opens the file to read all of it for the `nth` time. */
    async function changedAtRead(nth: number, change: (path: string) => void) {
        const { itemId, path } = await world.sent(A, FILE);
        const id = await world.start(A, itemId);
        const local = getProviderByName('local');
        const real = local.readStream.bind(local);
        let wholes = 0;
        jest.spyOn(local, 'readStream').mockImplementation((key, range) => {
            if (range === undefined && ++wholes === nth) change(path);
            return real(key, range);
        });
        const run = await runOf(id);
        jest.mocked(local.readStream).mockRestore();
        expect(wholes).toBe(nth);
        return run;
    }

    it.each<[string, (path: string) => void]>([
        ['shrank', (path) => truncateSync(path, 60_000)],
        ['shrank to nothing', (path) => truncateSync(path, 0)],
        ['shrank by one whole line', (path) => truncateSync(path, Buffer.byteLength(FILE) - Buffer.byteLength(`${WORD}-5999;14.03.2025;1;5\r\n`))],
        ['grew', (path) => appendFileSync(path, csvOf([`${WORD}-more`, '14.03.2025', 1, 5]))],
        ['has another amount in it', (path) => writeFileSync(path, FILE.replace(`${WORD}-4000;14.03.2025;1;5`, `${WORD}-4000;14.03.2025;1;6`))],
        ['has its last two lines the other way round', (path) => writeFileSync(path, FILE.replace(/(.*5998;.*\r\n)(.*5999;.*\r\n)$/, '$2$1'))],
    ])('stores nothing of one that %s, between the check and the storing or before both', async (_what, change) => {
        for (const nth of [1, 2]) {
            const { outcome, dataset, stored } = await changedAtRead(nth, change);
            expect([nth, outcome]).toEqual([nth, { status: 'FAILED', code: 'SOURCE_CHANGED' }]);
            expect([nth, dataset.contentHash, dataset.sealedAt]).toEqual([nth, null, null]);
            // The second time, lines were stored before the end of the file showed the change.
            expect([nth, stored, dataset.rowsClearedAt]).toEqual([nth, [], expect.any(Date)]);
        }
    });

    it('is refused when it was changed after the import was asked for', async () => {
        const { itemId, path } = await world.sent(A, FILE);
        const id = await world.start(A, itemId);
        writeFileSync(path, FILE.replaceAll(';5\r', ';7\r'));
        expect((await runOf(id)).outcome).toEqual({ status: 'FAILED', code: 'SOURCE_CHANGED' });
    });
});

describe('what a cell holds', () => {
    it('keeps a formula’s characters as text, and lets none of them run in the file of refused rows', async () => {
        const codes = ['=1+1', '+359', '-A1', '@SUM(A1)', '=HYPERLINK("http://x.test";"y")'];
        const lines = codes.map((code) => [`"${code.replaceAll('"', '""')}"`, '14.03.2025', 1, 5]);
        const { outcome, stored } = await imported(csvOf(SALES, ...lines));
        expect(outcome).toEqual({ status: 'COMPLETE' });
        expect(stored.map(({ itemCode }) => itemCode)).toEqual(codes);

        const bad = await imported(csvOf(SALES, ...codes.map((code) => [WORD, '14.03.2025', `"${code.replaceAll('"', '""')}"`, 5])));
        const { rows } = await exportDatasetRefusals(world.ctxOf(A), bad.id, 'en');
        // `+359` is a number.
        const refused = codes.filter((code) => code !== '+359');
        expect(rows.slice(1).map((row) => row.at(-1))).toEqual(refused);
        for (const code of refused) expect(toCsv(rows)).toContain(`"'${code.replaceAll('"', '""')}"`);
        expect(toCsv(rows).split(/[\n,]/).filter((cell) => /^"[=+\-@]/.test(cell))).toEqual([]);
    });

    it('says what a refused cell holds to the auditor and to nobody else', async () => {
        // The text most likely to be quoted. What it says elsewhere is asked after every test.
        const { id, outcome } = await imported(csvOf(SALES, [`${WORD}\u200d1`, '14.03.2025', 1, 5], ['A', WORD, WORD, WORD], [WORD.repeat(20), '14.03.2025', 1, 5]));
        expect(outcome).toEqual({ status: 'REFUSED', code: 'HAS_REFUSED_ROWS' });
        const { refusals } = await listDatasetRefusals(world.ctxOf(A), id, { after: 0 });
        expect(refusals.map(({ lineNo, columnNo, code }) => [lineNo, columnNo, code])).toEqual([[2, 1, 'TEXT_HAS_CONTROL_CHARACTERS'], [3, 2, 'NOT_A_DATE'], [3, 3, 'NOT_A_NUMBER'], [3, 4, 'NOT_A_NUMBER'], [4, 1, 'TEXT_TOO_LONG']]);
        for (const { cellText } of refusals) expect(cellText).toContain(WORD);
    });

    it('knows one item by its code, whatever marks nobody sees and whatever blanks stand in it', async () => {
        const codes = ['A-1 b', '\u200eA-1 b', 'A-1 b\u200f', 'A\u200b-1 b', '\u202dA-1 b\u202c', 'A-1\u00a0b', '\ufeffA-1 b', 'A-1\u2009b', 'A-1\u3000b', 'A-1  b', 'A-1\u2800b', 'A-1 b\ufe0f', 'A\u034f-1 b', 'A\u3164-1 b', 'A-1 b\u{e0041}'];
        const { outcome, stored } = await imported(csvOf(SALES, ...codes.map((code, i) => [code, `${i % 2 ? '\u200e' : ''}14.03.2025`, `${i % 3 ? '\u200b' : ''}1`, 5])));
        expect(outcome).toEqual({ status: 'COMPLETE' });
        expect([stored.length, new Set(stored.map(({ itemCode }) => itemCode))]).toEqual([codes.length, new Set(['A-1 b'])]);
        const joined = await imported(csvOf(SALES, ['A\u200d1', '14.03.2025', 1, 5]));
        expect((await listDatasetRefusals(world.ctxOf(A), joined.id, { after: 0 })).refusals.map(({ columnNo, code }) => [columnNo, code])).toEqual([[1, 'TEXT_HAS_CONTROL_CHARACTERS']]);
    });

    it('keeps a sheet name and a header with HTML in them as text', async () => {
        const [sheet, header] = ['<img src=x onerror=alert(1)>', '<b>itemName</b>'];
        const escaped = (text: string) => text.replaceAll('<', '&lt;');
        const bytes = Buffer.from(workbook({ sheets: [{ name: escaped(sheet), data: textRow(1, ...SALES, escaped(header)) + textRow(2, 'A', '14.03.2025', '1', '5', escaped('<script>x</script>')) }] }));
        const { itemId } = await world.sent(A, bytes);
        const preview = await previewImport(world.ctxOf(A), { itemId });
        expect(JSON.stringify(preview)).toContain(JSON.stringify(sheet).slice(1, -1));
        const { dataset, outcome } = await runOf(await world.start(A, itemId, { sheet }));
        expect(outcome).toEqual({ status: 'COMPLETE' });
        expect(dataset.sheetName).toBe(sheet);
    });

    it('refuses a file whose second half is in another encoding, with the line, and stores none of the first', async () => {
        const half = csvOf(SALES) + csvOf(['Кабел', '14.03.2025', 1, 5]).repeat(200_000);
        const { outcome, dataset, stored } = await imported(Buffer.concat([Buffer.from(half), Buffer.from([0xca, 0xe0, 0xe1, 0xe5, 0xeb]), Buffer.from(';14.03.2025;1;5\r\n')]));
        expect(outcome).toEqual({ status: 'REFUSED', code: 'TABULAR_ENCODING_MISMATCH' });
        expect(dataset.failureCode).toBe('TABULAR_ENCODING_MISMATCH:200002');
        expect(stored).toEqual([]);
    });

    it('keeps every line of a file with the same line many times', async () => {
        const { outcome, stored, dataset } = await imported(csvOf(SALES, ...Array.from({ length: 5_001 }, () => ['A', '14.03.2025', 1, 5])));
        expect(outcome).toEqual({ status: 'COMPLETE' });
        expect([stored.length, String(dataset.amountTotal)]).toEqual([5_001, '25005']);
    });

    it('refuses a workbook with nothing but its headers, and one with no cell at all', async () => {
        expect(await refusedAs(bookOf(HEAD), { sheet: 'S' })).toEqual({ by: 'job', code: 'NO_ROWS' });
        expect((await refusedAs(bookOf(''), { sheet: 'S' })).code).toMatch(/^(NO_ROWS|TABULAR_[A-Z_]+)$/);
        expect((await refusedAs('\r\n\r\n')).code).toMatch(/^(NO_ROWS|TABULAR_[A-Z_]+)$/);
    });
});

describe('the same data imported again', () => {
    const lines = Array.from({ length: 7_600 }, (_, i) => [`A-${i % 300}`, `${String((i % 28) + 1).padStart(2, '0')}.05.2025`, (i % 7) + 1, `${i},5`]);
    const FILE = csvOf(SALES, ...lines);

    it('has the same hash in another audit, another workspace, and after it was removed', async () => {
        const first = await imported(FILE);
        const auditId = await world.newAudit(A);
        const elsewhere = await runOf(await world.start(A, (await world.sent(A, FILE, { auditId })).itemId));
        const others = await imported(FILE, {}, B);
        expect((await imported(FILE)).outcome).toEqual({ status: 'REFUSED', code: 'SAME_AS_EXISTING' });
        await deleteAuditDataset(world.ctxOf(A), first.id);
        const again = await imported(FILE);
        const hashes = [first, elsewhere, others, again].map(({ outcome, dataset }) => [outcome.status, dataset.contentHash]);
        expect(hashes).toEqual(hashes.map(() => ['COMPLETE', expect.stringMatching(/^[0-9a-f]{64}$/)]));
        expect(new Set(hashes.map(([, hash]) => hash)).size).toBe(1);
        // Lines in another order are other data: the order is part of what was sent.
        const turned = await imported(csvOf(SALES, ...[...lines].reverse()));
        expect(turned.outcome).toEqual({ status: 'COMPLETE' });
        expect(turned.dataset.contentHash).not.toBe(first.dataset.contentHash);
    });
});
