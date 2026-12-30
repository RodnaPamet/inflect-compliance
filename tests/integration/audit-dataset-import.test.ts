/**
 * Importing a client's file (Infleqt Audit 6b), against a real database: what
 * the auditor sees of it, the start, the job, and what is refused.
 *
 *   - the same data gives the same lines and the same hash whatever file it is in;
 *   - one refused line stores nothing, and the list says every reason with its
 *     line and column;
 *   - everything asked at the start is asked again when the job runs;
 *   - one import runs at a time in the whole deployment, waiting counts as
 *     nothing, and ten runs that die in a row end it;
 *   - no header, cell or file name reaches the audit trail, a log or an error.
 */
import { createHash, randomUUID } from 'crypto';
import { Readable } from 'stream';
import { Role, type PrismaClient } from '@prisma/client';

const queue: { name: string; payload: { tenantId: string; datasetId: string }; jobId?: string }[] = [];
jest.mock('@/app-layer/jobs/queue', () => ({
    enqueue: jest.fn(async (name: string, payload: { tenantId: string; datasetId: string }, options?: { jobId?: string }) => {
        queue.push({ name, payload, jobId: options?.jobId });
    }),
}));
jest.mock('@/lib/audit-datasets/quiet-hours', () => jest.requireActual('../helpers/dataset-work').hours);
jest.mock('@/lib/audit-datasets/limits', () => ({ ...jest.requireActual('@/lib/audit-datasets/limits'), DATASET_STORE_SILENT_MS: 2_000 }));
jest.mock('@/app-layer/jobs/worker-stopping', () => jest.requireActual('../helpers/dataset-work').worker);
jest.mock('@/app-layer/services/upload-disk-room', () => jest.requireActual('../helpers/dataset-work').disk);

import { prismaTestClient } from '../helpers/db';
import { machine, resetMachine } from '../helpers/dataset-work';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { makeRequestContext } from '../helpers/make-context';
import { textRow, workbook as workbookBytes, type WorkbookParts } from '../helpers/xlsx-parts';
import { hashForLookup } from '@/lib/security/encryption';
import { getProviderByName } from '@/lib/storage';
import { logger } from '@/lib/observability/logger';
import { DATASET_KIND_SPECS, type DatasetKind } from '@/lib/audit-datasets/kinds';
import { DATASET_MAX_ROWS } from '@/lib/audit-datasets/limits';
import { presentColumnsOf, type DatasetMapping } from '@/lib/audit-datasets/reading';
import type { DatasetReading } from '@/lib/audit-datasets/reading';
import { AuditDatasetStartSchema, type AuditDatasetStartInput } from '@/app-layer/schemas/audit-dataset.schemas';
import { AuditDatasetRepository } from '@/app-layer/repositories/AuditDatasetRepository';
import { runDatasetImport } from '@/app-layer/services/audit-dataset-run';
import { summariseDataset } from '@/app-layer/services/audit-dataset-summary';
import { sweepDatasets } from '@/app-layer/services/audit-dataset-sweep';
import { cancelAuditDataset, deleteAuditDataset, getAuditDataset, getDatasetAccess, listAuditDatasetLines, removeAuditDatasetLines } from '@/app-layer/usecases/audit-datasets';
import { exportDatasetRefusals, listDatasetRefusals, listImportSources, previewImport, startImport } from '@/app-layer/usecases/audit-dataset-import';
import { executorRegistry } from '@/app-layer/jobs/executor-registry';
import type { RequestContext } from '@/app-layer/types';

const prisma: PrismaClient = prismaTestClient();
/** In half a minute, less what was spent since. */
const SOON = expect.closeTo(30_000, -3) as unknown as number;
jest.setTimeout(120_000);

const RUN = `di${randomUUID().slice(0, 8)}`;
const [A, B, COMPLIANCE] = ['a', 'b', 'c'].map((t) => `${RUN}-${t}`) as [string, string, string];
const TENANTS = [A, B, COMPLIANCE];
const FIRM = `${RUN}-firm`;
const EMAIL = `person@${RUN}.test`;
const CLIENT_EMAIL = `client@${RUN}.test`;
let person = '';
let client = '';
const audits: Record<string, string> = {};

const ctxOf = (tenantId: string, role: Role = Role.ADMIN, overrides: Partial<RequestContext> = {}) =>
    makeRequestContext(role, { tenantId, tenantSlug: tenantId, userId: person, ...overrides });

// ─── The store ───

const stored = new Map<string, Buffer>();
const reads: { key: string; whole: boolean }[] = [];

function openStore() {
    jest.spyOn(getProviderByName('local'), 'readStream').mockImplementation((key, range) => {
        reads.push({ key, whole: range === undefined });
        const bytes = stored.get(key);
        if (!bytes) return new Readable({ read() { this.destroy(Object.assign(new Error('gone'), { code: 'ENOENT' })); } });
        const part = bytes.subarray(range?.start ?? 0, range?.end === undefined ? undefined : range.end + 1);
        return Readable.from((function* () { for (let at = 0; at < part.length; at += 7_000) yield part.subarray(at, at + 7_000); })());
    });
}

let requestNo = 0;
/** A client's file on an accepted request. */
async function sent(tenantId: string, bytes: Buffer | string, name = 'secret-name.csv'): Promise<string> {
    const body = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
    const pathKey = `tenants/${tenantId}/${randomUUID()}`;
    stored.set(pathKey, body);
    const file = await prisma.fileRecord.create({
        data: { tenantId, pathKey, storageProvider: 'local', originalName: name, mimeType: 'text/csv', sizeBytes: body.length, sha256: createHash('sha256').update(body).digest('hex'), status: 'STORED', uploadedByUserId: client },
    });
    const request = await prisma.auditEvidenceRequest.create({ data: { tenantId, auditId: audits[tenantId]!, number: ++requestNo, title: 'Sales', status: 'OPEN', openedAt: new Date(), openedByUserId: person, createdByUserId: person } });
    const item = await prisma.auditEvidenceRequestClientItem.create({ data: { tenantId, requestId: request.id, kind: 'FILE', fileRecordId: file.id, title: name, addedByUserId: client } });
    const evidence = await prisma.evidence.create({ data: { tenantId, title: name, type: 'FILE', fileRecordId: file.id } });
    await prisma.auditEvidenceRequestClientItem.update({ where: { id: item.id }, data: { promotedAt: new Date(), promotedEvidenceId: evidence.id } });
    await prisma.auditEvidenceRequest.update({ where: { id: request.id }, data: { status: 'SUBMITTED', submittedAt: new Date(), submittedByUserId: client } });
    await prisma.auditEvidenceRequest.update({ where: { id: request.id }, data: { status: 'ACCEPTED', decidedAt: new Date(), decidedByUserId: person } });
    return item.id;
}

// ─── What the auditor states ───

interface Stated {
    kind?: DatasetKind;
    period?: [string | null, string];
    currency?: string | null;
    sheet?: string;
    reading?: Partial<AuditDatasetStartInput['reading']>;
}
const SALES_HEADERS = ['itemCode', 'onDate', 'quantity', 'amount'];
const mappingOf = (headers: readonly string[]) => Object.fromEntries(headers.map((header, i) => [header, { column: i + 1, header }]));

function stated(itemId: string, headers: readonly string[], { kind = 'SALES_LINES', period = ['2025-01-01', '2025-12-31'], currency = 'EUR', sheet, reading }: Stated = {}): AuditDatasetStartInput {
    return AuditDatasetStartSchema.parse({
        itemId,
        datasetKind: kind,
        label: 'Secret label',
        sheet,
        periodStart: period[0],
        periodEnd: period[1],
        currency,
        vatBasis: kind === 'SALES_LINES' || kind === 'PRICE_LIST' ? 'EXCLUDED' : null,
        mapping: mappingOf(headers),
        reading: { headerLine: 1, dayFormat: 'dd.mm.yyyy', ...reading },
    });
}

const start = async (tenantId: string, itemId: string, headers: readonly string[] = SALES_HEADERS, more: Stated = {}) => (await startImport(ctxOf(tenantId), stated(itemId, headers, more))).id;
const job = (tenantId: string, datasetId: string) => runDatasetImport({ tenantId, datasetId });
const csv = (...lines: (string | number)[][]) => lines.map((cells) => cells.join(';')).join('\r\n') + '\r\n';
const row = (id: string) => prisma.auditDataset.findUniqueOrThrow({ where: { id } });

/** Start and run: the dataset, and the cells of its lines that are filled. */
async function imported(tenantId: string, file: Buffer | string, headers?: readonly string[], more?: Stated) {
    const id = await start(tenantId, await sent(tenantId, file), headers, more);
    const outcome = await job(tenantId, id);
    const dataset = await getAuditDataset(ctxOf(tenantId), id);
    const lines = dataset.status === 'COMPLETE' ? (await listAuditDatasetLines(ctxOf(tenantId), id, { after: 0 })).lines : [];
    return { id, outcome, dataset, lines, cells: lines.map(({ values }) => Object.fromEntries(dataset.presentColumns.map((column, i) => [column, values[i]]))) };
}

async function reasonOf(p: Promise<unknown>): Promise<unknown> {
    try {
        await p;
    } catch (err) {
        return (err as { details?: { reason?: unknown } }).details?.reason ?? (err as Error).message;
    }
    return 'RESOLVED';
}

async function clearDatasets() {
    await prisma.auditDatasetMapping.deleteMany({ where: { tenantId: { in: TENANTS } } });
    await prisma.auditDataset.deleteMany({ where: { tenantId: { in: TENANTS } } });
}
async function clear() {
    await clearDatasets();
    for (const tenantId of TENANTS) {
        await prisma.audit.deleteMany({ where: { tenantId } });
        await prisma.evidence.deleteMany({ where: { tenantId } });
        await prisma.fileRecord.deleteMany({ where: { tenantId } });
        await prisma.tenantMembership.deleteMany({ where: { tenantId } });
    }
    await prisma.notification.deleteMany({ where: { tenantId: { in: TENANTS } } });
    await deleteAuditRowsForTenants(prisma, TENANTS);
    await prisma.tenant.deleteMany({ where: { id: { in: TENANTS } } });
    await prisma.organization.deleteMany({ where: { id: FIRM } });
    await prisma.user.deleteMany({ where: { emailHash: { in: [EMAIL, CLIENT_EMAIL].map((email) => hashForLookup(email)) } } });
}

