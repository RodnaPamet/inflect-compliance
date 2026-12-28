/**
 * Client data imported for an audit (Infleqt Audit 6a), against a real database.
 *
 *   - the database itself: a dataset moves only along its states, its lines are
 *     added only while it loads and never change, and COMPLETE needs every line
 *     and the check's hash;
 *   - the loader: the same lines give the same hash however the import was
 *     interrupted, one bad line stores nothing, and what is sealed reads back
 *     as it was given;
 *   - who: another workspace reads nothing, a key, an agent and a job neither,
 *     Inflect Compliance is refused, and only a partner or a manager deletes a
 *     complete one;
 *   - the end: a deleted audit and a purged workspace leave nothing.
 */
import { createHash, randomUUID } from 'crypto';
import { Role, type Prisma, type PrismaClient } from '@prisma/client';
jest.mock('@/lib/audit-datasets/quiet-hours', () => jest.requireActual('../helpers/dataset-work').hours);
jest.mock('@/app-layer/jobs/worker-stopping', () => jest.requireActual('../helpers/dataset-work').worker);
jest.mock('@/app-layer/services/upload-disk-room', () => jest.requireActual('../helpers/dataset-work').disk);

import { prismaTestClient } from '../helpers/db';
import { machine, resetMachine } from '../helpers/dataset-work';
import * as metrics from '@/lib/observability/integration-metrics';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { runInTenantContext } from '@/lib/db-context';
import { logger } from '@/lib/observability/logger';
import { DATASET_BATCH_EVERY_MS, DATASET_BATCH_ROWS, DATASET_DISK_BYTES_PER_LINE, WORKSPACE_LINES_MAX } from '@/lib/audit-datasets/limits';
import { DATASET_KIND_SPECS, fromMillionths, lineValue, type DatasetKind } from '@/lib/audit-datasets/kinds';
import { DATASET_STATUSES, RUNNING_DATASET_STATUSES } from '@/lib/audit-datasets/statuses';
import { AuditDatasetRepository, type CanonicalLine } from '@/app-layer/repositories/AuditDatasetRepository';
import { clearDatasetLines } from '@/app-layer/services/audit-dataset-cleanup';
import { loadDataset, verifyDataset, type DatasetSource, type LoadOutcome, type RefusedLine } from '@/app-layer/services/audit-dataset-loader';
import { deleteAuditDataset, getAuditDataset, listAuditDatasetLines, listAuditDatasets } from '@/app-layer/usecases/audit-datasets';
import { purgeSoftDeletedTenants } from '@/app-layer/usecases/tenant-purge';
import type { RequestContext } from '@/app-layer/types';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const RUN = `ds${randomUUID().slice(0, 8)}`;
/** Two client workspaces of one firm, one of a Compliance organization, one of none, one to purge. */
const [A, B, COMPLIANCE, ALONE, PURGED] = ['a', 'b', 'c', 'n', 'p'].map((t) => `${RUN}-${t}`) as [string, string, string, string, string];
const TENANTS = [A, B, COMPLIANCE, ALONE, PURGED];
const FIRM = `${RUN}-firm`;
const COMPANY = `${RUN}-company`;
const EMAIL = `person@${RUN}.test`;
let person = '';

interface Place {
    audit: string;
    request: string;
    item: string;
}
const place: Record<string, Place> = {};

const ctxOf = (tenantId: string, role: Role = Role.ADMIN, overrides: Partial<RequestContext> = {}) =>
    makeRequestContext(role, { tenantId, tenantSlug: tenantId, userId: person, ...overrides });

async function makeAudit(tenantId: string): Promise<Place> {
    const audit = await prisma.audit.create({ data: { tenantId, title: 'FY2025', status: 'IN_PROGRESS' } });
    const request = await prisma.auditEvidenceRequest.create({ data: { tenantId, auditId: audit.id, number: 1, title: 'Sales', status: 'OPEN', openedAt: new Date(), openedByUserId: person, createdByUserId: person } });
    const file = await prisma.fileRecord.create({
        data: { tenantId, pathKey: `tenants/${tenantId}/${randomUUID()}`, originalName: 'sales.csv', mimeType: 'text/csv', sizeBytes: 10, sha256: 'a'.repeat(64), status: 'STORED', uploadedByUserId: person },
    });
    const item = await prisma.auditEvidenceRequestClientItem.create({ data: { tenantId, requestId: request.id, kind: 'FILE', fileRecordId: file.id, title: 'sales.csv', addedByUserId: person } });
    return { audit: audit.id, request: request.id, item: item.id };
}

const COLUMNS: Record<DatasetKind, string[]> = {
    STOCK_LIST: ['itemCode', 'quantity', 'unitCost'],
    STOCK_MOVEMENTS: ['itemCode', 'onDate', 'flow', 'quantity', 'unitCost', 'amount'],
    SALES_LINES: ['itemCode', 'onDate', 'quantity', 'unitCost', 'unitPrice', 'amount', 'costAmount', 'itemName'],
    PURCHASE_COSTS: ['itemCode', 'onDate', 'quantity', 'unitCost', 'amount'],
    PRICE_LIST: ['itemCode', 'validFrom', 'unitPrice'],
};

async function queued(tenantId: string, kind: DatasetKind = 'SALES_LINES', more: Partial<Prisma.AuditDatasetUncheckedCreateInput> = {}): Promise<string> {
    const at = place[tenantId]!;
    const oneDay = kind === 'STOCK_LIST' || kind === 'PRICE_LIST';
    const dataset = await prisma.auditDataset.create({
        data: {
            tenantId,
            auditId: at.audit,
            requestId: at.request,
            sourceItemId: at.item,
            datasetKind: kind,
            label: 'Sales lines, 2025',
            sourceFileName: 'sales.csv',
            sourceFileBytes: 10,
            sourceFileSha256: randomUUID().replace(/-/g, '').repeat(2),
            sourceFileKind: 'csv',
            readingJson: {},
            mappingJson: {},
            presentColumns: COLUMNS[kind],
            currency: 'EUR',
            vatBasis: kind === 'SALES_LINES' || kind === 'PRICE_LIST' ? 'EXCLUDED' : null,
            periodStart: oneDay ? null : new Date('2025-01-01'),
            periodEnd: new Date('2025-12-31'),
            createdByUserId: person,
            ...more,
        },
    });
    return dataset.id;
}

type Cells = Record<string, string | null>;
const lineOf = (kind: DatasetKind, lineNo: number, cells: Cells): CanonicalLine => ({ lineNo, values: DATASET_KIND_SPECS[kind].columns.map((c) => cells[c] ?? null) });
const sale = (n: number, cells: Cells = {}): CanonicalLine =>
    lineOf('SALES_LINES', n + 1, { itemCode: `A-${n % 50}`, onDate: `2025-0${1 + (n % 9)}-15`, quantity: String(1 + (n % 7)), unitPrice: '2.5', ...cells });
const sales = (count: number) => Array.from({ length: count }, (_, n) => sale(n + 1));

function sourceOf(lines: readonly (CanonicalLine | RefusedLine)[], options: { stopAt?: number; seen?: Partial<ReturnType<DatasetSource['seen']>> } = {}): DatasetSource & { passes: number } {
    const source = {
        passes: 0,
        async *lines() {
            source.passes += 1;
            for (const line of lines) {
                // As a worker that is killed: the pass ends in an error between two batches.
                if (source.passes === 2 && options.stopAt !== undefined && line.lineNo > options.stopAt + 1) throw new Error('killed');
                yield line;
            }
        },
        seen: () => ({ leftOutAbove: 0, leftOutBelow: 0, leftOutOfPeriod: 0, roundedCells: {}, ...options.seen }),
    };
    return source;
}

async function hold(tenantId: string, id: string, holder: string) {
    await expect(runInTenantContext(ctxOf(tenantId), (db) => AuditDatasetRepository.takeLease(db, { tenantId }, id, holder))).resolves.toEqual({ restarts: expect.any(Number) });
}

async function run(tenantId: string, id: string, source: DatasetSource, holder: string = randomUUID()): Promise<LoadOutcome> {
    await hold(tenantId, id, holder);
    return loadDataset(ctxOf(tenantId), id, holder, source);
}

async function complete(tenantId: string, lines: CanonicalLine[], kind: DatasetKind = 'SALES_LINES', more: Partial<Prisma.AuditDatasetUncheckedCreateInput> = {}): Promise<string> {
    const id = await queued(tenantId, kind, more);
    expect(await run(tenantId, id, sourceOf(lines))).toEqual({ status: 'COMPLETE' });
    return id;
}

const stored = (id: string) => prisma.auditDataset.findUniqueOrThrow({ where: { id } });
const salesRows = (id: string) => prisma.auditDatasetSalesRow.count({ where: { datasetId: id } });

async function reasonOf(p: Promise<unknown>): Promise<unknown> {
    try {
        await p;
    } catch (err) {
        return (err as { details?: { reason?: unknown } }).details?.reason ?? (err as { status?: number }).status ?? (err as Error).message;
    }
    return 'RESOLVED';
}