beforeAll(async () => {
    await clear();
    person = (await prisma.user.create({ data: { email: EMAIL, emailHash: hashForLookup(EMAIL), name: 'The Importer' } })).id;
    client = (await prisma.user.create({ data: { email: CLIENT_EMAIL, emailHash: hashForLookup(CLIENT_EMAIL), name: 'The Client' } })).id;
    await prisma.organization.create({ data: { id: FIRM, name: FIRM, slug: FIRM, productEdition: 'AUDIT' } });
    for (const id of TENANTS) {
        await prisma.tenant.create({ data: { id, name: id, slug: id, organizationId: id === COMPLIANCE ? null : FIRM } });
        await prisma.tenantMembership.create({ data: { tenantId: id, userId: person, role: Role.ADMIN, status: 'ACTIVE' } });
        audits[id] = (await prisma.audit.create({ data: { tenantId: id, title: 'FY2025', status: 'IN_PROGRESS' } })).id;
    }
});
beforeEach(() => {
    openStore();
    reads.length = 0;
    queue.length = 0;
});
afterEach(async () => {
    jest.restoreAllMocks();
    resetMachine();
    await prisma.notification.deleteMany({ where: { tenantId: { in: TENANTS } } });
    await clearDatasets();
    await prisma.audit.updateMany({ where: { tenantId: { in: TENANTS } }, data: { status: 'IN_PROGRESS' } });
    await prisma.tenantMembership.updateMany({ where: { tenantId: { in: TENANTS } }, data: { status: 'ACTIVE', role: Role.ADMIN } });
    await prisma.organization.update({ where: { id: FIRM }, data: { productEdition: 'AUDIT' } });
    await prisma.tenant.updateMany({ where: { id: { in: TENANTS } }, data: { deletedAt: null } });
});
afterAll(async () => {
    await clear();
    await prisma.$disconnect();
});

const SALE_LINES = [['A-1', '14.03.2025', '2', '10,50'], ['A-2', '15.03.2025', '-1', '-5,25'], ['Бор-3', '16.03.2025', '1', '0']];
const SALE_CELLS = [
    { itemCode: 'A-1', onDate: '2025-03-14', quantity: '2', amount: '10.5' },
    { itemCode: 'A-2', onDate: '2025-03-15', quantity: '-1', amount: '-5.25' },
    { itemCode: 'Бор-3', onDate: '2025-03-16', quantity: '1', amount: '0' },
];
/** Cyrillic as windows-1251 writes it. */
const inWindows1251 = (text: string) => Buffer.from([...text].map((c) => { const at = c.codePointAt(0)!; return at >= 0x410 && at <= 0x44f ? at - 0x350 : at; }));
const workbook = (parts: WorkbookParts) => Buffer.from(workbookBytes(parts));
const DAY_STYLES = '<cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="14" applyNumberFormat="1"/></cellXfs>';
const serial = (day: string) => Math.round(Date.parse(`${day}T00:00:00Z`) / 86_400_000) + 25_569;
const book = (rows: string) => workbook({ sheets: [{ name: 'Продажби', data: rows }], styles: DAY_STYLES });
const saleRow = (line: number, code: string, day: string, quantity: string, amount: string) =>
    `<row r="${line}"><c t="inlineStr"><is><t>${code}</t></is></c><c s="1"><v>${serial(day)}</v></c><c><v>${quantity}</v></c><c><v>${amount}</v></c></row>`;

describe('the same data in any file', () => {
    it('has the same lines, totals and hash', async () => {
        const hashes: (string | null)[] = [];
        const files: [string | Buffer, Stated][] = [
            [csv(SALES_HEADERS, ...SALE_LINES), {}],
            [[SALES_HEADERS, ...SALE_LINES].map((line) => line.map((cell) => `"${cell}"`).join(',')).join('\n'), {}],
            [inWindows1251(csv(SALES_HEADERS, ...SALE_LINES)), {}],
            [Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(`sep=;\r\n${csv(SALES_HEADERS, ...SALE_LINES)}`, 'utf16le')]), { reading: { headerLine: 2 } }],
            [book(textRow(1, ...SALES_HEADERS) + saleRow(2, 'A-1', '2025-03-14', '2', '10.5') + saleRow(3, 'A-2', '2025-03-15', '-1', '-5.25') + saleRow(4, 'Бор-3', '2025-03-16', '1', '0')), { sheet: 'Продажби', reading: { dayFormat: null } }],
        ];
        for (const [file, more] of files) {
            const { outcome, dataset, cells } = await imported(A, file, SALES_HEADERS, more);
            expect(outcome).toEqual({ status: 'COMPLETE' });
            expect(cells).toEqual(SALE_CELLS);
            expect(dataset).toMatchObject({ rowsTotal: 3, totals: { quantity: '2', amount: '5.25' }, firstOn: '2025-03-14', lastOn: '2025-03-16' });
            hashes.push(dataset.contentHash);
            await clearDatasets();
        }
        expect(new Set(hashes).size).toBe(1);
    });

    it.each<[DatasetKind, string[], string[], [string | null, string], Record<string, string>]>([
        ['STOCK_LIST', ['itemCode', 'quantity', 'unitCost', 'lastMovementOn'], ['A', '3', '2,5', '01.12.2025'], [null, '2025-12-31'], { itemCode: 'A', quantity: '3', unitCost: '2.5', lastMovementOn: '2025-12-01' }],
        ['PURCHASE_COSTS', ['itemCode', 'onDate', 'unitCost'], ['A', '01.12.2025', '2,5'], ['2025-01-01', '2025-12-31'], { itemCode: 'A', onDate: '2025-12-01', unitCost: '2.5' }],
        ['PRICE_LIST', ['itemCode', 'unitPrice', 'validFrom'], ['A', '9,99', '01.12.2024'], [null, '2025-12-31'], { itemCode: 'A', unitPrice: '9.99', validFrom: '2024-12-01' }],
    ])('takes a file of %s', async (kind, headers, line, period, cells) => {
        const made = await imported(A, csv(headers, line), headers, { kind, period });
        expect(made.outcome).toEqual({ status: 'COMPLETE' });
        expect(made.cells).toEqual([cells]);
    });

    it('rounds 10/3 and counts it, and reads what Excel stores of 85.4469 as 85.4469', async () => {
        const rows = textRow(1, ...SALES_HEADERS) + saleRow(2, 'A', '2025-03-14', '1', '3.3333333333333335') + saleRow(3, 'B', '2025-03-14', '1', '85.44690000000001');
        const { cells, dataset } = await imported(A, book(rows), SALES_HEADERS, { reading: { dayFormat: null } });
        expect(cells.map(({ amount }) => amount)).toEqual(['3.333333', '85.4469']);
        expect(dataset.roundedCells).toEqual({ amount: 1 });
        expect(dataset.warnings).toContain('VALUES_ROUNDED');
    });

    it('reads movements by their type, a reversal among them', async () => {
        const headers = ['itemCode', 'onDate', 'quantity', 'amount', 'movementType'];
        const flow = { by: 'TYPE' as const, outWritten: 'POSITIVE' as const, types: [{ type: 'Продажба', flow: 'OUT' as const }, { type: 'Трансфер', flow: 'TRANSFER' as const }, { type: 'Начално салдо', flow: 'OPENING' as const }] };
        const file = csv(headers, ['A', '31.12.2024', 100, 500, 'Начално салдо'], ['A', '02.01.2025', 5, 25, 'Продажба'], ['A', '03.01.2025', -1, -5, 'ПРОДАЖБА'], ['A', '04.01.2025', 7, '', 'Трансфер']);
        const { cells, dataset } = await imported(A, file, headers, { kind: 'STOCK_MOVEMENTS', reading: { flow } });
        expect(cells.map(({ flow: way, quantity, amount }) => [way, quantity, amount])).toEqual([['OPENING', '100', '500'], ['OUT', '-5', '-25'], ['OUT', '1', '5'], ['TRANSFER', '7', null]]);
        expect(dataset.warnings).not.toContainEqual(expect.stringContaining('AMOUNT_SIGN_DIFFERS'));
        const signed = csv(headers.slice(0, 4), ['A', '02.01.2025', -5, 25], ['A', '02.01.2025', 5, 25]);
        const odd = await imported(A, signed, headers.slice(0, 4), { kind: 'STOCK_MOVEMENTS', reading: { flow: { by: 'SIGN', amounts: 'SIGNED' } } });
        expect(odd.dataset.warnings).toContain('AMOUNT_SIGN_DIFFERS:1');
    });
});

describe('what is refused', () => {
    it('stores nothing for one bad line among ten thousand', async () => {
        const lines = Array.from({ length: 10_001 }, (_, i) => [`A-${i}`, '14.03.2025', i === 7_000 ? 'x' : '1', '1']);
        const { id, outcome, dataset } = await imported(A, csv(SALES_HEADERS, ...lines));
        expect(outcome).toEqual({ status: 'REFUSED', code: 'HAS_REFUSED_ROWS' });
        expect(dataset).toMatchObject({ refusedRows: 1, rowsChecked: 10_001, rowsStored: 0 });
        expect(await prisma.auditDatasetSalesRow.count({ where: { datasetId: id } })).toBe(0);
        const list = await listDatasetRefusals(ctxOf(A), id, { after: 0 });
        expect(list).toMatchObject({ code: 'HAS_REFUSED_ROWS', refusedRows: 1, listedRows: 1, cut: false, nextAfter: null });
        expect(list.refusals).toEqual([{ lineNo: 7_002, columnNo: 3, header: 'quantity', field: 'quantity', code: 'NOT_A_NUMBER', cellText: 'x' }]);
    });

    it('is a file of one row too many, of either kind, with its own limit and nothing stored', async () => {
        jest.replaceProperty(DATASET_MAX_ROWS as { csv: number }, 'csv', 5_000);
        jest.replaceProperty(DATASET_MAX_ROWS as { xlsx: number }, 'xlsx', 2);
        const rows = (count: number) => csv(SALES_HEADERS, ...Array.from({ length: count }, () => ['A', '14.03.2025', '1', '1']));
        const sheet = (count: number) => book(textRow(1, ...SALES_HEADERS) + Array.from({ length: count }, (_, i) => saleRow(i + 2, 'A', '2025-03-14', '1', '1')).join(''));
        const days: Stated = { reading: { dayFormat: null } };
        for (const [file, limit, more] of [[rows(5_001), 5_000, {}], [sheet(3), 2, days]] as const) {
            const { outcome, id, dataset } = await imported(A, file, SALES_HEADERS, more);
            expect(outcome).toEqual({ status: 'REFUSED', code: 'TABULAR_TOO_MANY_ROWS' });
            expect(dataset).toMatchObject({ failureCode: 'TABULAR_TOO_MANY_ROWS', failureLimit: limit, failureLine: null });
            expect(await prisma.auditDatasetSalesRow.count({ where: { datasetId: id } })).toBe(0);
        }
        expect((await imported(A, rows(5_000))).outcome).toEqual({ status: 'COMPLETE' });
        expect((await imported(A, sheet(2), SALES_HEADERS, days)).outcome).toEqual({ status: 'COMPLETE' });
    });

    it('is listed by kind of mistake and by line, a page at a time', async () => {
        const headers = [...SALES_HEADERS, 'currency'];
        const lines = Array.from({ length: 60 }, (_, i) => ['A', i < 58 ? '14.03.2025' : '14.03.2024', '1', '1', i % 2 ? 'лв' : 'USD']);
        const { id } = await imported(A, csv(headers, ...lines), headers);
        const first = await listDatasetRefusals(ctxOf(A), id, { after: 0 });
        expect(first.groups).toEqual([
            { code: 'CURRENCY_DIFFERS', columnNo: 5, header: 'currency', field: 'currency', count: 60 },
            { code: 'DATE_OUTSIDE_PERIOD', columnNo: 2, header: 'onDate', field: 'onDate', count: 2 },
        ]);
        expect(first.texts).toEqual([{ code: 'CURRENCY_DIFFERS', values: [{ text: 'USD', count: 30 }, { text: 'лв', count: 30 }] }]);
        expect(first.refusals).toHaveLength(50);
        const second = await listDatasetRefusals(ctxOf(A), id, { after: first.nextAfter! });
        expect(second.refusals).toHaveLength(12);
        expect(second.nextAfter).toBeNull();
    });

    it('says where the list was cut, on the page and in the file, and lets no formula into it', async () => {
        const lines = Array.from({ length: 10_050 }, (_, i) => ['A', '14.03.2025', i === 0 ? '=1+1' : 'x', '1']);
        const { id } = await imported(A, csv(SALES_HEADERS, ...lines));
        expect(await listDatasetRefusals(ctxOf(A), id, { after: 0 })).toMatchObject({ refusedRows: 10_050, listedRows: 10_000, cut: true });
        const { rows } = await exportDatasetRefusals(ctxOf(A), id, 'bg');
        expect(rows).toHaveLength(10_002);
        expect(rows[0]).toEqual(['Ред', 'Колона', 'Какво не е наред', 'Стойност във файла']);
        expect(rows[1]).toEqual(['2', 'quantity', 'Това не е число.', '=1+1']);
        expect(rows.at(-1)![2]).toMatch(/10\s000 от 10\s050/);
        const { toCsv } = await import('@/lib/csv/format-csv');
        expect(toCsv(rows)).toContain('"\'=1+1"');
        const exported = await prisma.auditLog.findFirstOrThrow({ where: { tenantId: A, action: 'AUDIT_DATASET_REFUSALS_EXPORTED' } });
        expect(exported.detailsJson).toMatchObject({ rowsListed: 10_000 });
    });

    it('names a damaged character far into the file with its line, and reads the file once per pass', async () => {
        const wholes = () => reads.filter(({ whole }) => whole).length;
        const lines = Array.from({ length: 60_000 }, (_, i) => [`Кабел-${i}`, '14.03.2025', '1', '1', 'Меден кабел с двойна изолация']);
        const good = csv([...SALES_HEADERS, 'itemName'], ...lines);
        const bad = Buffer.concat([Buffer.from(good), Buffer.from([0xd0]), Buffer.from('x;14.03.2025;1;1;x\r\n')]);
        // Past what the start looks at, so the job is the one to find it.
        expect(Buffer.byteLength(good)).toBeGreaterThan(4 * 1024 ** 2);
        const refused = await imported(A, bad, [...SALES_HEADERS, 'itemName']);
        expect(refused.dataset).toMatchObject({ status: 'REFUSED', failureCode: 'TABULAR_ENCODING_MISMATCH', failureLine: 60_002, refusedRows: 0 });
        expect(wholes()).toBe(1);
        reads.length = 0;
        expect((await imported(A, good, [...SALES_HEADERS, 'itemName'])).dataset.rowsTotal).toBe(60_000);
        expect(wholes()).toBe(2);
    });

    it('says each thing that can be wrong with a row, with its line and column', async () => {
        const found = async (id: string) => (await listDatasetRefusals(ctxOf(A), id, { after: 0 })).refusals.map(({ lineNo, columnNo, code }) => [lineNo, columnNo, code]);
        const headers = [...SALES_HEADERS, 'itemName', 'currency'];
        const good = ['A', '14.03.2025', '1', '1', 'x', 'EUR'];
        const but = (at: number, cell: string) => good.map((was, i) => (i === at ? cell : was)).join(';');
        const lines = [
            headers.join(';'), but(0, ''), but(2, 'две'), but(2, '1,234'), but(2, '1234567890123456'), but(2, '1,23E+05'), but(1, 'вчера'), but(1, '31.04.2025'), but(1, '01.01.2026'),
            but(0, 'я'.repeat(101)), but(5, 'лв.'), but(4, 'x'.repeat(32_768)), 'A;14.03.2025;1', but(5, 'EUR;още'), but(4, '"Роза" ООД'), but(4, '"a\u0001b"'),
        ];
        const sales = await imported(A, lines.join('\n'), headers);
        expect(await found(sales.id)).toEqual([
            [2, 1, 'VALUE_MISSING'], [3, 3, 'NOT_A_NUMBER'], [4, 3, 'NUMBER_AMBIGUOUS'], [5, 3, 'NUMBER_TOO_LARGE'], [6, 3, 'NUMBER_WAS_SHORTENED'], [7, 2, 'NOT_A_DATE'], [8, 2, 'NO_SUCH_DATE'],
            [9, 2, 'DATE_OUTSIDE_PERIOD'], [10, 1, 'TEXT_TOO_LONG'], [11, 6, 'CURRENCY_DIFFERS'], [12, 5, 'CELL_TOO_LONG'], [13, 3, 'ROW_TOO_SHORT'], [14, 7, 'ROW_TOO_LONG'], [15, 5, 'TEXT_AFTER_QUOTE'],
            [16, 5, 'TEXT_HAS_CONTROL_CHARACTERS'],
        ]);

        const extra = Array.from({ length: 40 }, (_, i) => `x${i}`);
        const wide = await imported(A, csv([...SALES_HEADERS, ...extra], ['A', '14.03.2025', 1, 1, ...extra.map(() => 'x'.repeat(30_000))]));
        expect((await found(wide.id)).map(([lineNo, , code]) => [lineNo, code])).toEqual([[2, 'ROW_TOO_LARGE']]);

        const pair = ['itemCode', 'onDate', 'quantityIn', 'quantityOut', 'movementType'];
        const both = await imported(A, csv(pair, ['A', '14.03.2025', 1, 2, 'x']), pair, { kind: 'STOCK_MOVEMENTS', currency: null, reading: { flow: { by: 'COLUMNS' } } });
        expect(await found(both.id)).toEqual([[2, 4, 'IN_AND_OUT_BOTH']]);
        const typed = ['itemCode', 'onDate', 'quantity', 'movementType'];
        const type = await imported(A, csv(typed, ['A', '14.03.2025', 1, 'Ревизия']), typed, { kind: 'STOCK_MOVEMENTS', currency: null, reading: { flow: { by: 'TYPE', types: [], outWritten: 'POSITIVE' } } });
        expect(await found(type.id)).toEqual([[2, 4, 'MOVEMENT_TYPE_UNKNOWN']]);

        const cells = (line: number, code: string, quantity: string) => `<row r="${line}">${code}<c s="1"><v>${serial('2025-03-14')}</v></c>${quantity}<c><v>1</v></c></row>`;
        const text = '<c t="inlineStr"><is><t>A</t></is></c>';
        const xlsx = book(textRow(1, ...SALES_HEADERS) + cells(2, `<c s="1"><v>${serial('2025-05-01')}</v></c>`, '<c><v>1</v></c>') + cells(3, text, '<c t="e"><v>#REF!</v></c>') + cells(4, text, '<c><f>A1*2</f></c>'));
        const workbookOne = await imported(A, xlsx, SALES_HEADERS, { reading: { dayFormat: null } });
        expect(await found(workbookOne.id)).toEqual([[2, 1, 'CODE_IS_A_DATE'], [3, 3, 'CELL_ERROR'], [4, 3, 'FORMULA_NOT_CALCULATED']]);
    });

    it.each([
        ['an .xls', Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), Buffer.alloc(1_024)]), 'TABULAR_XLS_NOT_SUPPORTED'],
        ['a protected workbook', encryptedPackage(), 'TABULAR_PASSWORD_PROTECTED'],
        ['a web page', Buffer.from('<html><table><tr><td>1</td></tr></table></html>'), 'TABULAR_MARKUP_NOT_SUPPORTED'],
        ['a PDF', Buffer.from('%PDF-1.7 ...'), 'TABULAR_NOT_A_TABLE'],
        ['an empty file', Buffer.alloc(0), 'TABULAR_FILE_EMPTY'],
    ])('refuses %s by its own name, in the preview and at the start', async (_what, bytes, code) => {
        const itemId = await sent(A, bytes);
        expect(await reasonOf(previewImport(ctxOf(A), { itemId }))).toBe(code);
        expect(await reasonOf(start(A, itemId))).toBe(code);
        expect(await prisma.auditDataset.count({ where: { tenantId: A } })).toBe(0);
    });

    it('refuses a file whose headers are not the ones that were mapped, and one with nothing in it', async () => {
        const changed = await imported(A, csv(['itemCode', 'onDate', 'price', 'amount'], ['A', '14.03.2025', '1', '1']));
        expect(changed.outcome).toEqual({ status: 'REFUSED', code: 'HEADER_CHANGED' });
        const empty = await imported(A, csv(SALES_HEADERS));
        expect(empty.dataset).toMatchObject({ status: 'REFUSED', failureCode: 'NO_ROWS', failureLine: null });
        const open = await imported(A, `${csv(SALES_HEADERS, SALE_LINES[0]!)}"A;14.03.2025;1;1\r\n`);
        expect(open.dataset).toMatchObject({ failureCode: 'TABULAR_UNTERMINATED_QUOTE', failureLine: 3, refusedRows: 0 });
    });
});

/** Enough of a protected workbook to be known as one. */
function encryptedPackage(): Buffer {
    const bytes = Buffer.alloc(1_024);
    Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]).copy(bytes);
    const name = Buffer.from('EncryptedPackage\0', 'utf16le');
    name.copy(bytes, 512);
    bytes.writeUInt16LE(name.length, 512 + 64);
    return bytes;
}