/** Every dataset gone, so a hash sealed by one test is not found by the next. */
async function clearDatasets() {
    await prisma.auditDatasetMapping.deleteMany({ where: { tenantId: { in: TENANTS } } });
    await prisma.auditDataset.deleteMany({ where: { tenantId: { in: TENANTS } } });
}

async function clear() {
    await clearDatasets();
    for (const tenantId of TENANTS) {
        await prisma.audit.deleteMany({ where: { tenantId } });
        await prisma.fileRecord.deleteMany({ where: { tenantId } });
        await prisma.tenantMembership.deleteMany({ where: { tenantId } });
    }
    await prisma.notification.deleteMany({ where: { tenantId: { in: TENANTS } } });
    await deleteAuditRowsForTenants(prisma, TENANTS);
    await prisma.tenant.deleteMany({ where: { id: { in: TENANTS } } });
    await prisma.organization.deleteMany({ where: { id: { in: [FIRM, COMPANY] } } });
    await prisma.user.deleteMany({ where: { emailHash: hashForLookup(EMAIL) } });
}

beforeAll(async () => {
    await clear();
    person = (await prisma.user.create({ data: { email: EMAIL, emailHash: hashForLookup(EMAIL), name: 'The Importer' } })).id;
    await prisma.organization.create({ data: { id: FIRM, name: FIRM, slug: FIRM, productEdition: 'AUDIT' } });
    await prisma.organization.create({ data: { id: COMPANY, name: COMPANY, slug: COMPANY } });
    const organizationOf: Record<string, string | null> = { [A]: FIRM, [B]: FIRM, [PURGED]: FIRM, [COMPLIANCE]: COMPANY, [ALONE]: null };
    for (const id of TENANTS) {
        await prisma.tenant.create({ data: { id, name: id, slug: id, organizationId: organizationOf[id] } });
        place[id] = await makeAudit(id);
    }
});
afterEach(async () => {
    jest.restoreAllMocks();
    resetMachine();
    await clearDatasets();
    await prisma.audit.updateMany({ where: { tenantId: { in: TENANTS } }, data: { status: 'IN_PROGRESS' } });
});
afterAll(async () => {
    await clear();
    await prisma.$disconnect();
});

const insertSale = (tenantId: string, datasetId: string, lineNo = 1) =>
    `INSERT INTO "AuditDatasetSalesRow" ("tenantId","datasetId","lineNo","itemCode","onDate","quantity") VALUES ('${tenantId}','${datasetId}',${lineNo},'X','2025-01-01',1)`;
const asApp = (tenantId: string, sql: string) => runInTenantContext(ctxOf(tenantId), (db) => db.$executeRawUnsafe(sql));

// ─── What the database holds itself ───

describe('the database', () => {
    async function loading(tenantId: string, rowsTotal = 1, kind: DatasetKind = 'SALES_LINES') {
        const id = await queued(tenantId, kind);
        await prisma.auditDataset.update({ where: { id }, data: { status: 'CHECKING' } });
        await prisma.auditDataset.update({ where: { id }, data: { status: 'LOADING', rowsTotal, fileRows: rowsTotal, checkedHash: 'h' } });
        return id;
    }

    it('refuses to add, change or delete a line of a complete dataset', async () => {
        const id = await complete(A, sales(2));
        await expect(asApp(A, insertSale(A, id, 9))).rejects.toThrow(/AUDIT_DATASET_NOT_OPEN/);
        await expect(asApp(A, `UPDATE "AuditDatasetSalesRow" SET "quantity" = 9 WHERE "datasetId" = '${id}'`)).rejects.toThrow(/permission denied/);
        await expect(asApp(A, `DELETE FROM "AuditDatasetSalesRow" WHERE "datasetId" = '${id}'`)).rejects.toThrow(/permission denied/);
        // The owning role too.
        await expect(prisma.$executeRawUnsafe(insertSale(A, id, 9))).rejects.toThrow(/AUDIT_DATASET_NOT_OPEN/);
        await expect(prisma.$executeRawUnsafe(`UPDATE "AuditDatasetSalesRow" SET "quantity" = 9 WHERE "datasetId" = '${id}'`)).rejects.toThrow(/AUDIT_DATASET_ROWS_FIXED/);
    });

    it('adds a line only to a dataset of its kind that is loading, in its own workspace', async () => {
        await expect(asApp(A, insertSale(A, await queued(A)))).rejects.toThrow(/AUDIT_DATASET_NOT_OPEN/);
        await expect(asApp(A, insertSale(A, await loading(A, 1, 'PURCHASE_COSTS')))).rejects.toThrow(/AUDIT_DATASET_NOT_OPEN/);
        const theirs = await loading(B);
        await expect(asApp(A, insertSale(B, theirs))).rejects.toThrow(/row-level security/);
        await expect(asApp(A, insertSale(A, theirs))).rejects.toThrow(/AUDIT_DATASET_NOT_OPEN|foreign key/);
        await expect(asApp(A, insertSale(A, await loading(A)))).resolves.toBe(1);
    });

    it('refuses COMPLETE with no line, too few, another hash or no hash', async () => {
        const seal = { status: 'COMPLETE', contentHash: 'h', sealedAt: new Date(), endedAt: new Date(), summaryStatus: 'PENDING' };
        const none = await loading(A, 0);
        await expect(prisma.auditDataset.update({ where: { id: none }, data: seal })).rejects.toThrow(/AuditDataset_complete_is_whole/);
        const few = await loading(A, 2);
        await prisma.auditDataset.update({ where: { id: few }, data: { rowsStored: 1, chainHash: 'h' } });
        await expect(prisma.auditDataset.update({ where: { id: few }, data: seal })).rejects.toThrow(/AuditDataset_complete_is_whole/);
        const another = await loading(A, 1);
        await prisma.auditDataset.update({ where: { id: another }, data: { rowsStored: 1, chainHash: 'not the check’s' } });
        await expect(prisma.auditDataset.update({ where: { id: another }, data: seal })).rejects.toThrow(/AuditDataset_complete_is_whole/);
        const whole = await loading(A, 1);
        await prisma.auditDataset.update({ where: { id: whole }, data: { rowsStored: 1, chainHash: 'h' } });
        await expect(prisma.auditDataset.update({ where: { id: whole }, data: { ...seal, contentHash: 'other' } })).rejects.toThrow(/AuditDataset_complete_is_whole/);
        await expect(prisma.auditDataset.update({ where: { id: whole }, data: { ...seal, contentHash: null } })).rejects.toThrow(/AuditDataset_complete_is_whole/);
        await expect(prisma.auditDataset.update({ where: { id: whole }, data: seal })).resolves.toBeTruthy();
    });

    it('is born queued and empty', async () => {
        await expect(queued(A, 'SALES_LINES', { status: 'CHECKING' })).rejects.toThrow(/AUDIT_DATASET_BORN_QUEUED/);
        const now = new Date();
        const figures: Partial<Prisma.AuditDatasetUncheckedCreateInput>[] = [
            { contentHash: 'h' }, { quantityTotal: '5' }, { refusedRows: 3 }, { restarts: 9 }, { sealedAt: now }, { firstOn: now }, { warnings: ['VALUES_MISSING'] }, { blankCells: { itemCode: 1 } },
        ];
        for (const figure of figures) await expect(queued(A, 'SALES_LINES', figure)).rejects.toThrow(/AUDIT_DATASET_BORN_QUEUED/);
    });

    it('moves only along its states', async () => {
        const allowed: Record<string, string[]> = {
            QUEUED: ['CHECKING', 'CANCELLED'],
            CHECKING: ['LOADING', 'REFUSED', 'FAILED', 'CANCELLED'],
            LOADING: ['COMPLETE', 'FAILED', 'CANCELLED'],
            COMPLETE: ['DELETED'],
            REFUSED: ['DELETED'],
            FAILED: ['DELETED'],
            CANCELLED: ['DELETED'],
            DELETED: [],
        };
        const past = new Date();
        const ended = (failureCode?: string) => ({ endedAt: past, ...(failureCode ? { failureCode } : {}) });
        const move: Record<string, object> = {
            QUEUED: {},
            CHECKING: {},
            LOADING: { rowsTotal: 1, fileRows: 1, checkedHash: 'h' },
            COMPLETE: { contentHash: 'h', sealedAt: past, summaryStatus: 'PENDING', ...ended() },
            REFUSED: ended('NO_ROWS'),
            FAILED: ended('DOES_NOT_ADD_UP'),
            CANCELLED: { cancelledByUserId: person, ...ended() },
            DELETED: { deletedAt: past, deletedByUserId: person },
        };
        const pathTo: Record<string, string[]> = {
            QUEUED: [],
            CHECKING: ['CHECKING'],
            LOADING: ['CHECKING', 'LOADING'],
            COMPLETE: ['CHECKING', 'LOADING', 'COMPLETE'],
            REFUSED: ['CHECKING', 'REFUSED'],
            FAILED: ['CHECKING', 'FAILED'],
            CANCELLED: ['CANCELLED'],
            DELETED: ['CANCELLED', 'DELETED'],
        };
        const put = (id: string, to: string) => prisma.auditDataset.update({ where: { id }, data: { status: to, ...move[to] } });
        for (const from of DATASET_STATUSES) {
            for (const to of DATASET_STATUSES.filter((s) => s !== from)) {
                const id = await queued(A);
                for (const step of pathTo[from]!) {
                    await put(id, step);
                    if (step === 'LOADING') await prisma.auditDataset.update({ where: { id }, data: { rowsStored: 1, chainHash: 'h' } });
                }
                const moved = await put(id, to).then(
                    () => true,
                    (err: Error) => {
                        expect(`${from}>${to} ${err.message}`).toMatch(/AUDIT_DATASET_MOVE_REFUSED/);
                        return false;
                    },
                );
                expect(`${from}>${to} ${moved}`).toBe(`${from}>${to} ${allowed[from]!.includes(to)}`);
                await clearDatasets();
            }
        }
    });

    it('never changes what was declared or established', async () => {
        const id = await complete(A, sales(3));
        const frozen: Prisma.AuditDatasetUncheckedUpdateInput[] = [
            { label: 'Another' }, { currency: 'BGN' }, { periodEnd: new Date('2026-01-31') }, { presentColumns: ['itemCode'] }, { mappingJson: { a: 1 } },
            { contentHash: 'x' }, { valueTotal: '1' }, { rowsStored: 4 }, { warnings: [] }, { auditId: 'x' }, { rowsClearedAt: new Date() }, { restarts: 3 },
        ];
        for (const data of frozen) await expect(prisma.auditDataset.update({ where: { id }, data })).rejects.toThrow(/AUDIT_DATASET_FROZEN/);
        // Only the summary's job may still write.
        await expect(prisma.auditDataset.update({ where: { id }, data: { summaryStatus: 'READY', summarisedAt: new Date() } })).resolves.toBeTruthy();
    });

    it('refuses money with no currency, sales with no VAT basis and a period that ends before it starts', async () => {
        await expect(queued(A, 'SALES_LINES', { currency: null })).rejects.toThrow(/AuditDataset_currency_with_money/);
        await expect(queued(A, 'STOCK_LIST', { presentColumns: ['itemCode', 'quantity'], currency: 'EUR' })).rejects.toThrow(/AuditDataset_currency_with_money/);
        await expect(queued(A, 'SALES_LINES', { vatBasis: null })).rejects.toThrow(/AuditDataset_vat_basis_stated/);
        await expect(queued(A, 'SALES_LINES', { periodStart: new Date('2026-01-01') })).rejects.toThrow(/AuditDataset_period_shape/);
        await expect(queued(A, 'STOCK_LIST', { periodStart: new Date('2025-01-01') })).rejects.toThrow(/AuditDataset_period_shape/);
    });

    it('lists refused lines only while it is checking, and never changes one', async () => {
        const refusal = (datasetId: string) => ({ data: { tenantId: A, datasetId, ordinal: 1, lineNo: 2, refusalCode: 'NOT_A_NUMBER' } });
        const id = await queued(A);
        await expect(prisma.auditDatasetRefusal.create(refusal(id))).rejects.toThrow(/AUDIT_DATASET_NOT_OPEN/);
        await prisma.auditDataset.update({ where: { id }, data: { status: 'CHECKING' } });
        await prisma.auditDatasetRefusal.create(refusal(id));
        await expect(prisma.auditDatasetRefusal.updateMany({ where: { datasetId: id }, data: { lineNo: 3 } })).rejects.toThrow(/AUDIT_DATASET_ROWS_FIXED/);
    });
});