describe('what is worth knowing of an import that worked', () => {
    const warnings = async (file: string, headers: readonly string[], more: Stated) => {
        const { outcome, dataset } = await imported(A, file, headers, more);
        expect(outcome).toEqual({ status: 'COMPLETE' });
        await clearDatasets();
        return dataset.warnings;
    };
    const STOCK = ['itemCode', 'quantity', 'unitCost', 'amount'];
    const list: Stated = { kind: 'STOCK_LIST', period: [null, '2025-12-31'] };

    it('is a last line that is the sum of the rest, whatever it calls itself', async () => {
        expect(await warnings(csv(STOCK, ['A', 1, 10, 10], ['B', 2, 10, 20], ['9999', 3, '', 30]), STOCK, list)).toEqual(['LAST_ROW_IS_THE_SUM:quantity']);
        expect(await warnings(csv(STOCK, ['A', 1, 10, 10], ['B', 2, 10, 20], ['C', 4, 10, 40]), STOCK, list)).toEqual([]);
        // Two lines with one figure are two lines.
        expect(await warnings(csv(STOCK, ['A', 1, 10, 10], ['B', 1, 10, 10]), STOCK, list)).toEqual([]);
        const named = await imported(A, csv(STOCK, ['A', 1, 10, 10], ['Общо', 1, '', 10]), STOCK, list);
        expect(named.outcome).toEqual({ status: 'REFUSED', code: 'HAS_REFUSED_ROWS' });
        const [refusal] = (await listDatasetRefusals(ctxOf(A), named.id, { after: 0 })).refusals;
        expect(refusal).toMatchObject({ lineNo: 3, code: 'LOOKS_LIKE_A_TOTAL', cellText: 'Общо' });
        expect(await warnings(csv(STOCK, ['A', 1, 10, 10], ['Общо', 1, '', 10]), STOCK, { ...list, reading: { totalsAreItems: true } })).toEqual([]);
    });

    it('is an amount far from its quantity and price, as when the decimals were read wrongly', async () => {
        const lines = [['A', '1,250', 10, '12,5'], ['B', 3, 10, 29], ['C', 1, '0,05', '0,01'], ['D', 5, 10, 0]];
        expect(await warnings(csv(STOCK, ...lines), STOCK, { ...list, reading: { decimalStyles: { quantity: 'point' } } })).toEqual(['AMOUNT_FAR_FROM_PRICE:1']);
        expect(await warnings(csv(STOCK, ...lines), STOCK, { ...list, reading: { decimalStyles: { quantity: 'comma' } } })).toEqual([]);
    });

    it('lev on a day from after the change to the euro are said, of a price as of a sale', async () => {
        const [SALES, PRICES] = [['itemCode', 'onDate', 'quantity', 'amount'], ['itemCode', 'validFrom', 'unitPrice']];
        const sales = (day: string, currency: string) => warnings(csv(SALES, ['A', day, 1, 10]), SALES, { period: ['2025-12-01', '2026-02-28'], currency });
        const prices = (day: string, currency: string) => warnings(csv(PRICES, ['A', '01.12.2025', 9], ['A', day, 10]), PRICES, { kind: 'PRICE_LIST', period: [null, '2025-12-31'], currency });
        expect([await sales('31.12.2025', 'BGN'), await sales('01.01.2026', 'BGN'), await sales('01.01.2026', 'EUR')]).toEqual([[], ['LEV_AFTER_CHANGEOVER'], []]);
        expect([await prices('31.12.2025', 'BGN'), await prices('01.01.2026', 'BGN'), await prices('01.01.2026', 'EUR')]).toEqual([[], ['LEV_AFTER_CHANGEOVER'], []]);
    });

    it('is a minus on one side only, of a sale and of its cost', async () => {
        const headers = [...SALES_HEADERS, 'costAmount'];
        const file = csv(headers, ['A', '14.03.2025', -1, -5, 3], ['B', '14.03.2025', 2, 9, 4], ['C', '14.03.2025', -1, 5, 3]);
        expect(await warnings(file, headers, {})).toEqual(['AMOUNT_SIGN_DIFFERS:2']);
        const turned = await imported(A, csv(headers, ['A', '14.03.2025', -1, 5, 3], ['B', '14.03.2025', 2, 9, 4]), headers, { reading: { returnAmounts: 'POSITIVE' } });
        expect(turned.cells[0]).toMatchObject({ quantity: '-1', amount: '-5', costAmount: '-3' });
        expect(turned.dataset.warnings).toEqual([]);
    });

    it('is what went out adding to the stock, and what came in taking from it', async () => {
        const headers = ['itemCode', 'onDate', 'quantity', 'movementType'];
        const file = csv(headers, ['A', '14.03.2025', -5, 'Продажба'], ['A', '14.03.2025', -4, 'Продажба'], ['A', '15.03.2025', 1, 'Продажба'], ['A', '16.03.2025', -2, 'Доставка']);
        const flow = (outWritten: 'POSITIVE' | 'NEGATIVE') => ({ kind: 'STOCK_MOVEMENTS' as const, currency: null, reading: { flow: { by: 'TYPE' as const, outWritten, types: [{ type: 'Продажба', flow: 'OUT' as const }, { type: 'Доставка', flow: 'IN' as const }] } } });
        expect(await warnings(file, headers, flow('POSITIVE'))).toEqual(['OUT_ABOVE_ZERO:2', 'IN_BELOW_ZERO:1']);
        expect(await warnings(file, headers, flow('NEGATIVE'))).toEqual(['IN_BELOW_ZERO:1']);
    });

    it('is a column whose name says another currency or VAT than was chosen', async () => {
        const headers = ['Код', 'Дата', 'К-во', 'Сума с ДДС, лв.'];
        const itemId = await sent(A, csv(headers, ['A', '14.03.2025', 1, 5]));
        const { id } = await startImport(ctxOf(A), { ...stated(itemId, SALES_HEADERS), mapping: Object.fromEntries(SALES_HEADERS.map((field, i) => [field, { column: i + 1, header: headers[i]! }])) });
        expect(await job(A, id)).toEqual({ status: 'COMPLETE' });
        expect((await getAuditDataset(ctxOf(A), id)).warnings).toEqual(['HEADER_SAYS_OTHER_CURRENCY:amount', 'HEADER_SAYS_OTHER_VAT:amount']);
    });
});

describe('a workbook with days as days and days as text', () => {
    const typed = (line: number, day: string) => `<row r="${line}"><c t="inlineStr"><is><t>T</t></is></c><c t="inlineStr"><is><t>${day}</t></is></c><c><v>1</v></c><c><v>${line}</v></c></row>`;
    const slashed = { reading: { dayFormat: 'dd/mm/yyyy' as const } };

    it('is refused while Excel may have swapped day and month, until somebody has compared them', async () => {
        const file = book(textRow(1, ...SALES_HEADERS) + saleRow(2, 'A', '2025-04-03', '1', '7') + typed(3, '13/04/2025') + typed(4, '14/04/2025'));
        const doubtful = await imported(A, file, SALES_HEADERS, slashed);
        expect(doubtful.dataset).toMatchObject({ status: 'REFUSED', failureCode: 'DAYS_MAY_BE_SWAPPED', refusedRows: 0 });
        const compared = await imported(A, file, SALES_HEADERS, { reading: { ...slashed.reading, daysConfirmed: true } });
        expect(compared.dataset).toMatchObject({ status: 'COMPLETE', warnings: ['DAYS_OF_TWO_KINDS:onDate:1:2'] });
    });

    it('is only told of when one of its own days is after the 12th', async () => {
        const file = book(textRow(1, ...SALES_HEADERS) + saleRow(2, 'A', '2025-04-23', '1', '1') + typed(3, '13/04/2025'));
        expect((await imported(A, file, SALES_HEADERS, slashed)).dataset).toMatchObject({ status: 'COMPLETE', warnings: ['DAYS_OF_TWO_KINDS:onDate:1:1'] });
    });
});

describe('two years in two currencies', () => {
    it('are two imports whose lines add up to the file', async () => {
        const lines = Array.from({ length: 40 }, (_, i) => [`A-${i}`, i % 3 ? '14.03.2025' : '14.03.2026', '1', String(i)]);
        const file = csv(SALES_HEADERS, ...lines);
        const leave = { reading: { leaveOutOtherPeriods: true } };
        const lev = await imported(A, file, SALES_HEADERS, { currency: 'BGN', period: ['2025-01-01', '2025-12-31'], ...leave });
        const euro = await imported(A, file, SALES_HEADERS, { currency: 'EUR', period: ['2026-01-01', '2026-12-31'], ...leave });
        expect([lev.dataset.rowsTotal, lev.dataset.leftOutOfPeriod, euro.dataset.rowsTotal, euro.dataset.leftOutOfPeriod]).toEqual([26, 14, 14, 26]);
        expect(lev.dataset.fileRows).toBe(40);
        // The second half of a file is no repeat of its first.
        expect(euro.dataset.warnings).toEqual(['ROWS_LEFT_OUT']);
    });

    it('the same file with a wider period is another import, and the same one twice is not', async () => {
        const file = csv(SALES_HEADERS, ...SALE_LINES);
        await imported(A, file);
        const wider = await imported(A, file, SALES_HEADERS, { period: ['2025-01-01', '2026-01-01'] });
        expect(wider.dataset).toMatchObject({ status: 'COMPLETE', warnings: expect.arrayContaining(['SAME_FILE_ALREADY_IMPORTED']) });
        const again = await imported(A, file);
        expect(again.outcome).toEqual({ status: 'REFUSED', code: 'SAME_AS_EXISTING' });
        // The page links to the one that is already there.
        expect(again.dataset).toMatchObject({ failureCode: 'SAME_AS_EXISTING', failureLine: null });
        await expect(getAuditDataset(ctxOf(A), again.dataset.sameAsId!)).resolves.toMatchObject({ status: 'COMPLETE', contentHash: expect.any(String) });
    });
});

describe('the same file once its rows were removed', () => {
    it('is imported again beside the first, and not while the rows are there', async () => {
        const headers = ['itemCode', 'quantity', 'amount'];
        const stock: Stated = { kind: 'STOCK_LIST', period: [null, '2025-12-31'] };
        const itemId = await sent(A, csv(headers, ['A', '2', '10'], ['B', '1', '4']));
        const once = async () => {
            const id = await start(A, itemId, headers, stock);
            return { id, outcome: await job(A, id) };
        };
        const first = await once();
        expect(first.outcome).toMatchObject({ status: 'COMPLETE' });
        expect((await once()).outcome).toEqual({ status: 'REFUSED', code: 'SAME_AS_EXISTING' });

        expect(await summariseDataset({ tenantId: A, datasetId: first.id })).toEqual({ status: 'READY' });
        await prisma.audit.update({ where: { id: audits[A]! }, data: { status: 'COMPLETED' } });
        await removeAuditDatasetLines(ctxOf(A), first.id);
        await prisma.audit.update({ where: { id: audits[A]! }, data: { status: 'IN_PROGRESS' } });

        const again = await once();
        expect(again.outcome).toMatchObject({ status: 'COMPLETE' });
        expect((await row(again.id)).contentHash).toBe((await row(first.id)).contentHash);
        expect((await listAuditDatasetLines(ctxOf(A), again.id, { after: 0 })).lines).toHaveLength(2);
        // Now the rows are there, and it is refused as before.
        expect((await once()).outcome).toEqual({ status: 'REFUSED', code: 'SAME_AS_EXISTING' });
    });
});

describe('what its page needs', () => {
    it('is where it belongs, and what this person may do with it now', async () => {
        const file = csv(SALES_HEADERS, ...SALE_LINES);
        const { dataset } = await imported(A, file, SALES_HEADERS, { period: ['2024-12-01', '2025-12-31'] });
        const as = async (role: Role) => (await getAuditDataset(ctxOf(A, role), dataset.id)).can;
        expect(dataset).toMatchObject({ audit: { id: audits[A] }, request: { id: dataset.requestId, title: 'Sales' }, sameAsId: null });
        expect([await as(Role.ADMIN), await as(Role.EDITOR), await as(Role.READER)]).toEqual([
            { import: true, readRefusals: true, cancel: false, remove: true, removeLines: false, summariseAgain: false },
            // Complete client data is a manager's to delete.
            { import: true, readRefusals: true, cancel: false, remove: false, removeLines: false, summariseAgain: false },
            { import: false, readRefusals: false, cancel: false, remove: false, removeLines: false, summariseAgain: false },
        ]);
        await prisma.audit.update({ where: { id: audits[A] }, data: { status: 'COMPLETED' } });
        expect(await as(Role.ADMIN)).toEqual({ import: false, readRefusals: true, cancel: false, remove: false, removeLines: false, summariseAgain: false });
        await prisma.audit.update({ where: { id: audits[A] }, data: { status: 'CANCELLED' } });
        expect(await as(Role.ADMIN)).toEqual({ import: false, readRefusals: true, cancel: false, remove: true, removeLines: false, summariseAgain: false });
        await prisma.audit.update({ where: { id: audits[A] }, data: { status: 'IN_PROGRESS' } });
    });

    it('is refused outside the audit edition before anything is offered', async () => {
        await expect(getDatasetAccess(ctxOf(A))).resolves.toEqual({ mayImport: true });
        await expect(getDatasetAccess(ctxOf(A, Role.READER))).resolves.toEqual({ mayImport: false });
        await expect(getDatasetAccess(ctxOf(COMPLIANCE))).rejects.toMatchObject({ details: { reason: 'NOT_IN_EDITION' } });
    });
});

describe('what is asked again when the job runs', () => {
    const file = csv(SALES_HEADERS, ...SALE_LINES);

    it.each<[string, (item: string) => Promise<unknown>]>([
        ['REQUEST_NOT_ACCEPTED', async (id) => {
            const { requestId } = await prisma.auditEvidenceRequestClientItem.findUniqueOrThrow({ where: { id } });
            return prisma.auditEvidenceRequest.update({ where: { id: requestId }, data: { status: 'RETURNED', returnReason: 'x' } });
        }],
        ['AUDIT_CLOSED', () => prisma.audit.update({ where: { id: audits[A] }, data: { status: 'COMPLETED' } })],
        ['IMPORTER_NOT_AUTHORISED', () => prisma.tenantMembership.updateMany({ where: { tenantId: A }, data: { status: 'DEACTIVATED' } })],
        ['IMPORTER_NOT_AUTHORISED', () => prisma.tenantMembership.updateMany({ where: { tenantId: A }, data: { role: Role.READER } })],
        ['IMPORTER_NOT_AUTHORISED', () => prisma.organization.update({ where: { id: FIRM }, data: { productEdition: 'COMPLIANCE' } })],
        // Queued before the workspace was deleted: it takes nobody's turn for minutes.
        ['IMPORTER_NOT_AUTHORISED', () => prisma.tenant.update({ where: { id: A }, data: { deletedAt: new Date() } })],
        ['SOURCE_FILE_GONE', async () => stored.clear()],
        ['SOURCE_CHANGED', async () => stored.forEach((bytes, key) => stored.set(key, Buffer.from(bytes.toString().replace('A-1', 'A-9'))))],
        ['SOURCE_CHANGED', async () => stored.forEach((bytes, key) => stored.set(key, bytes.subarray(0, -20)))],
    ])('ends it: %s', async (code, change) => {
        stored.clear();
        const item = await sent(A, file);
        const id = await start(A, item);
        await change(item);
        expect(await job(A, id)).toEqual({ status: 'FAILED', code });
        const ended = await row(id);
        expect(ended).toMatchObject({ status: 'FAILED', failureCode: code, rowsStored: 0, leaseHolder: null });
        expect(ended.rowsClearedAt).not.toBeNull();
        expect(await prisma.auditLog.count({ where: { tenantId: A, action: 'AUDIT_DATASET_FAILED', entityId: id } })).toBe(1);
    });
});

describe('what is asked once more before it is sealed', () => {
    it.each<[string, (item: string) => Promise<unknown>]>([
        ['REQUEST_NOT_ACCEPTED', async (id) => {
            const { requestId } = await prisma.auditEvidenceRequestClientItem.findUniqueOrThrow({ where: { id } });
            return prisma.auditEvidenceRequest.update({ where: { id: requestId }, data: { status: 'RETURNED', returnReason: 'x' } });
        }],
        ['IMPORTER_NOT_AUTHORISED', () => prisma.tenantMembership.updateMany({ where: { tenantId: A }, data: { role: Role.READER } })],
        ['IMPORTER_NOT_AUTHORISED', () => prisma.tenant.update({ where: { id: A }, data: { deletedAt: new Date() } })],
    ])('ends it, with every line stored: %s', async (code, change) => {
        const item = await sent(A, csv(SALES_HEADERS, ...SALE_LINES));
        const id = await start(A, item);
        const bytes = stored.get([...stored.keys()].at(-1)!)!;
        let passes = 0;
        jest.spyOn(getProviderByName('local'), 'readStream').mockImplementation((_key, range) => {
            if (range !== undefined) return Readable.from([bytes.subarray(range.start, range.end === undefined ? undefined : range.end + 1)]);
            passes += 1;
            const isLast = passes === 2;
            return Readable.from((async function* () { yield bytes; if (isLast) await change(item); })());
        });
        expect(await job(A, id)).toEqual({ status: 'FAILED', code });
        expect(passes).toBe(2);
        expect(await row(id)).toMatchObject({ status: 'FAILED', contentHash: null });
        expect(await prisma.auditDatasetSalesRow.count({ where: { datasetId: id } })).toBe(0);
        // Whoever deleted the workspace is told nothing about it.
        const { deletedAt } = await prisma.tenant.findUniqueOrThrow({ where: { id: A } });
        expect(await prisma.notification.count({ where: { tenantId: A } })).toBe(deletedAt ? 0 : 1);
    });
});

describe('whose turn it is', () => {
    const file = (n: number) => csv(SALES_HEADERS, [`T-${n}`, '14.03.2025', '1', '1']);

    it('is one import’s at a time, over every workspace, and waiting counts as nothing', async () => {
        const [first, second] = [await start(A, await sent(A, file(1))), await start(B, await sent(B, file(2)))];
        await prisma.auditDataset.update({ where: { id: first }, data: { leaseHolder: 'at work', leaseExpiresAt: new Date(Date.now() + 60_000) } });
        for (let i = 0; i < 100; i++) expect(await job(B, second)).toEqual({ status: 'WAITING', waitMs: SOON });
        expect(await row(second)).toMatchObject({ status: 'QUEUED', restarts: 0, leaseHolder: null });
        expect((await row(second)).nextTryAt!.getTime()).toBeGreaterThan(Date.now() + 20_000);
        const executed = await executorRegistry.execute('audit-dataset-import', { tenantId: B, datasetId: second });
        expect(executed).toMatchObject({ success: true, putBackMs: SOON });
        await prisma.auditDataset.update({ where: { id: first }, data: { leaseHolder: null, leaseExpiresAt: null } });
        expect(await job(B, second)).toEqual({ status: 'COMPLETE' });
        expect(await job(B, second)).toEqual({ status: 'NOT_WAITING' });
    });

    it('is never two at once, whichever asks first', async () => {
        const ids = [await start(A, await sent(A, file(3))), await start(B, await sent(B, file(4)))];
        const outcomes = await Promise.all([job(A, ids[0]!), job(B, ids[1]!)]);
        expect(outcomes.map(({ status }) => status).sort()).toEqual(['COMPLETE', 'WAITING']);
    });

    const died = (id: string) => prisma.auditDataset.update({ where: { id }, data: { leaseHolder: randomUUID(), leaseExpiresAt: new Date(Date.now() - 1_000) } });

    it('ends an import after ten runs that died, and a stored batch starts the count again', async () => {
        const id = await start(A, await sent(A, file(5)));
        await died(id);
        await prisma.auditDataset.update({ where: { id }, data: { restarts: 7 } });
        jest.spyOn(getProviderByName('local'), 'readStream').mockImplementation(() => { throw new Error('the store is away'); });
        await expect(job(A, id)).rejects.toThrow(/A dataset import stopped/);
        // The dead run before it, and this one.
        expect(await row(id)).toMatchObject({ restarts: 9, leaseHolder: null });
        openStore();
        await died(id);
        const logged = jest.spyOn(logger, 'error').mockImplementation(() => undefined);
        expect(await job(A, id)).toEqual({ status: 'FAILED', code: 'STOPPED_REPEATEDLY' });
        // The component is all that `VM check` prints of it.
        expect(logged).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ component: 'audit-datasets.stopped', datasetId: id }));

        const other = await start(A, await sent(A, file(6)));
        await died(other);
        await prisma.auditDataset.update({ where: { id: other }, data: { restarts: 8 } });
        expect(await job(A, other)).toEqual({ status: 'COMPLETE' });
        expect((await row(other)).restarts).toBe(0);
    });

    it('goes on after the file store fell silent in the middle of the file, and that run is counted', async () => {
        const id = await start(A, await sent(A, file(9)));
        const whole = stored.get([...stored.keys()].at(-1)!)!;
        // It sends a part and then nothing, without an end or an error.
        jest.spyOn(getProviderByName('local'), 'readStream').mockImplementation(() => {
            const stream = new Readable({ read() {} });
            stream.push(whole.subarray(0, 20));
            return stream;
        });
        await expect(job(A, id)).rejects.toThrow('A dataset import stopped (StoreSilent).');
        expect(await row(id)).toMatchObject({ status: 'CHECKING', restarts: 1, leaseHolder: null });
        openStore();
        expect(await job(A, id)).toEqual({ status: 'COMPLETE' });
    });

    it('ends one that a fault stops every time, and says nothing of the fault', async () => {
        const id = await start(A, await sent(A, file(7)));
        await prisma.auditDataset.update({ where: { id }, data: { restarts: 9 } });
        const logged = jest.spyOn(logger, 'error').mockImplementation(() => undefined);
        jest.spyOn(getProviderByName('local'), 'readStream').mockImplementation(() => { throw new Error('secret cell'); });
        expect(await job(A, id)).toEqual({ status: 'FAILED', code: 'UNEXPECTED' });
        expect(JSON.stringify(logged.mock.calls)).not.toContain('secret');
    });

    it('says a code and nothing else of a fault, wherever it is', async () => {
        const id = await start(A, await sent(A, file(8)));
        jest.spyOn(AuditDatasetRepository, 'getForImport').mockRejectedValue(Object.assign(new Error('Failing row contains (secret cell)'), { code: '23514' }));
        await expect(job(A, id)).rejects.toThrow(/^A dataset import stopped \(23514\)\.$/);
        expect(await row(id)).toMatchObject({ status: 'QUEUED', restarts: 1, leaseHolder: null });
    });

    it('gives the same list after a check that was killed', async () => {
        const lines = Array.from({ length: 6_000 }, (_, i) => ['A', '14.03.2025', i % 100 ? '1' : 'x', '1']);
        const id = await start(A, await sent(A, csv(SALES_HEADERS, ...lines)));
        const whole = stored.get([...stored.keys()].at(-1)!)!;
        jest.spyOn(getProviderByName('local'), 'readStream').mockImplementation(() => Readable.from((function* () { yield whole.subarray(0, 60_000); throw new Error('killed'); })()));
        await expect(job(A, id)).rejects.toThrow();
        expect(await prisma.auditDatasetRefusal.count({ where: { datasetId: id } })).toBe(0);
        openStore();
        expect(await job(A, id)).toEqual({ status: 'REFUSED', code: 'HAS_REFUSED_ROWS' });
        const list = await prisma.auditDatasetRefusal.findMany({ where: { datasetId: id }, orderBy: { ordinal: 'asc' } });
        expect(list.map(({ lineNo }) => lineNo)).toEqual(Array.from({ length: 60 }, (_, i) => i * 100 + 2));
    });

    it('is asked for again when the job was lost, and not while one waits or works', async () => {
        const make = async (n: number, data: object) => {
            const id = await start(n < 13 ? A : B, await sent(n < 13 ? A : B, file(n)));
            await prisma.$executeRawUnsafe(`UPDATE "AuditDataset" SET "updatedAt" = now() AT TIME ZONE 'UTC' - interval '1 hour' WHERE id = '${id}'`);
            if (Object.keys(data).length) await prisma.auditDataset.update({ where: { id }, data: { ...data, updatedAt: new Date(Date.now() - 3_600_000) } });
            return id;
        };
        const minutes = (n: number) => new Date(Date.now() + n * 60_000);
        const lost = await make(10, {});
        const dead = await make(11, { leaseHolder: 'x', leaseExpiresAt: minutes(-10) });
        await make(12, { nextTryAt: minutes(60) });
        await make(13, { leaseHolder: 'x', leaseExpiresAt: minutes(1) });
        const late = await make(14, { nextTryAt: minutes(-6) });
        const first = queue.find(({ payload }) => payload.datasetId === lost)!.jobId;
        queue.length = 0;
        await sweepDatasets();
        // One job a dataset: while the first is still there, asking again adds none.
        expect(first).toMatch(/^audit-dataset-import-/);
        expect(queue.find(({ payload }) => payload.datasetId === lost)?.jobId).toBe(first);
        const ours = queue.filter(({ payload }) => TENANTS.includes(payload.tenantId)).map(({ payload }) => payload.datasetId);
        expect(ours.sort()).toEqual([lost, dead, late].sort());
        expect((await row(dead)).restarts).toBe(0);
    });

    it('leaves nothing behind that the sweep does not clear', async () => {
        const { id } = await imported(A, csv(SALES_HEADERS, ['A', '14.03.2025', 'x', '1']));
        await deleteAuditDataset(ctxOf(A), id);
        expect(await prisma.auditDatasetRefusal.count({ where: { datasetId: id } })).toBe(0);
        const done = await imported(A, csv(SALES_HEADERS, ...SALE_LINES));
        await prisma.auditDataset.update({ where: { id: done.id }, data: { status: 'DELETED', deletedAt: new Date(), deletedByUserId: person } });
        expect(await sweepDatasets({ tenantId: B })).toEqual({ askedAgain: 0, cleared: 0, notCleared: 0 });
        expect((await sweepDatasets({ tenantId: A })).cleared).toBe(1);
        expect(await prisma.auditDatasetSalesRow.count({ where: { datasetId: done.id } })).toBe(0);
        expect((await sweepDatasets({ tenantId: A })).cleared).toBe(0);
    });
});