// ─── The loader ───

describe('the loader', () => {
    it('keeps every character and adds up what it stored', async () => {
        const names = ['Кран 1/2" \\ месинг', 'NULL', '{}', 'a,b;c', "O'Neil", '🙂 emoji', '"', '\\', '=1+1', null];
        const lines = names.map((itemName, n) => sale(n + 1, { itemName, unitPrice: null, amount: '-0.1', costAmount: n === 0 ? null : '3', unitCost: n === 0 ? '1.000001' : null, quantity: '3' }));
        const id = await complete(A, lines);

        const view = await getAuditDataset(ctxOf(A), id);
        expect(view).toMatchObject({
            status: 'COMPLETE',
            rowsTotal: 10,
            rowsStored: 10,
            fileRows: 10,
            firstOn: '2025-01-15',
            lastOn: '2025-09-15',
            totals: { quantity: '30', amount: '-1', costAmount: '27', value: '-1', costValue: '30.000003' },
            valueDerivedRows: 0,
            costDerivedRows: 1,
            blankCells: { itemCode: 0, unitPrice: 10, itemName: 1 },
            // Something is sold, for less than nothing.
            warnings: ['AMOUNTS_WORKED_OUT', 'AMOUNT_SIGN_DIFFERS:10'],
            createdBy: { name: 'The Importer' },
        });
        const page = await listAuditDatasetLines(ctxOf(A), id, { after: 0 });
        expect(page.columns).toEqual(COLUMNS.SALES_LINES);
        expect(page.lines.map((l) => l.values[page.columns.indexOf('itemName')])).toEqual(names);
        expect(page.lines[0]).toEqual({ lineNo: 2, values: ['A-1', '2025-02-15', '3', '1.000001', null, '-0.1', null, names[0]] });
    });

    it('gives the same hash in one go, and stopped after three batches and gone on', async () => {
        const lines = sales(DATASET_BATCH_ROWS * 4 + 7);
        const whole = await stored(await complete(A, lines));
        await clearDatasets();

        const id = await queued(A);
        await expect(run(A, id, sourceOf(lines, { stopAt: DATASET_BATCH_ROWS * 3 }), 'first')).rejects.toThrow(/A dataset import stopped/);
        expect(await stored(id)).toMatchObject({ status: 'LOADING', rowsStored: DATASET_BATCH_ROWS * 3 });
        expect(await salesRows(id)).toBe(DATASET_BATCH_ROWS * 3);
        // Another run may not go on while the first still holds it.
        await expect(runInTenantContext(ctxOf(A), (db) => AuditDatasetRepository.takeLease(db, { tenantId: A }, id, 'second'))).resolves.toBeNull();
        await prisma.$executeRaw`UPDATE "AuditDataset" SET "leaseExpiresAt" = now() - interval '1 second' WHERE "id" = ${id}`;
        expect(await run(A, id, sourceOf(lines), 'second')).toEqual({ status: 'COMPLETE' });

        const resumed = await stored(id);
        expect(resumed.contentHash).toBe(whole.contentHash);
        expect(resumed.contentHash).toMatch(/^[0-9a-f]{64}$/);
        expect(await salesRows(id)).toBe(lines.length);
        expect(await verifyDataset(ctxOf(A), id)).toEqual({ matches: true, rows: lines.length });
    });

    it.each([DATASET_BATCH_ROWS - 1, DATASET_BATCH_ROWS, DATASET_BATCH_ROWS + 1])('seals %d lines, which verify', async (count) => {
        const id = await complete(A, sales(count));
        expect(await verifyDataset(ctxOf(A), id)).toEqual({ matches: true, rows: count });
    });

    it('gives another hash for one changed digit, another order and another period, not for another line number', async () => {
        const hashOf = async (lines: CanonicalLine[], more: Partial<Prisma.AuditDatasetUncheckedCreateInput> = {}) => {
            const { contentHash } = await stored(await complete(A, lines, 'SALES_LINES', more));
            await clearDatasets();
            return contentHash;
        };
        const [first, second, third] = sales(3) as [CanonicalLine, CanonicalLine, CanonicalLine];
        const base = await hashOf([first, second, third]);
        expect(await hashOf([first, second, sale(3, { unitPrice: '2.6' })])).not.toBe(base);
        expect(await hashOf([{ ...second, lineNo: 2 }, { ...first, lineNo: 3 }, third])).not.toBe(base);
        expect(await hashOf([first, second, third], { periodEnd: new Date('2026-01-01') })).not.toBe(base);
        // The same data from an Excel file, with a blank row between.
        expect(await hashOf([first, second, { ...third, lineNo: 40 }])).toBe(base);
    });

    it('hashes the header, then each batch of lines onto what came before', async () => {
        // Version 1 written out again, so that changing how it is worked out is a new version and never a quiet edit.
        const digest = (...parts: (string | Buffer)[]) => parts.reduce((hash, part) => hash.update(part), createHash('sha256')).digest();
        const lines = sales(DATASET_BATCH_ROWS + 3).map((line, n) => (n === 1 ? sale(2, { itemName: 'Кран 1/2"', costAmount: '-0.5' }) : line));
        const text = (part: CanonicalLine[]) => part.map((line) => `${line.values.map((v) => v ?? '').join('\u001f')}\u001e`).join('');
        const header = `{"columns":${JSON.stringify(COLUMNS.SALES_LINES)},"currency":"EUR","kind":"SALES_LINES","periodEnd":"2025-12-31","periodStart":"2025-01-01","v":"inflect-audit-dataset/1","vatBasis":"EXCLUDED"}`;
        const first = digest(digest(header), digest(text(lines.slice(0, DATASET_BATCH_ROWS))));
        expect((await stored(await complete(A, lines))).contentHash).toBe(digest(first, digest(text(lines.slice(DATASET_BATCH_ROWS)))).toString('hex'));
    });

    it('goes on only over the same lines it stopped at', async () => {
        const lines = sales(DATASET_BATCH_ROWS * 2 + 1);
        const id = await queued(A);
        await expect(run(A, id, sourceOf(lines, { stopAt: DATASET_BATCH_ROWS }), 'x')).rejects.toThrow();
        const changed = lines.map((line, n) => (n === 9 ? sale(10, { itemCode: 'B-9' }) : line));
        expect(await loadDataset(ctxOf(A), id, 'x', sourceOf(changed))).toEqual({ status: 'FAILED', code: 'SOURCE_CHANGED' });
        // Found at the cursor, before one more line was written.
        expect((await stored(id)).rowsStored).toBe(DATASET_BATCH_ROWS);
        expect(await salesRows(id)).toBe(0);
    });

    it('does not go on over the same lines under other numbers', async () => {
        // Hashed alike, but later lines would be stored among the earlier ones, or on top of them.
        const lines = sales(DATASET_BATCH_ROWS * 2);
        const numbered = (lineNo: (n: number) => number) => lines.map((line, n) => ({ ...line, lineNo: lineNo(n + 1) }));
        for (const [before, after] of [[numbered((n) => n * 2), numbered((n) => n)], [numbered((n) => n), numbered((n) => n + 1)]] as const) {
            const id = await queued(A);
            await expect(run(A, id, sourceOf(before, { stopAt: before[DATASET_BATCH_ROWS - 1]!.lineNo }), 'x')).rejects.toThrow();
            expect((await stored(id)).rowsStored).toBe(DATASET_BATCH_ROWS);
            expect(await loadDataset(ctxOf(A), id, 'x', sourceOf(after))).toEqual({ status: 'FAILED', code: 'SOURCE_CHANGED' });
            expect((await stored(id)).rowsStored).toBe(DATASET_BATCH_ROWS);
        }
    });

    it('keeps its lease by time, over refused lines and over lines already stored', async () => {
        const lines = sales(DATASET_BATCH_ROWS * 3);
        const refused = lines.map((line): RefusedLine => ({ lineNo: line.lineNo, refusals: [{ columnNo: 1, fieldKey: 'quantity', code: 'NOT_A_NUMBER', cellText: 'x' }] }));
        const id = await queued(A);
        await expect(run(A, id, sourceOf(lines, { stopAt: DATASET_BATCH_ROWS * 2 }), 'x')).rejects.toThrow();

        // A source so slow that each batch takes longer than a renewal may wait.
        const real = Date.now.bind(Date);
        let ahead = 0;
        jest.spyOn(Date, 'now').mockImplementation(() => real() + ahead);
        const renewals = jest.spyOn(AuditDatasetRepository, 'renewLease');
        const slow = (given: readonly (CanonicalLine | RefusedLine)[]) => {
            const source = sourceOf([]);
            source.lines = async function* () {
                for (const [n, line] of given.entries()) {
                    if (n % DATASET_BATCH_ROWS === 10) ahead += 31_000;
                    yield line;
                }
            };
            return source;
        };
        expect(await loadDataset(ctxOf(A), id, 'x', slow(lines))).toEqual({ status: 'COMPLETE' });
        expect(renewals).toHaveBeenCalledTimes(3);
        renewals.mockClear();
        expect(await run(A, await queued(A), slow(refused))).toEqual({ status: 'REFUSED', code: 'HAS_REFUSED_ROWS' });
        expect(renewals).toHaveBeenCalledTimes(3);
    });

    /** When each written batch started, and which lines it was. */
    function watchWrites() {
        const writes: { at: number; from: number }[] = [];
        const { storeBatch } = AuditDatasetRepository;
        jest.spyOn(AuditDatasetRepository, 'storeBatch').mockImplementation((...args) => {
            writes.push({ at: performance.now(), from: args[4][0]!.lineNo });
            return storeBatch.apply(AuditDatasetRepository, args);
        });
        return writes;
    }

    it('is the same after a kill at any batch, stores no line twice, and keeps its pace before and after', async () => {
        const lines = sales(DATASET_BATCH_ROWS * 4 + 5);
        const hash = (await stored(await complete(A, lines))).contentHash;
        await clearDatasets();
        for (const killedAfter of [0, 1, 3, 4]) {
            const id = await queued(A);
            const writes = watchWrites();
            await expect(run(A, id, sourceOf(lines, { stopAt: DATASET_BATCH_ROWS * killedAfter }), 'x')).rejects.toThrow();
            expect(await salesRows(id)).toBe(DATASET_BATCH_ROWS * killedAfter);
            const resumedAt = performance.now();
            const before = writes.length;
            expect(await loadDataset(ctxOf(A), id, 'x', sourceOf(lines))).toEqual({ status: 'COMPLETE' });
            expect({ killedAfter, hash: (await stored(id)).contentHash, rows: await salesRows(id) }).toEqual({ killedAfter, hash, rows: lines.length });
            expect(writes.map(({ from }) => from)).toEqual([0, 1, 2, 3, 4].map((n) => n * DATASET_BATCH_ROWS + 2));
            for (const [first, second] of [writes.slice(0, before), writes.slice(before)].flatMap((run) => run.slice(1).map((w, i) => [run[i]!, w] as const))) {
                expect(second.at - first.at).toBeGreaterThanOrEqual(DATASET_BATCH_EVERY_MS);
            }
            // What is only compared again is not held to the pace: four batches would be a second.
            if (killedAfter === 4) expect(writes[before]!.at - resumedAt).toBeLessThan(DATASET_BATCH_EVERY_MS * 4);
            jest.restoreAllMocks();
            await clearDatasets();
        }
    });

    it('waits from the start of the last batch, and catches nothing up', async () => {
        const writes = watchWrites();
        const source = sourceOf(sales(DATASET_BATCH_ROWS * 4));
        const { lines } = source;
        source.lines = async function* () {
            for await (const line of lines()) {
                // A store that is slow once: two batches' worth of time is lost, and stays lost.
                if (source.passes === 2 && line.lineNo === DATASET_BATCH_ROWS * 2) await new Promise((resolve) => setTimeout(resolve, DATASET_BATCH_EVERY_MS * 3));
                yield line;
            }
        };
        expect(await run(A, await queued(A), source)).toEqual({ status: 'COMPLETE' });
        const gaps = writes.slice(1).map(({ at }, i) => at - writes[i]!.at);
        expect(gaps[0]).toBeGreaterThan(DATASET_BATCH_EVERY_MS * 2.5);
        for (const gap of gaps) expect(gap).toBeGreaterThanOrEqual(DATASET_BATCH_EVERY_MS);
    });

    it('is found out when a line is altered behind the triggers', async () => {
        const id = await complete(A, sales(5));
        await prisma.$transaction([
            prisma.$executeRaw`SET LOCAL session_replication_role = 'replica'`,
            prisma.$executeRaw`UPDATE "AuditDatasetSalesRow" SET "quantity" = "quantity" + 0.000001 WHERE "datasetId" = ${id} AND "lineNo" = 3`,
        ]);
        expect(await verifyDataset(ctxOf(A), id)).toEqual({ matches: false, rows: 5 });
    });

    it('works out a line’s value as Postgres does', async () => {
        const cases: Cells[] = [];
        for (const quantity of ['2.5', '-2.5', '0.000001', '-0.000001', '999999.999999', '0']) {
            for (const unitPrice of ['1.000001', '0.5', '0.499999', '0.000001', null]) {
                cases.push({ quantity, unitPrice, amount: unitPrice === null ? '-7.123456' : null, unitCost: unitPrice }, { quantity, unitPrice, amount: '12.5', costAmount: '-3' });
            }
        }
        const lines = cases.map((cells, n) => sale(n + 1, cells));
        const id = await complete(A, lines);
        const rows = await prisma.$queryRaw<Array<{ value: string | null; cost: string | null }>>`
            SELECT trim_scale(COALESCE("amount", round("quantity" * "unitPrice", 6)))::text AS "value",
                   trim_scale(COALESCE("costAmount", round("quantity" * "unitCost", 6)))::text AS "cost"
              FROM "AuditDatasetSalesRow" WHERE "datasetId" = ${id} ORDER BY "lineNo"`;
        const text = (v: ReturnType<typeof lineValue>) => v && fromMillionths(v.millionths);
        expect(rows).toEqual(
            cases.map((c) => ({
                value: text(lineValue(c.amount ?? null, c.quantity!, c.unitPrice ?? null)),
                cost: text(lineValue(c.costAmount ?? null, c.quantity!, c.unitCost ?? null)),
            })),
        );
        // The rounding edge is in there, both ways.
        expect(rows.map((r) => r.value)).toEqual(expect.arrayContaining(['0.000001', '-0.000001', '1.25', '-1.25']));
    });

    it.each<[DatasetKind, Cells[], object]>([
        ['STOCK_LIST', [{ itemCode: 'A', quantity: '3', unitCost: '2' }, { itemCode: 'B', quantity: '1' }], { totals: { quantity: '4', value: '6' }, valueDerivedRows: 1, valueMissingRows: 1, warnings: ['AMOUNTS_WORKED_OUT', 'VALUES_MISSING'], firstOn: null }],
        ['STOCK_MOVEMENTS', [{ itemCode: 'A', onDate: '2025-01-01', flow: 'OPENING', quantity: '100', amount: '50' }, { itemCode: 'A', onDate: '2025-02-01', flow: 'OUT', quantity: '-5', unitCost: '0.5' }], { totals: { quantity: '95', value: '47.5' }, firstOn: '2025-01-01', lastOn: '2025-02-01' }],
        ['PURCHASE_COSTS', [{ itemCode: 'A', onDate: '2025-01-01', unitCost: '4' }, { itemCode: 'A', onDate: '2025-01-02', quantity: '2', amount: '9' }], { totals: { quantity: '2', value: '9' }, valueMissingRows: 1 }],
        ['PRICE_LIST', [{ itemCode: 'A', unitPrice: '0' }, { itemCode: 'B', unitPrice: '0', validFrom: '2025-05-01' }], { totals: { quantity: null, value: null }, valueMissingRows: 0, warnings: ['ZERO_COLUMN:unitPrice'] }],
    ])('loads a %s into its own table', async (kind, cells, expected) => {
        const id = await complete(A, cells.map((c, n) => lineOf(kind, n + 2, c)), kind);
        expect(await getAuditDataset(ctxOf(A), id)).toMatchObject({ status: 'COMPLETE', ...expected });
        expect(await verifyDataset(ctxOf(A), id)).toEqual({ matches: true, rows: cells.length });
    });

    it('stores nothing when one line is bad, and says which, exactly', async () => {
        const lines: (CanonicalLine | RefusedLine)[] = sales(30);
        lines[9] = sale(10, { quantity: null });
        lines[19] = { lineNo: 21, refusals: [{ columnNo: 4, fieldKey: 'amount', code: 'NOT_A_NUMBER', cellText: 'x'.repeat(500) }, { columnNo: null, fieldKey: null, code: 'NOT_A_DATE', cellText: null }] };
        const id = await queued(A);
        expect(await run(A, id, sourceOf(lines, { seen: { leftOutAbove: 2 } }))).toEqual({ status: 'REFUSED', code: 'HAS_REFUSED_ROWS' });
        expect(await stored(id)).toMatchObject({ status: 'REFUSED', refusedRows: 2, rowsChecked: 30, fileRows: 32, rowsStored: 0, leaseHolder: null });
        expect(await salesRows(id)).toBe(0);
        const refusals = await prisma.auditDatasetRefusal.findMany({ where: { datasetId: id }, orderBy: { ordinal: 'asc' } });
        expect(refusals.map((r) => [r.lineNo, r.columnNo, r.fieldKey, r.refusalCode, r.cellText?.length ?? null])).toEqual([
            [11, null, 'quantity', 'VALUE_MISSING', null],
            [21, 4, 'amount', 'NOT_A_NUMBER', 200],
            [21, null, null, 'NOT_A_DATE', null],
        ]);
        await expect(reasonOf(listAuditDatasetLines(ctxOf(A), id, { after: 0 }))).resolves.toBe('DATASET_NOT_COMPLETE');
    });

    it('cuts a long list and keeps the count', async () => {
        const lines = Array.from({ length: 10_050 }, (_, n): RefusedLine => ({ lineNo: n + 2, refusals: [{ columnNo: 1, fieldKey: 'quantity', code: 'NOT_A_NUMBER', cellText: 'x' }] }));
        const id = await queued(A);
        await run(A, id, sourceOf(lines));
        expect(await stored(id)).toMatchObject({ refusedRows: 10_050 });
        expect(await prisma.auditDatasetRefusal.count({ where: { datasetId: id } })).toBe(10_000);
    });

    it('lists the first refused lines, whoever refused them', async () => {
        const tooLarge = sale(1, { quantity: '3800123456789', unitPrice: '12345' });
        const rest = Array.from({ length: 10_001 }, (_, n): RefusedLine => ({ lineNo: n + 3, refusals: [{ columnNo: 1, fieldKey: 'quantity', code: 'NOT_A_NUMBER', cellText: 'x' }] }));
        const id = await queued(A);
        await run(A, id, sourceOf([tooLarge, ...rest]));
        expect(await stored(id)).toMatchObject({ refusedRows: 10_002 });
        const first = await prisma.auditDatasetRefusal.findFirstOrThrow({ where: { datasetId: id }, orderBy: { ordinal: 'asc' } });
        expect(first).toMatchObject({ lineNo: 2, refusalCode: 'NUMBER_TOO_LARGE' });
        expect(await prisma.auditDatasetRefusal.count({ where: { datasetId: id } })).toBe(10_000);
    });

    it('refuses a cell with a NUL in it, which the list cannot hold', async () => {
        const id = await queued(A);
        expect(await run(A, id, sourceOf([sale(1, { itemName: 'a\u0000b' })]))).toEqual({ status: 'REFUSED', code: 'HAS_REFUSED_ROWS' });
        expect(await prisma.auditDatasetRefusal.findFirst({ where: { datasetId: id } })).toMatchObject({ refusalCode: 'TEXT_HAS_CONTROL_CHARACTERS', cellText: 'a\ufffdb' });
    });

    it.each<[string, CanonicalLine]>([
        ['one cell too many', { lineNo: 3, values: [...sale(2).values, 'EXTRA'] }],
        ['too few cells', { lineNo: 3, values: sale(2).values.slice(0, 5) }],
        ['text not in its one form', sale(2, { itemName: 'Кран \u0438\u0306' })],
        ['a code of spaces', sale(2, { itemCode: '   ' })],
    ])('takes no line with %s from a source', async (_what, bad) => {
        const id = await queued(A);
        await expect(run(A, id, sourceOf([sale(1), bad]))).rejects.toThrow(/A dataset import stopped \(SourceError\)/);
        expect(await salesRows(id)).toBe(0);
    });

    it('stores no column that was not mapped', async () => {
        const id = await queued(A, 'SALES_LINES', { presentColumns: ['itemCode', 'onDate', 'quantity', 'unitPrice'] });
        await expect(run(A, id, sourceOf([sale(1), sale(2, { itemName: 'Not asked for' })]))).rejects.toThrow(/A dataset import stopped/);
        expect(await salesRows(id)).toBe(0);
    });

    it('refuses a file with no lines, and the same data twice', async () => {
        expect(await run(A, await queued(A), sourceOf([]))).toEqual({ status: 'REFUSED', code: 'NO_ROWS' });
        await complete(A, sales(4));
        expect(await run(A, await queued(A), sourceOf(sales(4)))).toEqual({ status: 'REFUSED', code: 'SAME_AS_EXISTING' });
    });

    it('fails when the same data was sealed while it was loading, and clears its lines', async () => {
        const late = await queued(A);
        await expect(run(A, late, sourceOf(sales(DATASET_BATCH_ROWS + 1), { stopAt: DATASET_BATCH_ROWS }), 'late')).rejects.toThrow();
        await complete(A, sales(DATASET_BATCH_ROWS + 1));
        expect(await loadDataset(ctxOf(A), late, 'late', sourceOf(sales(DATASET_BATCH_ROWS + 1)))).toEqual({ status: 'FAILED', code: 'SAME_AS_EXISTING' });
        expect(await salesRows(late)).toBe(0);
        expect((await stored(late)).rowsClearedAt).not.toBeNull();
    });

    it('says when the same file is already there for days that meet', async () => {
        const sourceFileSha256 = 'b'.repeat(64);
        await complete(A, sales(4), 'SALES_LINES', { sourceFileSha256 });
        const wider = await complete(A, sales(4), 'SALES_LINES', { sourceFileSha256, periodEnd: new Date('2026-01-31') });
        expect((await stored(wider)).warnings).toContain('SAME_FILE_ALREADY_IMPORTED');
        const later = await complete(A, [sale(1, { onDate: '2025-12-01' })], 'SALES_LINES', { sourceFileSha256 });
        expect((await stored(later)).warnings).not.toContain('SAME_FILE_ALREADY_IMPORTED');
    });

    it('fails when the source changed between the passes, and leaves no line', async () => {
        const lasts = [
            sale(10, { quantity: '99' }),
            // What the table itself would refuse, quoting the whole line in its error.
            sale(10, { itemCode: null, itemName: 'SECRET-ITEM' }), sale(10, { quantity: '1234567890123456789' }),
            // What no source may give.
            sale(10, { productGroup: 'Not mapped' }), { ...sale(10), values: [...sale(10).values, 'EXTRA'] }, { ...sale(10), lineNo: 3 },
        ];
        for (const second of [...lasts.map((last) => [...sales(9), last]), sales(9), sales(11)]) {
            const id = await queued(A);
            let pass = 0;
            const source = sourceOf([]);
            source.lines = async function* () {
                yield* pass++ === 0 ? sales(10) : second;
            };
            expect(await run(A, id, source)).toEqual({ status: 'FAILED', code: 'SOURCE_CHANGED' });
            expect(await salesRows(id)).toBe(0);
        }
    });

    it('fails when the table does not hold what was checked, or the audit ended', async () => {
        const lines = sales(DATASET_BATCH_ROWS + 1);
        const id = await queued(A);
        await expect(run(A, id, sourceOf(lines, { stopAt: DATASET_BATCH_ROWS }), 'x')).rejects.toThrow();
        await prisma.$executeRaw`DELETE FROM "AuditDatasetSalesRow" WHERE "datasetId" = ${id} AND "lineNo" = 5`;
        expect(await loadDataset(ctxOf(A), id, 'x', sourceOf(lines))).toEqual({ status: 'FAILED', code: 'DOES_NOT_ADD_UP' });

        const closed = await queued(A);
        await prisma.audit.update({ where: { id: place[A]!.audit }, data: { status: 'COMPLETED' } });
        expect(await run(A, closed, sourceOf(sales(3)))).toEqual({ status: 'FAILED', code: 'AUDIT_CLOSED' });
        expect(await salesRows(closed)).toBe(0);
    });

    it('lets no line in between adding up and the seal', async () => {
        const id = await queued(A);
        const real = AuditDatasetRepository.totalsStored;
        let late: Promise<string> | undefined;
        jest.spyOn(AuditDatasetRepository, 'totalsStored').mockImplementationOnce(async (...args) => {
            const totals = await real(...args);
            late = asApp(A, insertSale(A, id, 99)).then(() => 'added', (err: Error) => err.message);
            await new Promise((resolve) => setTimeout(resolve, 500));
            return totals;
        });
        expect(await run(A, id, sourceOf(sales(3)))).toEqual({ status: 'COMPLETE' });
        expect(await late).toMatch(/AUDIT_DATASET_NOT_OPEN/);
        expect(await verifyDataset(ctxOf(A), id)).toEqual({ matches: true, rows: 3 });
    });

    it('clears a dataset the statistics do not know yet, without reading it whole at every step', async () => {
        const LINES = 60_000;
        const filled = async () => {
            const id = await queued(A);
            await prisma.auditDataset.update({ where: { id }, data: { status: 'CHECKING' } });
            await prisma.auditDataset.update({ where: { id }, data: { status: 'LOADING', rowsTotal: LINES, fileRows: LINES, checkedHash: 'h' } });
            await prisma.$executeRaw`
                INSERT INTO "AuditDatasetSalesRow" ("tenantId", "datasetId", "lineNo", "itemCode", "onDate", "quantity")
                SELECT ${A}, ${id}, n, 'A-' || n % 50, date '2025-01-01' + n % 365, 1 FROM generate_series(1, ${LINES}::int) n`;
            await prisma.auditDataset.update({ where: { id }, data: { status: 'FAILED', failureCode: 'DOES_NOT_ADD_UP', endedAt: new Date() } });
            return id;
        };
        await filled();
        await prisma.$executeRaw`ANALYZE "AuditDatasetSalesRow"`;
        const id = await filled();
        const read = await prisma.$transaction(
            async (tx) => {
                const readSoFar = async () => {
                    const [seen] = await tx.$queryRaw<Array<{ lines: number }>>`
                        SELECT (seq_tup_read + idx_tup_fetch)::int AS "lines" FROM pg_stat_xact_user_tables WHERE relname = 'AuditDatasetSalesRow'`;
                    return seen!.lines;
                };
                // Which index wins hangs on how tall each happens to be. This one always does, unless the order rules it out.
                await tx.$executeRaw`CREATE INDEX "shorter_than_the_key" ON "AuditDatasetSalesRow" ("datasetId")`;
                const before = await readSoFar();
                for (let after: number | null = 0; after !== null; ) after = await AuditDatasetRepository.clearNextLines(tx as never, { tenantId: A }, { id, kind: 'SALES_LINES' }, after);
                const lines = (await readSoFar()) - before;
                await tx.$executeRaw`DROP INDEX "shorter_than_the_key"`;
                return lines;
            },
            { timeout: 60_000 },
        );
        expect(await salesRows(id)).toBe(0);
        expect(read).toBeGreaterThanOrEqual(LINES);
        // Each line twice: to choose it and to delete it. Six steps that each read the whole would be over four times.
        expect(read).toBeLessThan(LINES * 2.2);
    });

    it('stops without a word when it lost its lease or was cancelled', async () => {
        const id = await queued(A);
        await hold(A, id, 'mine');
        expect(await loadDataset(ctxOf(A), id, 'another', sourceOf(sales(3)))).toEqual({ status: 'STOPPED' });
        const source = sourceOf([]);
        let pass = 0;
        source.lines = async function* () {
            const lines = sales(DATASET_BATCH_ROWS * 2);
            const last = pass++ === 0 ? null : lines[DATASET_BATCH_ROWS + 5];
            for (const line of lines) {
                if (line === last) await prisma.auditDataset.update({ where: { id }, data: { status: 'CANCELLED', cancelledByUserId: person, endedAt: new Date(), leaseHolder: null, leaseExpiresAt: null } });
                yield line;
            }
        };
        expect(await loadDataset(ctxOf(A), id, 'mine', source)).toEqual({ status: 'STOPPED' });
        expect(await salesRows(id)).toBe(DATASET_BATCH_ROWS);
        expect(await clearDatasetLines(A, { id, kind: 'SALES_LINES' })).toBe(true);
        expect(await salesRows(id)).toBe(0);
    });

    /** Something that happens when pass `pass` comes to line `n`. */
    function meanwhile(lines: readonly CanonicalLine[], pass: number, n: number, what: () => unknown): DatasetSource {
        const source = sourceOf(lines);
        const read = source.lines;
        source.lines = async function* () {
            for await (const line of read()) {
                if (source.passes === pass && line.lineNo === n) await what();
                yield line;
            }
        };
        return source;
    }

    it.each([['the check', 1, 0], ['the load', 2, DATASET_BATCH_ROWS * 2]])('stops in %s at the quiet hours and when the worker is replaced, and goes on from there', async (_step, pass, kept) => {
        const lines = sales(DATASET_BATCH_ROWS * 4);
        const at = DATASET_BATCH_ROWS + 10;
        const morning = new Date('2030-01-02T05:30:00Z');
        for (const [begin, until] of [[() => (machine.quietUntil = morning), morning], [() => (machine.stopping = true), expect.any(Date)]] as const) {
            const id = await queued(A);
            await hold(A, id, 'x');
            expect(await loadDataset(ctxOf(A), id, 'x', meanwhile(lines, pass, at, begin))).toEqual({ status: 'PAUSED', until });
            expect(await stored(id)).toMatchObject({ status: pass === 1 ? 'CHECKING' : 'LOADING', rowsStored: kept, restarts: 0, failureCode: null });
            resetMachine();
            expect(await loadDataset(ctxOf(A), id, 'x', sourceOf(lines))).toEqual({ status: 'COMPLETE' });
            expect(await salesRows(id)).toBe(lines.length);
            await clearDatasets();
        }
    });

    it('is refused when the workspace would hold more than it may, with what it holds, and stores nothing', async () => {
        const full = await complete(A, sales(1));
        const holds = (rowsStored: number) => prisma.$transaction([
            prisma.$executeRaw`SET LOCAL session_replication_role = 'replica'`,
            prisma.$executeRaw`UPDATE "AuditDataset" SET "rowsStored" = ${rowsStored}, "rowsTotal" = ${rowsStored}, "fileRows" = ${rowsStored} WHERE id = ${full}`,
        ]);
        await holds(WORKSPACE_LINES_MAX - 2);
        const id = await queued(A);
        expect(await run(A, id, sourceOf(sales(3)))).toEqual({ status: 'FAILED', code: 'WORKSPACE_FULL' });
        expect(await stored(id)).toMatchObject({ failureCode: `WORKSPACE_FULL:${WORKSPACE_LINES_MAX - 2}`, rowsTotal: 3, rowsStored: 0, rowsClearedAt: expect.any(Date) });
        expect(await getAuditDataset(ctxOf(A), id)).toMatchObject({ failureCode: 'WORKSPACE_FULL', rowsHeld: WORKSPACE_LINES_MAX - 2, rowsTotal: 3 });
        // One that goes on does not count what it stored itself twice: that is among the rows of its file.
        await holds(WORKSPACE_LINES_MAX - DATASET_BATCH_ROWS - 2);
        const [goesOn, lines] = [await queued(A), sales(DATASET_BATCH_ROWS + 2)];
        await expect(run(A, goesOn, sourceOf(lines, { stopAt: DATASET_BATCH_ROWS }), 'x')).rejects.toThrow();
        await holds(WORKSPACE_LINES_MAX - DATASET_BATCH_ROWS - 1);
        expect(await loadDataset(ctxOf(A), goesOn, 'x', sourceOf(lines))).toEqual({ status: 'FAILED', code: 'WORKSPACE_FULL' });
        expect(await getAuditDataset(ctxOf(A), goesOn)).toMatchObject({ rowsHeld: WORKSPACE_LINES_MAX - DATASET_BATCH_ROWS - 1, rowsTotal: lines.length });
        await holds(WORKSPACE_LINES_MAX - 2);
        // The last one that fits does, and another workspace's lines are not counted.
        expect(await run(A, await queued(A), sourceOf(sales(2)))).toEqual({ status: 'COMPLETE' });
        expect(await run(B, await queued(B), sourceOf(sales(3)))).toEqual({ status: 'COMPLETE' });
    });

    it('is refused when it would leave the disk too little, also when it goes on, and tells whoever runs the product', async () => {
        const logged = jest.spyOn(logger, 'error').mockImplementation(() => undefined);
        const counted = jest.spyOn(metrics, 'recordDatasetWorkFailed');
        const lines = sales(DATASET_BATCH_ROWS * 2);
        const needed = 10 * 1024 ** 3 + lines.length * DATASET_DISK_BYTES_PER_LINE;
        machine.freeBytes = needed - 1;
        expect(await run(A, await queued(A), sourceOf(lines))).toEqual({ status: 'FAILED', code: 'NO_DISK_ROOM' });
        expect(counted).toHaveBeenCalledWith({ work: 'import', code: 'NO_DISK_ROOM' });
        expect(logged).toHaveBeenCalledWith(expect.stringContaining('too little free disk'), expect.objectContaining({ component: 'audit-datasets.disk', freeBytes: needed - 1 }));
        machine.freeBytes = needed;
        const id = await queued(A);
        await expect(run(A, id, sourceOf(lines, { stopAt: DATASET_BATCH_ROWS }), 'x')).rejects.toThrow();
        machine.freeBytes = 0;
        expect(await loadDataset(ctxOf(A), id, 'x', sourceOf(lines))).toEqual({ status: 'FAILED', code: 'NO_DISK_ROOM' });
        expect(await salesRows(id)).toBe(0);
    });

    it('writes a few audit rows and no client value, in the trail or an error', async () => {
        await deleteAuditRowsForTenants(prisma, [A]);
        await complete(A, [...sales(DATASET_BATCH_ROWS * 3), sale(DATASET_BATCH_ROWS * 3 + 1, { itemCode: 'SECRET-CODE', itemName: 'Secret item' })]);
        const trail = await prisma.auditLog.findMany({ where: { tenantId: A } });
        expect(trail.length).toBeGreaterThan(0);
        expect(trail.length).toBeLessThan(10);
        expect(trail.map((r) => r.action)).toContain('AUDIT_DATASET_SEALED');
        const written = JSON.stringify(trail);
        for (const value of ['SECRET-CODE', 'Secret item', 'A-1"', 'sales.csv', 'Sales lines, 2025']) expect(written).not.toContain(value);

        // An import that was refused, and one that failed.
        await run(A, await queued(A), sourceOf([sale(1, { quantity: 'SECRET-CELL' }), { lineNo: 3, refusals: [{ columnNo: 2, fieldKey: 'amount', code: 'NOT_A_NUMBER', cellText: 'SECRET-TEXT' }] }]));
        await prisma.audit.update({ where: { id: place[A]!.audit }, data: { status: 'COMPLETED' } });
        await run(A, await queued(A), sourceOf([sale(1, { itemCode: 'SECRET-CODE' })]));
        const ended = await prisma.auditLog.findMany({ where: { tenantId: A } });
        expect(ended.map((r) => r.action)).toEqual(expect.arrayContaining(['AUDIT_DATASET_REFUSED', 'AUDIT_DATASET_FAILED']));
        expect(JSON.stringify(ended)).not.toMatch(/SECRET|sales\.csv|Sales lines/);

        const id = await queued(A);
        const source = sourceOf([]);
        source.lines = async function* () {
            yield sale(1, { itemCode: 'SECRET-CODE' });
            throw new Error('duplicate key: SECRET-CODE');
        };
        const err = await run(A, id, source).catch((e: Error) => e);
        expect(String(err)).toMatch(/A dataset import stopped \(Error\)/);
        expect(JSON.stringify(err, Object.getOwnPropertyNames(err))).not.toContain('SECRET');
    });

    it('says in the slow-query log that an insert was slow, and none of its cells', async () => {
        const warned = jest.spyOn(logger, 'warn');
        const id = await queued(A);
        await prisma.$transaction(async (tx) => {
            // The insert waits for this lock, so it is slow.
            await tx.$executeRaw`LOCK TABLE "AuditDatasetSalesRow" IN SHARE MODE`;
            void run(A, id, sourceOf([sale(1, { itemCode: 'SECRET-CODE', itemName: 'SECRET-ITEM' })])).catch(() => undefined);
            await tx.$executeRaw`SELECT pg_sleep(1.5)`;
        });
        for (let i = 0; i < 100 && (await stored(id)).status !== 'COMPLETE'; i++) await new Promise((resolve) => setTimeout(resolve, 50));
        const slow = warned.mock.calls.filter(([said]) => said === 'slow query').map((call) => JSON.stringify(call));
        expect(slow.some((said) => said.includes('INSERT INTO') && said.includes('AuditDatasetSalesRow'))).toBe(true);
        expect(JSON.stringify(warned.mock.calls)).not.toContain('SECRET');
    });
});