describe('when it is not worked on', () => {
    const morning = () => new Date(Math.ceil(Date.now() / 86_400_000) * 86_400_000 + 5.5 * 3_600_000);

    it('waits for the end of the quiet hours, is not asked for meanwhile, and completes after them with nothing counted', async () => {
        const id = await start(A, await sent(A, csv(SALES_HEADERS, ...SALE_LINES)));
        machine.quietUntil = morning();
        const outcome = await job(A, id);
        expect(outcome).toEqual({ status: 'WAITING', waitMs: expect.any(Number) });
        const waits = machine.quietUntil.getTime() - Date.now();
        expect((outcome as { waitMs: number }).waitMs).toBeGreaterThan(waits - 5_000);
        expect(await getAuditDataset(ctxOf(A), id)).toMatchObject({ status: 'QUEUED', waiting: { until: machine.quietUntil.toISOString(), quietHours: true } });
        queue.length = 0;
        await sweepDatasets({ tenantId: A, now: new Date(Date.now() + 3_600_000 / 2) });
        expect(queue).toEqual([]);
        resetMachine();
        expect(await job(A, id)).toEqual({ status: 'COMPLETE' });
        expect(await row(id)).toMatchObject({ restarts: 0, nextTryAt: null });
        expect((await getAuditDataset(ctxOf(A), id)).waiting).toBeNull();
    });

    it('goes back to the queue between two batches when the worker is replaced, and keeps what it stored', async () => {
        const lines = Array.from({ length: 7_600 }, (_, i) => [`A-${i % 9}`, '14.03.2025', '1', '2']);
        const id = await start(A, await sent(A, csv(SALES_HEADERS, ...lines)));
        const { storeBatch } = AuditDatasetRepository;
        jest.spyOn(AuditDatasetRepository, 'storeBatch').mockImplementation((...args) => {
            machine.stopping = true;
            return storeBatch.apply(AuditDatasetRepository, args);
        });
        const executed = await executorRegistry.execute('audit-dataset-import', { tenantId: A, datasetId: id });
        expect(executed).toMatchObject({ success: true, putBackMs: SOON });
        expect(await row(id)).toMatchObject({ status: 'LOADING', rowsStored: 2_500, restarts: 0, leaseHolder: null });
        // The new worker's process is not the one that was told to stop.
        jest.restoreAllMocks();
        openStore();
        resetMachine();
        expect(await job(A, id)).toEqual({ status: 'COMPLETE' });
        expect(await row(id)).toMatchObject({ rowsStored: 7_600, restarts: 0 });
        expect(await prisma.auditDatasetSalesRow.count({ where: { datasetId: id } })).toBe(7_600);
    });

    it('stops just as soon among lines that are left out, and they count as read', async () => {
        const lines = [...Array.from({ length: 6_000 }, () => ['A-1', '14.03.2024', '1', '2']), ['A-1', '14.03.2025', '1', '2']];
        const id = await start(A, await sent(A, csv(SALES_HEADERS, ...lines)), SALES_HEADERS, { reading: { leaveOutOtherPeriods: true } });
        const whole = stored.get([...stored.keys()].at(-1)!)!;
        jest.spyOn(getProviderByName('local'), 'readStream').mockImplementation(() => {
            machine.stopping = true;
            return Readable.from([whole]);
        });
        expect(await job(A, id)).toEqual({ status: 'WAITING', waitMs: SOON });
        expect(await row(id)).toMatchObject({ status: 'CHECKING', restarts: 0, leaseHolder: null });
        resetMachine();
        jest.restoreAllMocks();
        openStore();
        const said: number[] = [];
        // A clock that runs fast enough for a sign of life every few hundred lines.
        const now = Date.now.bind(Date);
        let ahead = 0;
        jest.spyOn(Date, 'now').mockImplementation(() => now() + (ahead += 10));
        const { renewLease } = AuditDatasetRepository;
        jest.spyOn(AuditDatasetRepository, 'renewLease').mockImplementation((...args) => { said.push(args[4]); return renewLease.apply(AuditDatasetRepository, args); });
        expect(await job(A, id)).toEqual({ status: 'COMPLETE' });
        expect(Math.max(...said)).toBeGreaterThan(2_500);
        expect(await row(id)).toMatchObject({ rowsChecked: 1, rowsTotal: 1, leftOutOfPeriod: 6_000, fileRows: 6_001 });
    });
});

describe('stopping one', () => {
    const many = csv(SALES_HEADERS, ...Array.from({ length: 7_600 }, (_, i) => [`A-${i % 9}`, '14.03.2025', '1', '2']));

    it('is fieldwork’s, whoever started it, and refused by name and on record to anybody else', async () => {
        const id = await start(A, await sent(A, csv(SALES_HEADERS, ...SALE_LINES)));
        const can = async (role: Role) => (await getAuditDataset(ctxOf(A, role), id)).can.cancel;
        expect([await can(Role.ADMIN), await can(Role.EDITOR), await can(Role.READER)]).toEqual([true, true, false]);
        expect(await reasonOf(cancelAuditDataset(ctxOf(A, Role.READER), id))).toBe('NOT_FIELDWORK');
        expect(await prisma.auditLog.count({ where: { tenantId: A, action: 'AUTHZ_DENIED', entityId: id } })).toBe(1);
        expect(await reasonOf(cancelAuditDataset(ctxOf(A, Role.ADMIN, { apiKeyId: 'k' }), id))).not.toBe('RESOLVED');
        expect((await row(id)).status).toBe('QUEUED');
        expect(await reasonOf(cancelAuditDataset(ctxOf(B), id))).toMatch(/not found/i);
        expect(await cancelAuditDataset(ctxOf(A, Role.EDITOR), id)).toEqual({ cancelled: true, linesCleared: true });
        expect(await getAuditDataset(ctxOf(A), id)).toMatchObject({ status: 'CANCELLED', cancelledBy: { id: person }, waiting: null, can: { cancel: false, remove: true } });
        expect(await job(A, id)).toEqual({ status: 'NOT_WAITING' });
        expect(await reasonOf(cancelAuditDataset(ctxOf(A), id))).toBe('DATASET_NOT_RUNNING');
        // Whoever pressed the button knows: nobody is told by a bell.
        expect(await prisma.notification.count({ where: { tenantId: A } })).toBe(0);
    });

    it('stops the check and stores nothing', async () => {
        const id = await start(A, await sent(A, many));
        const { startLoading } = AuditDatasetRepository;
        const began = jest.spyOn(AuditDatasetRepository, 'startLoading').mockImplementation(async (...args) => {
            await cancelAuditDataset(ctxOf(A), id);
            return startLoading.apply(AuditDatasetRepository, args);
        });
        expect(await job(A, id)).toEqual({ status: 'STOPPED' });
        expect(began).toHaveBeenCalledTimes(1);
        expect(await row(id)).toMatchObject({ status: 'CANCELLED', rowsStored: 0, leaseHolder: null });
    });

    it('stops the load before its next batch, and what was stored is cleared', async () => {
        const id = await start(A, await sent(A, many));
        const { storeBatch } = AuditDatasetRepository;
        const batches = jest.spyOn(AuditDatasetRepository, 'storeBatch').mockImplementation(async (...args) => {
            const stored = await storeBatch.apply(AuditDatasetRepository, args);
            // As from another connection, once this batch is committed.
            if (batches.mock.calls.length === 1) setTimeout(() => void cancelAuditDataset(ctxOf(A), id), 20);
            return stored;
        });
        expect(await job(A, id)).toEqual({ status: 'STOPPED' });
        expect(await row(id)).toMatchObject({ status: 'CANCELLED', cancelledByUserId: person, rowsStored: 2_500, leaseHolder: null });
        await sweepDatasets({ tenantId: A });
        expect((await row(id)).rowsClearedAt).not.toBeNull();
        expect(await prisma.auditDatasetSalesRow.count({ where: { datasetId: id } })).toBe(0);
        const [event] = await prisma.auditLog.findMany({ where: { tenantId: A, action: 'AUDIT_DATASET_CANCELLED', entityId: id } });
        expect(event).toMatchObject({ userId: person, detailsJson: { statusBefore: 'LOADING', rowsStored: 2_500 } });
        expect(JSON.stringify(event)).not.toMatch(/Secret|secret/);
    });
});

describe('what it says when it has ended', () => {
    const bells = () => prisma.notification.findMany({ where: { tenantId: A }, orderBy: { createdAt: 'asc' } });

    it('is one bell to whoever started it, for each way it ends, and names nothing of the client’s', async () => {
        const done = await imported(A, csv(SALES_HEADERS, ...SALE_LINES));
        const refused = await imported(A, csv(SALES_HEADERS, ['A', '14.03.2025', 'x', '1']));
        machine.freeBytes = 0;
        jest.spyOn(logger, 'error').mockImplementation(() => undefined);
        const failed = await imported(A, csv(SALES_HEADERS, ...SALE_LINES, ['A-9', '14.03.2025', '1', '1']));
        expect(failed.outcome).toEqual({ status: 'FAILED', code: 'NO_DISK_ROOM' });
        // Asked again, it says nothing again.
        for (const { id } of [done, refused, failed]) await job(A, id);
        const told = await bells();
        expect(told.map(({ userId, title, linkUrl }) => [userId, title, linkUrl])).toEqual([
            [person, 'Client data imported', `/t/${A}/audits/datasets/${done.id}`],
            [person, 'Client data refused', `/t/${A}/audits/datasets/${refused.id}`],
            [person, 'Client data import not finished', `/t/${A}/audits/datasets/${failed.id}`],
        ]);
        expect(JSON.stringify(told)).not.toMatch(/secret|A-1|sales/i);
    });

    it('is told to whoever started it when a colleague stops it, and to nobody when they stop it themselves', async () => {
        const [own, other] = [await start(A, await sent(A, csv(SALES_HEADERS, ...SALE_LINES))), await start(A, await sent(A, csv(SALES_HEADERS, ...SALE_LINES)))];
        await cancelAuditDataset(ctxOf(A), own);
        expect(await bells()).toEqual([]);
        await cancelAuditDataset(ctxOf(A, Role.EDITOR, { userId: client }), other);
        expect((await bells()).map(({ userId, title, linkUrl }) => [userId, title, linkUrl])).toEqual([[person, 'Client data import stopped', `/t/${A}/audits/datasets/${other}`]]);
    });

    it('is told to nobody whose own role no longer opens audits', async () => {
        const id = await start(A, await sent(A, csv(SALES_HEADERS, ...SALE_LINES)));
        const blind = await prisma.tenantCustomRole.create({ data: { tenantId: A, name: 'No audits', baseRole: Role.EDITOR, permissionsJson: { audits: { view: false, manage: false, freeze: false, share: false } } } });
        await prisma.tenantMembership.updateMany({ where: { tenantId: A }, data: { role: Role.EDITOR, customRoleId: blind.id } });
        expect(await job(A, id)).toEqual({ status: 'FAILED', code: 'IMPORTER_NOT_AUTHORISED' });
        expect(await bells()).toEqual([]);
        await prisma.tenantMembership.updateMany({ where: { tenantId: A }, data: { customRoleId: null } });
        await prisma.tenantCustomRole.delete({ where: { id: blind.id } });
    });

    it.each([['has left', { status: 'DEACTIVATED' as const }], ['came back as an External auditor, who may not open it', { role: Role.EXTERNAL_AUDITOR }]])('is told to nobody who %s', async (_who, data) => {
        const id = await start(A, await sent(A, csv(SALES_HEADERS, ...SALE_LINES)));
        await prisma.tenantMembership.updateMany({ where: { tenantId: A }, data });
        expect((await job(A, id)).status).toBe('FAILED');
        expect(await bells()).toEqual([]);
    });
});

describe('what the auditor sees first', () => {
    const headers = ['Код', 'Дата', 'К-во', 'Стойност без ДДС, €', 'Вид движение'];
    const file = `Справка за продажби\r\n\r\n${csv(headers, ['A', '14.03.2025', '1', '1 234,50', 'Продажба'], ['B', '15.03.2025', '2', '5,00', 'Ревизия'])}`;

    it('is the header under the title, the columns, and what each probably is', async () => {
        const itemId = await sent(A, file);
        const seen = await previewImport(ctxOf(A), { itemId });
        expect(seen).toMatchObject({ headerLine: 3, headers, csv: { encoding: 'utf-8', delimiter: ';' }, sheet: null, earlier: null });
        expect(seen.top.map(({ line }) => line)).toEqual([1, 3, 4, 5]);
        expect(seen.rows).toHaveLength(2);
        const sales = seen.suggestions.find(({ datasetKind }) => datasetKind === 'SALES_LINES')!;
        expect(sales).toMatchObject({ from: 'HEADER_NAMES', currency: 'EUR', vatBasis: 'EXCLUDED', reading: { decimalStyles: { amount: 'comma' }, dayFormat: 'dd.mm.yyyy' } });
        expect(presentColumnsOf('SALES_LINES', sales.mapping)).toEqual(['itemCode', 'onDate', 'quantity', 'amount']);
        const moves = seen.suggestions.find(({ datasetKind }) => datasetKind === 'STOCK_MOVEMENTS')!;
        expect(moves.reading.movementTypes).toEqual([{ type: 'Продажба', flow: 'OUT' }, { type: 'Ревизия', flow: null }]);
        // Nothing of it is kept, and only the start of the file was read.
        expect(await prisma.auditDataset.count({ where: { tenantId: A } })).toBe(0);
        expect(reads.every(({ whole }) => !whole)).toBe(true);
    });

    it('is a workbook’s sheets, one workbook at a time', async () => {
        const itemId = await sent(A, workbook({ sheets: [{ name: 'Скрит', data: textRow(1, 'x', 'y') + textRow(2, '1', '2'), state: 'hidden' }, { name: 'Данни', data: textRow(1, 'Код', 'Цена') + textRow(2, 'A', '5') }] }));
        const seen = await previewImport(ctxOf(A), { itemId });
        expect(seen).toMatchObject({ csv: null, sheet: 'Данни', headers: ['Код', 'Цена'], sheets: [{ name: 'Скрит', hidden: true }, { name: 'Данни', hidden: false }] });
        expect(await previewImport(ctxOf(A), { itemId, sheet: 'Скрит' })).toMatchObject({ headers: ['x', 'y'] });
        const both = await Promise.all([reasonOf(previewImport(ctxOf(A), { itemId })), reasonOf(previewImport(ctxOf(A), { itemId }))]);
        expect(both.sort()).toEqual(['PREVIEW_BUSY', 'RESOLVED']);
        expect(await reasonOf(previewImport(ctxOf(A), { itemId }))).toBe('RESOLVED');
    });

    it('is the first sheet that is a table, past a cover that is empty or only a title', async () => {
        const data = (month: string) => ({ name: month, data: textRow(1, 'Код', 'Цена') + textRow(2, 'A', '5') });
        const titled = { name: 'Корица', data: textRow(1, 'Инвентаризация 2025') + textRow(3, 'Изготвил: счетоводител') };
        const itemId = await sent(A, workbook({ sheets: [{ name: 'Празен', data: '' }, titled, data('Януари'), data('Февруари'), { name: 'Друго', data: textRow(1, 'x', 'y') + textRow(2, '1', '2') }] }));
        const seen = await previewImport(ctxOf(A), { itemId });
        expect(seen).toMatchObject({ sheet: 'Януари', headers: ['Код', 'Цена'] });
        // A sheet per month: the others with these columns are named.
        expect(seen.sheets.filter(({ sameHeaders }) => sameHeaders).map(({ name }) => name)).toEqual(['Февруари']);
        expect(await reasonOf(previewImport(ctxOf(A), { itemId, sheet: 'Празен' }))).toBe('TABULAR_SHEET_EMPTY');
        const empty = await sent(A, workbook({ sheets: [{ name: 'Празен', data: '' }] }));
        expect(await reasonOf(previewImport(ctxOf(A), { itemId: empty }))).toBe('TABULAR_SHEET_EMPTY');
    });

    it('says which request an unreadable file is on, because only its client can send another', async () => {
        const itemId = await sent(A, Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), Buffer.alloc(1_024)]));
        const { request } = await prisma.auditEvidenceRequestClientItem.findUniqueOrThrow({ where: { id: itemId }, include: { request: true } });
        await expect(previewImport(ctxOf(A), { itemId })).rejects.toMatchObject({ details: { reason: 'TABULAR_XLS_NOT_SUPPORTED', request: { id: request.id, number: request.number } } });
    });

    it('takes the first 4 MB of a large file, wherever they end', async () => {
        const long = csv(['Код', 'Наименование'], ...Array.from({ length: 60_000 }, (_, i) => [`Код-${i}`, `"Име на артикул с повече думи,\nна два реда ${i}"`]));
        expect(Buffer.byteLength(long)).toBeGreaterThan(5 * 1024 ** 2);
        const itemId = await sent(A, long);
        expect(await previewImport(ctxOf(A), { itemId })).toMatchObject({ headers: ['Код', 'Наименование'], csv: { encoding: 'utf-8' } });
        const wide = await sent(A, Buffer.from(long, 'utf16le'));
        expect(await previewImport(ctxOf(A), { itemId: wide, encoding: 'utf-16le' })).toMatchObject({ headers: ['Код', 'Наименование'] });
    });

    it('is what worked for the same headers, once it has', async () => {
        const odd = ['Шифър', 'Ден', 'Бройки', 'Оборот'];
        const mapping: DatasetMapping = { itemCode: { column: 1, header: 'Шифър' }, onDate: { column: 2, header: 'Ден' }, quantity: { column: 3, header: 'Бройки' }, amount: { column: 4, header: 'Оборот' } };
        const go = async (bad: boolean, code: string) => {
            const itemId = await sent(A, csv(odd, [code, '14.03.2025', bad ? 'x' : '1', '1']));
            const { id } = await startImport(ctxOf(A), { ...stated(itemId, SALES_HEADERS), mapping });
            return job(A, id);
        };
        const suggested = async (headersNow = odd) => {
            const seen = await previewImport(ctxOf(A), { itemId: await sent(A, csv(headersNow, headersNow.map(() => '1'))) });
            return seen.suggestions.find(({ datasetKind }) => datasetKind === 'SALES_LINES')!;
        };
        expect(await go(true, 'A')).toMatchObject({ status: 'REFUSED' });
        expect(await suggested()).toMatchObject({ from: 'HEADER_NAMES', mapping: {} });
        expect(await go(false, 'B')).toEqual({ status: 'COMPLETE' });
        expect(await suggested()).toMatchObject({ from: 'SAME_HEADERS', mapping, currency: 'EUR', vatBasis: 'EXCLUDED' });
        expect(await suggested(['Дата', 'Оборот', 'Шифър'])).toMatchObject({ from: 'LATEST', mapping: { onDate: { column: 1 }, amount: { column: 2 }, itemCode: { column: 3 } } });
        expect(await go(false, 'C')).toEqual({ status: 'COMPLETE' });
        expect(await prisma.auditDatasetMapping.count({ where: { tenantId: A } })).toBe(1);
    });

    it('starts another try from what was stated of the last', async () => {
        const itemId = await sent(A, file);
        const { id } = await startImport(ctxOf(A), {
            ...stated(itemId, SALES_HEADERS),
            mapping: { itemCode: { column: 1, header: 'Код' }, onDate: { column: 2, header: 'Дата' }, quantity: { column: 3, header: 'К-во' }, amount: { column: 4, header: headers[3]! } },
            reading: { ...stated(itemId, SALES_HEADERS).reading, headerLine: 3, dayFormat: 'yyyy-mm-dd' },
        });
        expect(await job(A, id)).toMatchObject({ status: 'REFUSED' });
        const again = await previewImport(ctxOf(A), { itemId, fromDatasetId: id });
        expect(again).toMatchObject({ headerLine: 3, earlier: { datasetKind: 'SALES_LINES', label: 'Secret label', failureCode: 'HAS_REFUSED_ROWS', currency: 'EUR', period: { start: '2025-01-01', end: '2025-12-31' }, reading: { dayFormat: 'yyyy-mm-dd' } } });
        expect(await reasonOf(previewImport(ctxOf(A), { itemId: await sent(A, file), fromDatasetId: id }))).toBe('Client data not found');
    });

    it('says that the file is gone when the store has lost it, and passes over a mapping it cannot read', async () => {
        const itemId = await sent(A, file);
        await prisma.auditDatasetMapping.create({ data: { tenantId: A, datasetKind: 'SALES_LINES', headerKey: 'x', headers: [], readingJson: { old: true }, mappingJson: {}, savedByUserId: person, usedAt: new Date() } });
        expect(await reasonOf(previewImport(ctxOf(A), { itemId }))).toBe('RESOLVED');
        stored.delete([...stored.keys()].at(-1)!);
        expect(await reasonOf(previewImport(ctxOf(A), { itemId }))).toBe('SOURCE_FILE_GONE');
        expect(await reasonOf(startImport(ctxOf(A), stated(itemId, SALES_HEADERS)))).toBe('SOURCE_FILE_GONE');
    });

    it('lists the client’s files on accepted requests, with what was made of each', async () => {
        const made = await imported(A, csv(SALES_HEADERS, ['Z', '14.03.2025', '1', '1']));
        const waiting = await sent(A, 'x;y');
        const { requestId } = await prisma.auditEvidenceRequestClientItem.findUniqueOrThrow({ where: { id: waiting } });
        await prisma.auditEvidenceRequest.update({ where: { id: requestId }, data: { status: 'RETURNED', returnReason: 'x' } });
        const { sources, cut } = await listImportSources(ctxOf(A), { auditId: audits[A]! });
        expect(cut).toBe(false);
        expect(sources.map(({ itemId }) => itemId)).not.toContain(waiting);
        expect(sources[0]).toMatchObject({ name: 'secret-name.csv', imported: [{ id: made.id, datasetKind: 'SALES_LINES', label: 'Secret label' }] });
        expect((await listImportSources(ctxOf(B), { auditId: audits[A]! })).sources).toEqual([]);
        await prisma.audit.update({ where: { id: audits[A] }, data: { status: 'COMPLETED' } });
        expect(await listImportSources(ctxOf(A), { auditId: audits[A]! })).toEqual({ sources: [], cut: false, closed: true });
    });
});