// ─── Who ───

describe('who may read and delete it', () => {
    const acts = (ctx: RequestContext, id: string, auditId: string): Record<string, () => Promise<unknown>> => ({
        list: () => listAuditDatasets(ctx, { auditId }),
        detail: () => getAuditDataset(ctx, id),
        lines: () => listAuditDatasetLines(ctx, id, { after: 0 }),
        remove: () => deleteAuditDataset(ctx, id),
    });

    it('shows another workspace nothing, and lets it delete nothing', async () => {
        const id = await complete(A, sales(3));
        const theirs = acts(ctxOf(B), id, place[A]!.audit);
        await expect(theirs.list()).resolves.toEqual({ datasets: [], nextCursor: null });
        for (const act of ['detail', 'lines', 'remove']) await expect(reasonOf(theirs[act]!())).resolves.toBe(404);
        // The rows themselves, under the other workspace's session.
        const seen = await runInTenantContext(ctxOf(B), async (db) => [
            await db.auditDataset.count(), await db.auditDatasetSalesRow.count(), await db.auditDatasetStockRow.count(), await db.auditDatasetMovementRow.count(),
            await db.auditDatasetCostRow.count(), await db.auditDatasetPriceRow.count(), await db.auditDatasetRefusal.count(), await db.auditDatasetMapping.count(),
        ]);
        expect(seen).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);
        expect(await salesRows(id)).toBe(3);
        await expect(acts(ctxOf(A), id, place[A]!.audit).list()).resolves.toMatchObject({ datasets: [{ id, label: 'Sales lines, 2025' }] });
    });

    it('keeps every kind, a refusal and a saved mapping to its workspace', async () => {
        const kinds: Array<[DatasetKind, Cells]> = [
            ['STOCK_LIST', { itemCode: 'A', quantity: '1', unitCost: '1' }],
            ['STOCK_MOVEMENTS', { itemCode: 'A', onDate: '2025-01-01', flow: 'IN', quantity: '1', amount: '1' }],
            ['PURCHASE_COSTS', { itemCode: 'A', onDate: '2025-01-01', unitCost: '1' }],
            ['PRICE_LIST', { itemCode: 'A', unitPrice: '1' }],
        ];
        for (const [kind, cells] of kinds) await complete(A, [lineOf(kind, 2, cells)], kind);
        await run(A, await queued(A), sourceOf([sale(1, { quantity: null })]));
        await runInTenantContext(ctxOf(A), (db) =>
            db.auditDatasetMapping.create({ data: { tenantId: A, datasetKind: 'PRICE_LIST', headerKey: RUN, headers: ['Код'], readingJson: {}, mappingJson: {}, savedByUserId: person } }),
        );
        const countFor = (tenantId: string) =>
            runInTenantContext(ctxOf(tenantId), async (db) => [
                await db.auditDatasetStockRow.count(), await db.auditDatasetMovementRow.count(), await db.auditDatasetCostRow.count(),
                await db.auditDatasetPriceRow.count(), await db.auditDatasetRefusal.count(), await db.auditDatasetMapping.count(),
            ]);
        expect(await countFor(A)).toEqual([1, 1, 1, 1, 1, 1]);
        expect(await countFor(B)).toEqual([0, 0, 0, 0, 0, 0]);
        await expect(
            runInTenantContext(ctxOf(B), (db) => db.auditDatasetMapping.create({ data: { tenantId: A, datasetKind: 'PRICE_LIST', headerKey: 'x', headers: [], readingJson: {}, mappingJson: {}, savedByUserId: person } })),
        ).rejects.toThrow();
        // The client's headers are not in the trail (EXCLUDED_MODELS).
        expect(await prisma.auditLog.count({ where: { tenantId: A, entity: 'AuditDatasetMapping' } })).toBe(0);
    });

    it('is refused in Inflect Compliance, with an organization and without', async () => {
        for (const tenantId of [COMPLIANCE, ALONE]) {
            for (const [name, act] of Object.entries(acts(ctxOf(tenantId), 'any', place[tenantId]!.audit))) {
                expect([tenantId, name, await reasonOf(act())]).toEqual([tenantId, name, 'NOT_IN_EDITION']);
            }
        }
    });

    it('is a person’s alone, and never a Client’s or an External auditor’s', async () => {
        const id = await complete(A, sales(3));
        const callers: Record<string, [RequestContext, string]> = {
            key: [ctxOf(A, Role.ADMIN, { apiKeyId: 'key' }), 'NOT_A_PERSON'],
            agent: [ctxOf(A, Role.ADMIN, { agentId: 'agent' }), 'NOT_A_PERSON'],
            job: [ctxOf(A, Role.ADMIN, { actorType: 'JOB' }), 'NOT_A_PERSON'],
            client: [ctxOf(A, Role.CLIENT, { client: { level: 'MANAGER' } }), 'NO_AUDIT_VIEW'],
            external: [ctxOf(A, Role.EXTERNAL_AUDITOR), 'NO_AUDIT_VIEW'],
        };
        for (const [who, [ctx, reason]] of Object.entries(callers)) {
            for (const [name, act] of Object.entries(acts(ctx, id, place[A]!.audit))) expect([who, name, await reasonOf(act())]).toEqual([who, name, reason]);
        }
        expect((await stored(id)).status).toBe('COMPLETE');
    });

    it('lets a manager delete a complete dataset, and records a refusal of anybody else', async () => {
        const id = await complete(A, sales(DATASET_BATCH_ROWS + 5));
        await deleteAuditRowsForTenants(prisma, [A]);
        await expect(reasonOf(deleteAuditDataset(ctxOf(A, Role.AUDITOR), id))).resolves.toBe('NOT_AUDIT_MANAGER');
        await expect(reasonOf(deleteAuditDataset(ctxOf(A, Role.READER), id))).resolves.toBe('NOT_FIELDWORK');
        expect(await prisma.auditLog.count({ where: { tenantId: A, action: 'AUTHZ_DENIED', entityId: id } })).toBe(2);

        await expect(deleteAuditDataset(ctxOf(A), id)).resolves.toEqual({ deleted: true, linesCleared: true });
        expect(await salesRows(id)).toBe(0);
        const row = await stored(id);
        expect(row).toMatchObject({ status: 'DELETED', deletedByUserId: person, rowsStored: DATASET_BATCH_ROWS + 5 });
        expect(row.contentHash).not.toBeNull();
        expect(row.rowsClearedAt).not.toBeNull();
        expect(await prisma.auditLog.count({ where: { tenantId: A, action: 'AUDIT_DATASET_DELETED', entityId: id } })).toBe(1);
        // Its name and figures stay on the page, its lines do not; asking again changes nothing.
        await expect(getAuditDataset(ctxOf(A), id)).resolves.toMatchObject({ status: 'DELETED', deletedBy: { name: 'The Importer' } });
        await expect(reasonOf(listAuditDatasetLines(ctxOf(A), id, { after: 0 }))).resolves.toBe('DATASET_NOT_COMPLETE');
        await expect(deleteAuditDataset(ctxOf(A), id)).resolves.toEqual({ deleted: true, linesCleared: true });
        // The same data may be imported again.
        await complete(A, sales(DATASET_BATCH_ROWS + 5));
    });

    it('is deleted of a cancelled audit, not of a completed one, and not while it runs', async () => {
        const [first, second] = [await complete(A, sales(2)), await complete(A, sales(3))];
        const setAudit = (status: 'COMPLETED' | 'CANCELLED') => prisma.audit.update({ where: { id: place[A]!.audit }, data: { status } });
        await setAudit('COMPLETED');
        await expect(reasonOf(deleteAuditDataset(ctxOf(A), first))).resolves.toBe('AUDIT_COMPLETED_READ_ONLY');
        await setAudit('CANCELLED');
        await expect(deleteAuditDataset(ctxOf(A), second)).resolves.toMatchObject({ deleted: true });
        const running = await queued(A);
        await expect(reasonOf(deleteAuditDataset(ctxOf(A), running))).resolves.toBe('DATASET_IS_RUNNING');
        expect(RUNNING_DATASET_STATUSES).toContain((await stored(running)).status);
    });

    it('lets staff remove an attempt, with its list of refused lines', async () => {
        const id = await queued(A);
        await run(A, id, sourceOf([sale(1, { quantity: null })]));
        await expect(deleteAuditDataset(ctxOf(A, Role.AUDITOR), id)).resolves.toEqual({ deleted: true, linesCleared: true });
        expect(await prisma.auditDatasetRefusal.count({ where: { datasetId: id } })).toBe(0);
    });

    it('pages the list and the lines', async () => {
        const id = await complete(A, sales(120));
        const pages: number[][] = [];
        for (let after: number | null = 0; after !== null; ) {
            const page: Awaited<ReturnType<typeof listAuditDatasetLines>> = await listAuditDatasetLines(ctxOf(A), id, { after });
            pages.push(page.lines.map((l) => l.lineNo));
            after = page.nextAfter;
        }
        expect(pages.map((p) => p.length)).toEqual([50, 50, 20]);
        expect(pages.flat()).toEqual(Array.from({ length: 120 }, (_, n) => n + 2));

        for (let i = 0; i < 51; i++) await queued(A);
        const first = await listAuditDatasets(ctxOf(A), { auditId: place[A]!.audit });
        const rest = await listAuditDatasets(ctxOf(A), { auditId: place[A]!.audit, cursor: first.nextCursor! });
        expect([first.datasets.length, rest.datasets.length, rest.nextCursor]).toEqual([50, 2, null]);
        expect(rest.datasets.map((d) => d.id)).toContain(id);
    });

    it('never clears a complete dataset, whoever asks', async () => {
        const id = await complete(A, sales(3));
        expect(await clearDatasetLines(A, { id, kind: 'SALES_LINES' })).toBe(false);
        expect(await salesRows(id)).toBe(3);
    });
});