describe('who may, and how many', () => {
    it('is fieldwork that may download evidence, in person, in the audit edition', async () => {
        const itemId = await sent(A, csv(SALES_HEADERS, ...SALE_LINES));
        const { id } = await imported(A, csv(SALES_HEADERS, ['A', '14.03.2025', 'x', '1']));
        const acts = (ctx: RequestContext): Promise<unknown>[] => [
            listImportSources(ctx, { auditId: audits[A]! }), previewImport(ctx, { itemId }), startImport(ctx, stated(itemId, SALES_HEADERS)),
            listDatasetRefusals(ctx, id, { after: 0 }), exportDatasetRefusals(ctx, id, 'en'),
        ];
        const reasons = async (ctx: RequestContext) => [...new Set(await Promise.all(acts(ctx).map(reasonOf)))];
        const staff = ctxOf(A, Role.AUDITOR);
        expect(await reasons(ctxOf(A, Role.READER))).toEqual(['NOT_FIELDWORK']);
        expect(await reasons({ ...staff, appPermissions: { ...staff.appPermissions, evidence: { ...staff.appPermissions.evidence, download: false } } })).toEqual(['NOT_FIELDWORK']);
        expect(await reasons(ctxOf(A, Role.CLIENT))).toEqual(['NO_AUDIT_VIEW']);
        expect(await reasons(ctxOf(A, Role.EXTERNAL_AUDITOR))).toEqual(['NO_AUDIT_VIEW']);
        for (const over of [{ apiKeyId: 'k' }, { agentId: 'g' }, { actorType: 'JOB' as const }]) expect(await reasons(ctxOf(A, Role.ADMIN, over))).toEqual(['NOT_A_PERSON']);
        expect(await reasons(ctxOf(COMPLIANCE))).toEqual(['NOT_IN_EDITION']);
        const elsewhere = await Promise.all(acts(ctxOf(B)).slice(1).map(reasonOf));
        expect(elsewhere).toEqual(['Client file not found', 'Client file not found', 'Client data not found', 'Client data not found']);
        expect(await reasonOf(startImport(staff, stated(itemId, SALES_HEADERS)))).toBe('RESOLVED');
    });

    it('is three at once in a workspace, also when four are started together', async () => {
        // Of four audits, so nothing but the workspace's own turn keeps them apart.
        const items: string[] = [];
        for (const n of [1, 2, 3, 4]) {
            const own = audits[A]!;
            audits[A] = (await prisma.audit.create({ data: { tenantId: A, title: `Audit ${n}`, status: 'IN_PROGRESS' } })).id;
            items.push(await sent(A, 'a;b'));
            audits[A] = own;
        }
        const outcomes = await Promise.all(items.map((item) => reasonOf(start(A, item))));
        expect(outcomes.sort()).toEqual(['RESOLVED', 'RESOLVED', 'RESOLVED', 'TOO_MANY_IMPORTS']);
        expect(queue.map(({ name }) => name)).toEqual(Array(3).fill('audit-dataset-import'));
    });

    it('is fifty in an audit, attempts among them', async () => {
        const first = await row(await start(A, await sent(A, 'a;b')));
        await prisma.auditDataset.update({ where: { id: first.id }, data: { status: 'CANCELLED', endedAt: new Date(), cancelledByUserId: person } });
        const { auditId, requestId, sourceItemId, datasetKind, label, sourceFileName, sourceFileBytes, sourceFileSha256, sourceFileKind, presentColumns, currency, vatBasis, periodStart, periodEnd } = first;
        for (let i = 0; i < 49; i++) {
            const { id } = await prisma.auditDataset.create({
                data: { tenantId: A, auditId, requestId, sourceItemId, datasetKind, label, sourceFileName, sourceFileBytes, sourceFileSha256, sourceFileKind, presentColumns, currency, vatBasis, periodStart, periodEnd, createdByUserId: person, readingJson: {}, mappingJson: {} },
            });
            await prisma.auditDataset.update({ where: { id }, data: { status: 'CANCELLED', endedAt: new Date(), cancelledByUserId: person } });
        }
        expect(await reasonOf(start(A, await sent(A, 'a;b')))).toBe('TOO_MANY_DATASETS');
    });

    it('refuses a start that states too little, by name, and one of a closed audit', async () => {
        const itemId = await sent(A, csv(SALES_HEADERS, ...SALE_LINES));
        expect(await reasonOf(start(A, itemId, ['itemCode', 'onDate']))).toBe('FIELD_NOT_MAPPED');
        expect(await reasonOf(start(A, itemId, SALES_HEADERS, { currency: null }))).toBe('CURRENCY_NEEDED');
        expect(await reasonOf(start(A, itemId, SALES_HEADERS, { reading: { dayFormat: null } }))).toBe('DAY_FORMAT_NEEDED');
        await prisma.audit.update({ where: { id: audits[A] }, data: { status: 'COMPLETED' } });
        expect(await reasonOf(start(A, itemId))).toBe('AUDIT_CLOSED');
        expect(await prisma.auditDataset.count({ where: { tenantId: A } })).toBe(0);
    });
});

describe('what the client wrote', () => {
    it('is in no audit row and no log line, also when a mapping is used again', async () => {
        const logs: unknown[] = [];
        for (const level of ['debug', 'info', 'warn', 'error'] as const) jest.spyOn(logger, level).mockImplementation((...args: unknown[]) => void logs.push(args));
        const since = new Date();
        const headers = ['Таен-код', 'Тайна-дата', 'Тайно-количество', 'Тайна-сума', 'Таен-вид'];
        const reading: Partial<DatasetReading> = { flow: { by: 'TYPE', outWritten: 'POSITIVE', types: [{ type: 'Тайна-продажба', flow: 'OUT' }] } };
        for (const n of [1, 2, 3]) {
            const itemId = await sent(A, csv(headers, [`Таен-артикул-${n}`, '14.03.2025', n === 3 ? 'тайна-грешка' : '1', '5', 'Тайна-продажба']), 'тайно-име.csv');
            const { id } = await startImport(ctxOf(A), {
                ...stated(itemId, SALES_HEADERS, { kind: 'STOCK_MOVEMENTS', reading }),
                label: 'Тайно заглавие',
                mapping: Object.fromEntries(['itemCode', 'onDate', 'quantity', 'amount', 'movementType'].map((field, i) => [field, { column: i + 1, header: headers[i]! }])),
            });
            expect(await job(A, id)).toMatchObject({ status: n === 3 ? 'REFUSED' : 'COMPLETE' });
            if (n === 3) await exportDatasetRefusals(ctxOf(A), id, 'en');
        }
        const trail = await prisma.auditLog.findMany({ where: { tenantId: A, createdAt: { gte: since }, entity: { startsWith: 'AuditDataset' } } });
        expect(trail.map(({ action }) => action)).toEqual(expect.arrayContaining(['AUDIT_DATASET_IMPORT_STARTED', 'AUDIT_DATASET_SEALED', 'AUDIT_DATASET_REFUSED', 'AUDIT_DATASET_REFUSALS_EXPORTED']));
        expect(JSON.stringify([trail, logs, queue])).not.toMatch(/тай/i);
        expect(DATASET_KIND_SPECS.STOCK_MOVEMENTS.columns).toContain('movementType');
    });
});