// ─── The end ───

describe('the end of an audit and of a workspace', () => {
    const left = async (tenantId: string) => [
        await prisma.auditDataset.count({ where: { tenantId } }),
        await prisma.auditDatasetSalesRow.count({ where: { tenantId } }),
        await prisma.auditDatasetRefusal.count({ where: { tenantId } }),
        await prisma.auditDatasetMapping.count({ where: { tenantId } }),
    ];

    async function filled(tenantId: string) {
        await complete(tenantId, sales(5));
        await run(tenantId, await queued(tenantId), sourceOf([sale(1, { quantity: null })]));
    }

    it('takes everything with the audit, in one statement', async () => {
        const at = await makeAudit(B);
        const before = place[B]!;
        place[B] = at;
        await filled(B);
        await prisma.audit.delete({ where: { id: at.audit } });
        expect(await left(B)).toEqual([0, 0, 0, 0]);
        place[B] = before;
    });

    it('does not let the client’s item go from under it', async () => {
        await complete(A, sales(2));
        await expect(prisma.auditEvidenceRequestClientItem.delete({ where: { id: place[A]!.item } })).rejects.toThrow();
    });

    it('leaves nothing when the workspace is purged', async () => {
        await filled(PURGED);
        await prisma.auditDatasetMapping.create({ data: { tenantId: PURGED, datasetKind: 'PRICE_LIST', headerKey: 'x', headers: [], readingJson: {}, mappingJson: {}, savedByUserId: person } });
        expect((await left(PURGED)).every((n) => n > 0)).toBe(true);
        await prisma.tenant.update({ where: { id: PURGED }, data: { deletedAt: new Date('2025-01-01') } });
        await purgeSoftDeletedTenants({ tenantId: PURGED });
        expect(await left(PURGED)).toEqual([0, 0, 0, 0]);
    });
});
