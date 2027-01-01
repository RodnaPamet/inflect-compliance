/**
 * THE ONLY WRITER of the client data an audit firm imports (Infleqt Audit 6a):
 * `AuditDataset`, the five line tables, `AuditDatasetRefusal` and
 * `AuditDatasetMapping` (`tests/guards/audit-dataset-single-write-seam.test.ts`).
 * The summaries are `AuditDatasetSummaryRepository`'s.
 *
 * WHICH WRITES ARE RAW SQL, AND WHY. The audit extension writes a row, on its
 * own connection under the workspace's lock, for every delegate write. So the
 * lines, the cursor and the lease are raw SQL, and a change of state goes
 * through the delegate, once each.
 *
 * LINES GO IN AS ARRAY LITERALS BUILT HERE. JavaScript arrays cost 1.8 times
 * the processor time and held the event loop for up to 0.4 seconds. The table
 * and column names are the specification's, never a caller's.
 *
 * EVERY WRITE OF AN IMPORT NAMES ITS HOLDER, and returns whether it landed: a run
 * that lost its lease, or whose dataset was cancelled, writes nothing more.
 */
import { Prisma } from '@prisma/client';
import type { PrismaTx } from '@/lib/db-context';
import { DATASETS_PER_AUDIT, DATASET_CLEAR_STEP, DATASET_LEASE_MS, DATASET_MAPPINGS_KEPT, REFUSAL_GROUPS_SHOWN } from '@/lib/audit-datasets/limits';
import { DATASET_KIND_SPECS, columnArrayType, columnTypeOf, valueSql, type DatasetKind } from '@/lib/audit-datasets/kinds';
import { CLEARED_DATASET_STATUSES, RUNNING_DATASET_STATUSES } from '@/lib/audit-datasets/statuses';
import type { DatasetWarning, RowRefusalCode } from '@/lib/audit-datasets/refusals';
import type { RequestContext } from '../types';

type Ctx = Pick<RequestContext, 'tenantId'>;
const raw = Prisma.raw;

/** A line of the client's file, its kind's columns in order. */
export interface CanonicalLine {
    lineNo: number;
    values: readonly (string | null)[];
}

/** What the check worked out, and what the seal finds in the table. Canonical text; null where nothing was summed. */
export interface DatasetTotals {
    rows: number;
    firstOn: string | null;
    lastOn: string | null;
    quantityTotal: string | null;
    amountTotal: string | null;
    costAmountTotal: string | null;
    valueTotal: string | null;
    costValueTotal: string | null;
    valueDerivedRows: number;
    valueMissingRows: number;
    costDerivedRows: number;
    costMissingRows: number;
}

export interface CheckedDataset {
    totals: DatasetTotals;
    checkedHash: string;
    leftOutAbove: number;
    leftOutBelow: number;
    leftOutOfPeriod: number;
    blankCells: Record<string, number>;
    roundedCells: Record<string, number>;
    warnings: DatasetWarning[];
}

export interface ListedRefusal {
    lineNo: number;
    columnNo: number | null;
    fieldKey: string | null;
    refusalCode: RowRefusalCode;
    cellText: string | null;
}

/** A dataset whose job is waiting, running or lost. */
export interface WaitingDataset {
    id: string;
    tenantId: string;
    createdAt: Date;
}

/** What an import reads of its own dataset. */
export const DATASET_IMPORT_SELECT = {
    id: true,
    auditId: true,
    requestId: true,
    sourceItemId: true,
    datasetKind: true,
    status: true,
    leaseHolder: true,
    sheetName: true,
    readingJson: true,
    mappingJson: true,
    createdByUserId: true,
    startedAt: true,
    presentColumns: true,
    currency: true,
    vatBasis: true,
    periodStart: true,
    periodEnd: true,
    sourceFileBytes: true,
    sourceFileSha256: true,
    warnings: true,
    rowsTotal: true,
    rowsStored: true,
    chainHash: true,
    checkedHash: true,
    contentHash: true,
    firstOn: true,
    lastOn: true,
    quantityTotal: true,
    amountTotal: true,
    costAmountTotal: true,
    valueTotal: true,
    costValueTotal: true,
    valueDerivedRows: true,
    valueMissingRows: true,
    costDerivedRows: true,
    costMissingRows: true,
    linesRemovedAt: true,
} as const satisfies Prisma.AuditDatasetSelect;
export type ImportedDataset = Prisma.AuditDatasetGetPayload<{ select: typeof DATASET_IMPORT_SELECT }>;

/** What the pages read of one: never the holder of its import, nor how its file was read. */
export const DATASET_VIEW_SELECT = {
    id: true,
    auditId: true,
    requestId: true,
    sourceItemId: true,
    datasetKind: true,
    label: true,
    status: true,
    sourceFileName: true,
    sourceFileBytes: true,
    sourceFileSha256: true,
    sourceFileKind: true,
    sheetName: true,
    presentColumns: true,
    blankCells: true,
    roundedCells: true,
    fileRows: true,
    leftOutAbove: true,
    leftOutBelow: true,
    leftOutOfPeriod: true,
    currency: true,
    vatBasis: true,
    periodStart: true,
    periodEnd: true,
    rowsChecked: true,
    rowsTotal: true,
    rowsStored: true,
    refusedRows: true,
    contentHash: true,
    firstOn: true,
    lastOn: true,
    quantityTotal: true,
    amountTotal: true,
    costAmountTotal: true,
    valueTotal: true,
    costValueTotal: true,
    valueDerivedRows: true,
    valueMissingRows: true,
    costDerivedRows: true,
    costMissingRows: true,
    warnings: true,
    failureCode: true,
    leaseExpiresAt: true,
    nextTryAt: true,
    createdByUserId: true,
    cancelledByUserId: true,
    deletedByUserId: true,
    createdAt: true,
    startedAt: true,
    sealedAt: true,
    endedAt: true,
    deletedAt: true,
    rowsClearedAt: true,
    linesRemovedAt: true,
    linesRemovedByUserId: true,
    summaryStatus: true,
    summaryFailure: true,
    summarisedAt: true,
    summaryTries: true,
    summaryCutOffs: true,
} as const satisfies Prisma.AuditDatasetSelect;
export type ViewedDataset = Prisma.AuditDatasetGetPayload<{ select: typeof DATASET_VIEW_SELECT }>;

/** What the auditor stated of one, for another try at it. */
export const DATASET_CHOICES_SELECT = {
    failureCode: true,
    auditId: true,
    sourceItemId: true,
    datasetKind: true,
    label: true,
    currency: true,
    vatBasis: true,
    periodStart: true,
    periodEnd: true,
    readingJson: true,
    mappingJson: true,
    sheetName: true,
} as const satisfies Prisma.AuditDatasetSelect;

const MAPPING_SELECT = {
    datasetKind: true,
    headerKey: true,
    readingJson: true,
    mappingJson: true,
    currency: true,
    vatBasis: true,
} as const satisfies Prisma.AuditDatasetMappingSelect;
export type SavedMapping = Prisma.AuditDatasetMappingGetPayload<{ select: typeof MAPPING_SELECT }>;

const REFUSAL_SELECT = { ordinal: true, lineNo: true, columnNo: true, fieldKey: true, refusalCode: true, cellText: true } as const satisfies Prisma.AuditDatasetRefusalSelect;
export type StoredRefusal = Prisma.AuditDatasetRefusalGetPayload<{ select: typeof REFUSAL_SELECT }>;

/** A Postgres text array literal: every value quoted, a blank as a bare NULL. */
export function arrayLiteral(values: readonly (string | null)[]): string {
    return `{${values.map((value) => (value === null ? 'NULL' : `"${value.replace(/[\\"]/g, '\\$&')}"`)).join()}}`;
}

const turnOfTheEventLoop = () => new Promise<void>((resolve) => setImmediate(resolve));

/** Whose lines may be deleted: an ended dataset's, and those a person removed from a completed audit. */
const LINES_ARE_OVER = raw(`("status" IN (${CLEARED_DATASET_STATUSES.map((status) => `'${status}'`).join(', ')}) OR ("status" = 'COMPLETE' AND "linesRemovedAt" IS NOT NULL))`);

function tableOf(kind: DatasetKind): Prisma.Sql {
    return raw(`"${DATASET_KIND_SPECS[kind].table}"`);
}

export class AuditDatasetRepository {
    // ─── Reads ───

    /** The attempts and datasets of a live audit, newest first. A removed attempt is gone from it; a deleted dataset is not. */
    static async list(db: PrismaTx, ctx: Ctx, auditId: string, options: { cursor?: string; take: number }): Promise<ViewedDataset[]> {
        return db.auditDataset.findMany({
            where: { tenantId: ctx.tenantId, auditId, audit: { deletedAt: null }, NOT: { status: 'DELETED', sealedAt: null } },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            take: options.take,
            ...(options.cursor ? { cursor: { id: options.cursor }, skip: 1 } : {}),
            select: DATASET_VIEW_SELECT,
        });
    }

    static async get(db: PrismaTx, ctx: Ctx, id: string): Promise<ViewedDataset | null> {
        return db.auditDataset.findFirst({ where: { id, tenantId: ctx.tenantId, audit: { deletedAt: null } }, select: DATASET_VIEW_SELECT });
    }

    /** The audit and the request a dataset belongs to, as its page names them, and whether the client's file is still there. */
    static async getPlace(db: PrismaTx, ctx: Ctx, id: string) {
        return db.auditDataset.findFirst({
            where: { id, tenantId: ctx.tenantId, audit: { deletedAt: null } },
            select: { audit: { select: { id: true, title: true, status: true } }, request: { select: { id: true, number: true, title: true } }, sourceItem: { select: { fileRecordId: true, fileDeletedAt: true } } },
        });
    }

    /** What is left of a dataset another one was the same as. Null once it is deleted. */
    static async getRemains(db: PrismaTx, ctx: Ctx, id: string): Promise<{ linesRemovedAt: Date | null } | null> {
        return db.auditDataset.findFirst({ where: { id, tenantId: ctx.tenantId, status: 'COMPLETE' }, select: { linesRemovedAt: true } });
    }

    /** Of these, the complete ones whose request somebody has decided about, with its last decision. The caller compares the days. */
    static async decidedSinceImport(db: PrismaTx, ctx: Ctx, ids: readonly string[]) {
        return db.auditDataset.findMany({
            where: { tenantId: ctx.tenantId, id: { in: [...ids] }, status: 'COMPLETE', request: { decidedAt: { not: null } } },
            take: ids.length,
            select: { id: true, label: true, createdAt: true, sourceFileSha256: true, request: { select: { id: true, number: true, title: true, status: true, decidedAt: true, cancelledAt: true } } },
        });
    }

    /** What the client put on these requests after a moment. */
    static async itemsSentSince(db: PrismaTx, ctx: Ctx, requestIds: readonly string[], since: Date, limit: number): Promise<Array<{ requestId: string; createdAt: Date; sha256: string | null }>> {
        const items = await db.auditEvidenceRequestClientItem.findMany({
            where: { tenantId: ctx.tenantId, requestId: { in: [...requestIds] }, createdAt: { gt: since } },
            take: limit,
            select: { requestId: true, createdAt: true, fileRecord: { select: { sha256: true } } },
        });
        return items.map(({ requestId, createdAt, fileRecord }) => ({ requestId, createdAt, sha256: fileRecord?.sha256 ?? null }));
    }

    /** What was stated of an earlier try, which another one starts from. */
    static async getChoices(db: PrismaTx, ctx: Ctx, id: string) {
        return db.auditDataset.findFirst({ where: { id, tenantId: ctx.tenantId, audit: { deletedAt: null } }, select: DATASET_CHOICES_SELECT });
    }

    static async getForImport(db: PrismaTx, ctx: Ctx, id: string): Promise<ImportedDataset | null> {
        return db.auditDataset.findFirst({ where: { id, tenantId: ctx.tenantId }, select: DATASET_IMPORT_SELECT });
    }

    /**
     * Until the statistics know a new dataset, the planner expects one line of it
     * and may take any index and sort: each page then reads every line that is
     * left. Without sorting only the key gives the order. A sort it cannot do
     * without then has a price at which Postgres compiles the query first, which
     * takes longer than the query: 0.1 seconds. Holds until the caller's
     * transaction ends.
     */
    private static async readInKeyOrder(tx: PrismaTx): Promise<void> {
        await tx.$queryRaw`SELECT set_config('enable_sort', 'off', true), set_config('jit', 'off', true)`;
    }

    /**
     * The lines after one, in the file's order, as canonical text. The caller has
     * asked for `COMPLETE` with its lines; the statement asks again.
     */
    static async linesAfter(db: PrismaTx, ctx: Ctx, dataset: { id: string; kind: DatasetKind }, afterLine: number, take: number): Promise<CanonicalLine[]> {
        const cells = DATASET_KIND_SPECS[dataset.kind].columns.map((column) => {
            const type = columnTypeOf(column);
            if (type === 'numeric') return `trim_scale(l."${column}")::text`;
            return type === 'date' ? `to_char(l."${column}", 'YYYY-MM-DD')` : `l."${column}"`;
        });
        await AuditDatasetRepository.readInKeyOrder(db);
        return db.$queryRaw<CanonicalLine[]>`
            SELECT l."lineNo", ARRAY[${raw(cells.join(', '))}]::text[] AS "values"
              FROM ${tableOf(dataset.kind)} l
             WHERE l."tenantId" = ${ctx.tenantId} AND l."datasetId" = ${dataset.id} AND l."lineNo" > ${afterLine}
               AND EXISTS (SELECT 1 FROM "AuditDataset" d WHERE d."tenantId" = ${ctx.tenantId} AND d."id" = ${dataset.id}
                              AND d."status" = 'COMPLETE' AND d."linesRemovedAt" IS NULL)
             ORDER BY l."lineNo"
             LIMIT ${take}`;
    }

    /** The last line stored: where a run that goes on must find itself. */
    static async lastLineStored(db: PrismaTx, ctx: Ctx, dataset: { id: string; kind: DatasetKind }): Promise<number | null> {
        await AuditDatasetRepository.readInKeyOrder(db);
        const [found] = await db.$queryRaw<Array<{ lineNo: number }>>`
            SELECT "lineNo" FROM ${tableOf(dataset.kind)}
             WHERE "tenantId" = ${ctx.tenantId} AND "datasetId" = ${dataset.id}
             ORDER BY "lineNo" DESC LIMIT 1`;
        return found?.lineNo ?? null;
    }

    /** What is in the table now, added up. Seconds at millions of lines. */
    static async totalsStored(db: PrismaTx, ctx: Ctx, dataset: { id: string; kind: DatasetKind }): Promise<DatasetTotals> {
        const spec = DATASET_KIND_SPECS[dataset.kind];
        const sum = (expression: string | null) => (expression === null ? 'NULL' : `trim_scale(sum(${expression}))::text`);
        const column = (name: 'quantity' | 'amount' | 'costAmount') => (spec.columns.includes(name) ? `"${name}"` : null);
        const counts = (term: typeof spec.value) => {
            if (term === null) return ['0', '0'];
            const value = valueSql(term);
            return [`count(*) FILTER (WHERE "${term.amount}" IS NULL AND ${value} IS NOT NULL)::int`, `count(*) FILTER (WHERE ${value} IS NULL)::int`];
        };
        const [valueDerived, valueMissing] = counts(spec.value);
        const [costDerived, costMissing] = counts(spec.costValue);
        const day = spec.columns.includes('onDate');
        const [found] = await db.$queryRaw<DatasetTotals[]>`
            SELECT count(*)::int AS "rows",
                   ${raw(day ? `to_char(min("onDate"), 'YYYY-MM-DD')` : 'NULL')} AS "firstOn",
                   ${raw(day ? `to_char(max("onDate"), 'YYYY-MM-DD')` : 'NULL')} AS "lastOn",
                   ${raw(sum(column('quantity')))} AS "quantityTotal",
                   ${raw(sum(column('amount')))} AS "amountTotal",
                   ${raw(sum(column('costAmount')))} AS "costAmountTotal",
                   ${raw(sum(spec.value && valueSql(spec.value)))} AS "valueTotal",
                   ${raw(sum(spec.costValue && valueSql(spec.costValue)))} AS "costValueTotal",
                   ${raw(valueDerived!)} AS "valueDerivedRows",
                   ${raw(valueMissing!)} AS "valueMissingRows",
                   ${raw(costDerived!)} AS "costDerivedRows",
                   ${raw(costMissing!)} AS "costMissingRows"
              FROM ${tableOf(dataset.kind)}
             WHERE "tenantId" = ${ctx.tenantId} AND "datasetId" = ${dataset.id}`;
        return found!;
    }

    /**
     * The complete dataset of this audit and kind with the same lines, if there is
     * one. One whose lines were removed is none: an audit that was opened again
     * needs them, and the client's file brings them back beside it (7a).
     */
    static async findSameContent(db: PrismaTx, ctx: Ctx, dataset: ImportedDataset, contentHash: string): Promise<{ id: string } | null> {
        return db.auditDataset.findFirst({
            where: { tenantId: ctx.tenantId, auditId: dataset.auditId, datasetKind: dataset.datasetKind, status: 'COMPLETE', linesRemovedAt: null, contentHash },
            select: { id: true },
        });
    }

    /** Whether the same file is already in this audit as this kind, over days that meet this one's. */
    static async hasSameFile(db: PrismaTx, ctx: Ctx, dataset: ImportedDataset): Promise<boolean> {
        const { firstOn, lastOn } = dataset;
        const found = await db.auditDataset.findFirst({
            where: {
                tenantId: ctx.tenantId,
                auditId: dataset.auditId,
                datasetKind: dataset.datasetKind,
                status: 'COMPLETE',
                linesRemovedAt: null,
                sourceFileSha256: dataset.sourceFileSha256,
                ...(firstOn && lastOn ? { OR: [{ firstOn: null }, { firstOn: { lte: lastOn }, lastOn: { gte: firstOn } }] } : {}),
            },
            select: { id: true },
        });
        return found !== null;
    }

    /** The complete datasets of an audit made from these files, by the files' hash. Not those whose lines are gone. */
    static async listCompleteOfFiles(db: PrismaTx, ctx: Ctx, auditId: string, sha256: readonly string[]) {
        return db.auditDataset.findMany({
            where: { tenantId: ctx.tenantId, auditId, status: 'COMPLETE', linesRemovedAt: null, sourceFileSha256: { in: [...sha256] } },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            take: DATASETS_PER_AUDIT,
            select: { id: true, datasetKind: true, label: true, sourceFileSha256: true },
        });
    }

    // ─── The lines that were refused ───

    static async refusalsAfter(db: PrismaTx, ctx: Ctx, datasetId: string, after: number, take: number): Promise<StoredRefusal[]> {
        return db.auditDatasetRefusal.findMany({ where: { tenantId: ctx.tenantId, datasetId, ordinal: { gt: after } }, orderBy: { ordinal: 'asc' }, take, select: REFUSAL_SELECT });
    }

    /** How many lines and reasons are listed: fewer lines than were refused when the list was cut. */
    static async countListed(db: PrismaTx, ctx: Ctx, datasetId: string): Promise<{ lines: number; reasons: number }> {
        const [found] = await db.$queryRaw<Array<{ lines: number; reasons: number }>>`
            SELECT count(DISTINCT "lineNo")::int AS "lines", count(*)::int AS "reasons"
              FROM "AuditDatasetRefusal" WHERE "tenantId" = ${ctx.tenantId} AND "datasetId" = ${datasetId}`;
        return found!;
    }

    /** The listed reasons by what is wrong and where, the most common first. */
    static async groupRefusals(db: PrismaTx, ctx: Ctx, datasetId: string) {
        return db.auditDatasetRefusal.groupBy({
            by: ['refusalCode', 'columnNo', 'fieldKey'],
            where: { tenantId: ctx.tenantId, datasetId },
            _count: { _all: true },
            orderBy: [{ _count: { ordinal: 'desc' } }, { refusalCode: 'asc' }, { columnNo: 'asc' }],
            take: REFUSAL_GROUPS_SHOWN,
        });
    }

    /** What the refused cells of one code say, the most common first: the movement types nobody named yet. */
    static async refusedTexts(db: PrismaTx, ctx: Ctx, datasetId: string, code: RowRefusalCode, take: number): Promise<Array<{ text: string; count: number }>> {
        const found = await db.auditDatasetRefusal.groupBy({
            by: ['cellText'],
            where: { tenantId: ctx.tenantId, datasetId, refusalCode: code, cellText: { not: null } },
            _count: { _all: true },
            orderBy: [{ _count: { ordinal: 'desc' } }, { cellText: 'asc' }],
            take,
        });
        return found.map(({ cellText, _count }) => ({ text: cellText!, count: _count._all }));
    }

    // ─── What worked before ───

    static async listMappings(db: PrismaTx, ctx: Ctx): Promise<SavedMapping[]> {
        return db.auditDatasetMapping.findMany({ where: { tenantId: ctx.tenantId }, orderBy: [{ usedAt: 'desc' }, { id: 'desc' }], take: DATASET_MAPPINGS_KEPT, select: MAPPING_SELECT });
    }

    /** Remember how these headers were read, in place of the last time, and forget the oldest past the limit. */
    static async saveMapping(db: PrismaTx, ctx: Ctx, mapping: Omit<Prisma.AuditDatasetMappingUncheckedCreateInput, 'id' | 'tenantId' | 'usedAt'>): Promise<void> {
        const { datasetKind, headerKey, ...rest } = mapping;
        const key = { tenantId: ctx.tenantId, datasetKind, headerKey };
        const usedAt = new Date();
        await db.auditDatasetMapping.upsert({ where: { tenantId_datasetKind_headerKey: key }, create: { ...key, ...rest, usedAt }, update: { ...rest, usedAt } });
        const old = await db.auditDatasetMapping.findMany({ where: { tenantId: ctx.tenantId }, orderBy: [{ usedAt: 'desc' }, { id: 'desc' }], skip: DATASET_MAPPINGS_KEPT, take: DATASET_MAPPINGS_KEPT, select: { id: true } });
        if (old.length > 0) await db.auditDatasetMapping.deleteMany({ where: { tenantId: ctx.tenantId, id: { in: old.map(({ id }) => id) } } });
    }

    // ─── The start ───

    /** One start at a time in a workspace, so two of them cannot both be the last that fits. */
    static async lockStart(db: PrismaTx, ctx: Ctx): Promise<void> {
        await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('audit-dataset-start:' || ${ctx.tenantId}))`;
    }

    static async countForStart(db: PrismaTx, ctx: Ctx, auditId: string): Promise<{ inAudit: number; running: number }> {
        const [inAudit, running] = [
            await db.auditDataset.count({ where: { tenantId: ctx.tenantId, auditId, status: { not: 'DELETED' } } }),
            await db.auditDataset.count({ where: { tenantId: ctx.tenantId, status: { in: [...RUNNING_DATASET_STATUSES] } } }),
        ];
        return { inAudit, running };
    }

    static async create(db: PrismaTx, ctx: Pick<RequestContext, 'tenantId' | 'userId'>, data: Omit<Prisma.AuditDatasetUncheckedCreateInput, 'tenantId' | 'status' | 'createdByUserId'>): Promise<WaitingDataset> {
        return db.auditDataset.create({ data: { ...data, tenantId: ctx.tenantId, createdByUserId: ctx.userId }, select: { id: true, tenantId: true, createdAt: true } });
    }

    // ─── Whose turn it is (as the owning role, over every workspace) ───

    /** Held until the caller's transaction ends, so two jobs cannot both find nobody at work. */
    static async lockTurns(owner: PrismaTx): Promise<void> {
        await owner.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('audit-dataset-work'))`;
    }

    /**
     * The place of a large calculation of the inventory work (7c), one in the deployment. It keeps it until its
     * own transaction ends; whoever only asks whether it is free gives it back with a short one. False: it is taken.
     */
    static async takeCalculationPlace(db: PrismaTx): Promise<boolean> {
        const [place] = await db.$queryRaw<Array<{ taken: boolean }>>`SELECT pg_try_advisory_xact_lock(hashtext('audit-inventory-calculation')) AS "taken"`;
        return place!.taken;
    }

    /** Imports and summaries together: either is as heavy, so they take one turn. */
    static async countTurns(owner: PrismaTx): Promise<{ working: number; waiting: number }> {
        const [found] = await owner.$queryRaw<Array<{ working: number; waiting: number }>>`
            SELECT count(*) FILTER (WHERE d."leaseExpiresAt" > now())::int AS "working",
                   count(*) FILTER (WHERE d."leaseExpiresAt" IS NULL OR d."leaseExpiresAt" <= now())::int AS "waiting"
              FROM "AuditDataset" d JOIN "Tenant" t ON t."id" = d."tenantId"
             WHERE d."leaseExpiresAt" > now()
                OR (t."deletedAt" IS NULL AND (d."status" = ANY(${[...RUNNING_DATASET_STATUSES]}::text[]) OR (d."status" = 'COMPLETE' AND d."summaryStatus" = 'PENDING')))`;
        return found!;
    }

    /** Say when a dataset asks for its turn again. A lease that lapsed is left as it is: it still says that a run died. */
    static async waitUntil(owner: PrismaTx, ctx: Ctx, id: string, at: Date): Promise<void> {
        await owner.$executeRaw`
            UPDATE "AuditDataset" SET "nextTryAt" = ${at}, "updatedAt" = now() AT TIME ZONE 'UTC'
             WHERE "id" = ${id} AND "tenantId" = ${ctx.tenantId} AND "status" = ANY(${[...RUNNING_DATASET_STATUSES]}::text[])
               AND ("leaseExpiresAt" IS NULL OR "leaseExpiresAt" <= now())`;
    }

    /**
     * Waiting or running, with nobody at work on them, and silent since `before`:
     * their jobs are lost. One that said when it asks again is silent from then on.
     */
    static async findSilent(owner: PrismaTx, of: Partial<Ctx>, before: Date, take: number): Promise<WaitingDataset[]> {
        return owner.$queryRaw<WaitingDataset[]>`
            SELECT d."id", d."tenantId", d."createdAt" FROM "AuditDataset" d JOIN "Tenant" t ON t."id" = d."tenantId"
             WHERE d."status" = ANY(${[...RUNNING_DATASET_STATUSES]}::text[]) AND t."deletedAt" IS NULL
               AND (d."leaseExpiresAt" IS NULL OR d."leaseExpiresAt" <= now())
               AND COALESCE(d."nextTryAt", d."updatedAt" AT TIME ZONE 'UTC') <= ${before}
               AND d."tenantId" = COALESCE(${of.tenantId ?? null}::text, d."tenantId")
             ORDER BY d."createdAt", d."id" LIMIT ${take}`;
    }

    /** Over, with lines, refused lines or summaries still there. */
    static async findUncleared(owner: PrismaTx, of: Partial<Ctx>, take: number): Promise<Array<{ id: string; tenantId: string; datasetKind: string }>> {
        return owner.$queryRaw<Array<{ id: string; tenantId: string; datasetKind: string }>>`
            SELECT d."id", d."tenantId", d."datasetKind" FROM "AuditDataset" d
             WHERE ${LINES_ARE_OVER}
               AND (d."rowsClearedAt" IS NULL
                    OR (d."status" = 'DELETED' AND (EXISTS (SELECT 1 FROM "AuditDatasetRefusal" r WHERE r."tenantId" = d."tenantId" AND r."datasetId" = d."id")
                                                    OR EXISTS (SELECT 1 FROM "AuditDatasetItem" i WHERE i."tenantId" = d."tenantId" AND i."datasetId" = d."id"))))
               AND d."tenantId" = COALESCE(${of.tenantId ?? null}::text, d."tenantId")
             ORDER BY d."endedAt", d."id" LIMIT ${take}`;
    }

    // ─── The import ───

    /**
     * Hold a running dataset, unless another run does. A lease that lapsed and was
     * never given back is a run that died: it is counted, and the count returned.
     */
    static async takeLease(db: PrismaTx, ctx: Ctx, id: string, holder: string): Promise<{ restarts: number } | null> {
        const [taken] = await db.$queryRaw<Array<{ restarts: number }>>`
            UPDATE "AuditDataset"
               SET "restarts" = "restarts" + CASE WHEN "leaseHolder" IS NULL THEN 0 ELSE 1 END,
                   "leaseHolder" = ${holder}, "leaseExpiresAt" = now() + ${DATASET_LEASE_MS} * interval '1 millisecond', "nextTryAt" = NULL,
                   "updatedAt" = now() AT TIME ZONE 'UTC'
             WHERE "id" = ${id} AND "tenantId" = ${ctx.tenantId} AND "status" = ANY(${[...RUNNING_DATASET_STATUSES]}::text[])
               AND ("leaseHolder" IS NULL OR "leaseExpiresAt" <= now())
            RETURNING "restarts"`;
        return taken ?? null;
    }

    /** Give a dataset back, and say when it goes on where that is known. */
    static async releaseLease(db: PrismaTx, ctx: Ctx, id: string, holder: string, goesOnAt: Date | null = null): Promise<void> {
        await db.$executeRaw`
            UPDATE "AuditDataset" SET "leaseHolder" = NULL, "leaseExpiresAt" = NULL, "nextTryAt" = ${goesOnAt}, "updatedAt" = now() AT TIME ZONE 'UTC'
             WHERE "id" = ${id} AND "tenantId" = ${ctx.tenantId} AND "leaseHolder" = ${holder}`;
    }

    /** Count a run that ended in an error as one that died. Null when it no longer holds the dataset. */
    static async countStop(db: PrismaTx, ctx: Ctx, id: string, holder: string): Promise<{ restarts: number } | null> {
        const [counted] = await db.$queryRaw<Array<{ restarts: number }>>`
            UPDATE "AuditDataset" SET "restarts" = "restarts" + 1, "updatedAt" = now() AT TIME ZONE 'UTC'
             WHERE "id" = ${id} AND "tenantId" = ${ctx.tenantId} AND "leaseHolder" = ${holder}
            RETURNING "restarts"`;
        return counted ?? null;
    }

    /** Start the check, or start it again: a check that stopped has written nothing. */
    static async startChecking(db: PrismaTx, ctx: Ctx, id: string, holder: string): Promise<boolean> {
        const moved = await db.auditDataset.updateMany({
            where: { id, tenantId: ctx.tenantId, status: 'QUEUED', leaseHolder: holder },
            data: { status: 'CHECKING', startedAt: new Date() },
        });
        return moved.count === 1;
    }

    /** Stay the holder of a dataset being read, and say how far its check is. */
    static async renewLease(db: PrismaTx, ctx: Ctx, id: string, holder: string, rowsRead: number): Promise<boolean> {
        const renewed = await db.$executeRaw`
            UPDATE "AuditDataset"
               SET "rowsChecked" = CASE WHEN "status" = 'CHECKING' THEN ${rowsRead} ELSE "rowsChecked" END,
                   "leaseExpiresAt" = now() + ${DATASET_LEASE_MS} * interval '1 millisecond', "updatedAt" = now() AT TIME ZONE 'UTC'
             WHERE "id" = ${id} AND "tenantId" = ${ctx.tenantId} AND "status" IN ('CHECKING', 'LOADING') AND "leaseHolder" = ${holder}`;
        return renewed === 1;
    }

    static async startLoading(db: PrismaTx, ctx: Ctx, id: string, holder: string, checked: CheckedDataset): Promise<boolean> {
        const { rows, firstOn, lastOn, ...sums } = checked.totals;
        const moved = await db.auditDataset.updateMany({
            where: { id, tenantId: ctx.tenantId, status: 'CHECKING', leaseHolder: holder },
            data: {
                ...sums,
                status: 'LOADING',
                rowsChecked: rows,
                rowsTotal: rows,
                fileRows: rows + checked.leftOutAbove + checked.leftOutBelow + checked.leftOutOfPeriod,
                leftOutAbove: checked.leftOutAbove,
                leftOutBelow: checked.leftOutBelow,
                leftOutOfPeriod: checked.leftOutOfPeriod,
                checkedHash: checked.checkedHash,
                blankCells: checked.blankCells,
                roundedCells: checked.roundedCells,
                firstOn: firstOn && new Date(`${firstOn}T00:00:00Z`),
                lastOn: lastOn && new Date(`${lastOn}T00:00:00Z`),
                warnings: checked.warnings,
            },
        });
        return moved.count === 1;
    }

    /**
     * One batch and the cursor that says it is there, in the caller's transaction.
     * The cursor first: it takes the dataset's lock and asks that this run still
     * holds it and that exactly the lines before are stored.
     *
     * The commit does not wait for the disk. A database that crashes may lose the
     * last batches, each whole with its cursor, and the next run reads them again.
     */
    static async storeBatch(
        db: PrismaTx,
        ctx: Ctx,
        dataset: { id: string; kind: DatasetKind },
        holder: string,
        lines: readonly CanonicalLine[],
        after: { rowsStored: number; chainHash: string },
    ): Promise<boolean> {
        await db.$queryRaw`SELECT set_config('synchronous_commit', 'off', true)`;
        const moved = await db.$executeRaw`
            UPDATE "AuditDataset"
               SET "rowsStored" = ${after.rowsStored}, "chainHash" = ${after.chainHash}, "restarts" = 0,
                   "leaseExpiresAt" = now() + ${DATASET_LEASE_MS} * interval '1 millisecond', "updatedAt" = now() AT TIME ZONE 'UTC'
             WHERE "id" = ${dataset.id} AND "tenantId" = ${ctx.tenantId} AND "status" = 'LOADING' AND "leaseHolder" = ${holder}
               AND "rowsStored" = ${after.rowsStored - lines.length}`;
        if (moved !== 1) return false;

        const { columns } = DATASET_KIND_SPECS[dataset.kind];
        const arrays = [Prisma.sql`${arrayLiteral(lines.map((line) => String(line.lineNo)))}::text::int[]`];
        for (let i = 0; i < columns.length; i++) {
            arrays.push(Prisma.sql`${arrayLiteral(lines.map((line) => line.values[i] ?? null))}::text::${raw(columnArrayType(columns[i]!))}`);
            await turnOfTheEventLoop();
        }
        await db.$executeRaw`
            INSERT INTO ${tableOf(dataset.kind)} ("tenantId", "datasetId", "lineNo", ${raw(columns.map((column) => `"${column}"`).join(', '))})
            SELECT ${ctx.tenantId}, ${dataset.id}, u.* FROM unnest(${Prisma.join(arrays)}) u`;
        return true;
    }

    /**
     * Take a loading dataset's row before adding up its lines. The insert's trigger
     * takes the same row, so no line comes between the sum and the seal.
     */
    static async lockForSeal(db: PrismaTx, ctx: Ctx, id: string, holder: string): Promise<boolean> {
        const locked = await db.$queryRaw<unknown[]>`
            SELECT 1 FROM "AuditDataset"
             WHERE "id" = ${id} AND "tenantId" = ${ctx.tenantId} AND "status" = 'LOADING' AND "leaseHolder" = ${holder}
               FOR NO KEY UPDATE`;
        return locked.length === 1;
    }

    static async seal(db: PrismaTx, ctx: Ctx, id: string, holder: string, contentHash: string, warnings: string[]): Promise<boolean> {
        const now = new Date();
        const sealed = await db.auditDataset.updateMany({
            where: { id, tenantId: ctx.tenantId, status: 'LOADING', leaseHolder: holder },
            data: { status: 'COMPLETE', contentHash, warnings, summaryStatus: 'PENDING', sealedAt: now, endedAt: now, leaseHolder: null, leaseExpiresAt: null, nextTryAt: null },
        });
        return sealed.count === 1;
    }

    /** End the check: the file is not accepted, and here is why. Nothing of it was stored. */
    static async refuse(
        db: PrismaTx,
        ctx: Ctx,
        id: string,
        holder: string,
        /** `withPlace` of a `DatasetRefusedCode`. */
        code: string,
        found: { rowsChecked: number; refusedRows: number; leftOutAbove: number; leftOutBelow: number; leftOutOfPeriod: number },
        listed: readonly ListedRefusal[],
    ): Promise<boolean> {
        if (listed.length > 0) {
            await db.$executeRaw`
                INSERT INTO "AuditDatasetRefusal" ("tenantId", "datasetId", "ordinal", "lineNo", "columnNo", "fieldKey", "refusalCode", "cellText")
                SELECT ${ctx.tenantId}, ${id}, u.* FROM unnest(
                    ${arrayLiteral(listed.map((_, i) => String(i + 1)))}::text::int[],
                    ${arrayLiteral(listed.map((r) => String(r.lineNo)))}::text::int[],
                    ${arrayLiteral(listed.map((r) => (r.columnNo === null ? null : String(r.columnNo))))}::text::int[],
                    ${arrayLiteral(listed.map((r) => r.fieldKey))}::text::text[],
                    ${arrayLiteral(listed.map((r) => r.refusalCode))}::text::text[],
                    ${arrayLiteral(listed.map((r) => r.cellText))}::text::text[]) u`;
        }
        const ended = await db.auditDataset.updateMany({
            where: { id, tenantId: ctx.tenantId, status: 'CHECKING', leaseHolder: holder },
            data: {
                ...found,
                fileRows: found.rowsChecked + found.leftOutAbove + found.leftOutBelow + found.leftOutOfPeriod,
                status: 'REFUSED',
                failureCode: code,
                endedAt: new Date(),
                leaseHolder: null,
                leaseExpiresAt: null,
                nextTryAt: null,
            },
        });
        return ended.count === 1;
    }

    /** `code` is `withPlace` of a `DatasetFailedCode`. */
    static async fail(db: PrismaTx, ctx: Ctx, id: string, holder: string, code: string): Promise<boolean> {
        const ended = await db.auditDataset.updateMany({
            where: { id, tenantId: ctx.tenantId, status: { in: ['CHECKING', 'LOADING'] }, leaseHolder: holder },
            data: { status: 'FAILED', failureCode: code, endedAt: new Date(), leaseHolder: null, leaseExpiresAt: null, nextTryAt: null },
        });
        return ended.count === 1;
    }

    /**
     * Stop an import that has not ended, whoever is at work on it. That run keeps
     * its lease until it finds out, so no other starts beside it.
     */
    static async cancel(db: PrismaTx, ctx: Pick<RequestContext, 'tenantId' | 'userId'>, id: string): Promise<boolean> {
        const cancelled = await db.auditDataset.updateMany({
            where: { id, tenantId: ctx.tenantId, status: { in: [...RUNNING_DATASET_STATUSES] } },
            data: { status: 'CANCELLED', cancelledByUserId: ctx.userId, endedAt: new Date(), nextTryAt: null },
        });
        return cancelled.count === 1;
    }

    // ─── The end of a dataset ───

    /** Its own row stays: name, days, counts, totals, hash. */
    static async markDeleted(db: PrismaTx, ctx: Pick<RequestContext, 'tenantId' | 'userId'>, id: string, from: string): Promise<boolean> {
        const deleted = await db.auditDataset.updateMany({
            where: { id, tenantId: ctx.tenantId, status: from },
            data: { status: 'DELETED', deletedAt: new Date(), deletedByUserId: ctx.userId },
        });
        return deleted.count === 1;
    }

    /** The dataset stays COMPLETE and keeps its summaries, without which its lines are not removed. */
    static async markLinesRemoved(db: PrismaTx, ctx: Pick<RequestContext, 'tenantId' | 'userId'>, id: string): Promise<boolean> {
        const removed = await db.auditDataset.updateMany({
            where: { id, tenantId: ctx.tenantId, status: 'COMPLETE', summaryStatus: { in: ['READY', 'PARTIAL'] }, linesRemovedAt: null },
            data: { linesRemovedAt: new Date(), linesRemovedByUserId: ctx.userId },
        });
        return removed.count === 1;
    }

    /** Lines a workspace holds. Those of an ended or removed dataset count until they are gone. */
    static async countLinesHeld(db: PrismaTx, ctx: Ctx): Promise<number> {
        const held = await db.auditDataset.aggregate({ where: { tenantId: ctx.tenantId, rowsClearedAt: null }, _sum: { rowsStored: true } });
        return held._sum.rowsStored ?? 0;
    }

    /**
     * Delete the next lines of a dataset that is over, or whose lines a person
     * removed, and return the last of them; null when there are none. The statement
     * asks for that itself, so it can never take a line anybody may still read. As
     * the owning role: `app_user` holds no DELETE.
     *
     * The ordered read chooses the lines and the delete takes exactly those. A
     * delete by a range of line numbers read the whole dataset at every step while
     * the statistics did not know it yet, as just after its import: 32 seconds
     * instead of 1 for a million lines.
     */
    static async clearNextLines(owner: PrismaTx, ctx: Ctx, dataset: { id: string; kind: DatasetKind }, afterLine: number): Promise<number | null> {
        await AuditDatasetRepository.readInKeyOrder(owner);
        const [step] = await owner.$queryRaw<Array<{ last: number | null }>>`
            WITH chosen AS MATERIALIZED (
                SELECT ctid AS "at", "lineNo" FROM ${tableOf(dataset.kind)}
                 WHERE "tenantId" = ${ctx.tenantId} AND "datasetId" = ${dataset.id} AND "lineNo" > ${afterLine}
                   AND EXISTS (SELECT 1 FROM "AuditDataset" WHERE "tenantId" = ${ctx.tenantId} AND "id" = ${dataset.id} AND ${LINES_ARE_OVER})
                 ORDER BY "lineNo" LIMIT ${DATASET_CLEAR_STEP}),
            gone AS (DELETE FROM ${tableOf(dataset.kind)} WHERE ctid = ANY(ARRAY(SELECT "at" FROM chosen)))
            SELECT max("lineNo") AS "last" FROM chosen`;
        return step?.last ?? null;
    }

    /**
     * Say the lines are gone, once they are, and a deleted dataset's summaries
     * too. A refused import keeps its list of refused lines until it is deleted.
     */
    static async markLinesCleared(owner: PrismaTx, ctx: Ctx, dataset: { id: string; kind: DatasetKind }): Promise<boolean> {
        await owner.$executeRaw`
            DELETE FROM "AuditDatasetRefusal"
             WHERE "tenantId" = ${ctx.tenantId} AND "datasetId" = ${dataset.id}
               AND EXISTS (SELECT 1 FROM "AuditDataset" WHERE "tenantId" = ${ctx.tenantId} AND "id" = ${dataset.id} AND "status" = 'DELETED')`;
        const cleared = await owner.$executeRaw`
            UPDATE "AuditDataset" SET "rowsClearedAt" = now() AT TIME ZONE 'UTC', "updatedAt" = now() AT TIME ZONE 'UTC'
             WHERE "tenantId" = ${ctx.tenantId} AND "id" = ${dataset.id} AND "rowsClearedAt" IS NULL AND ${LINES_ARE_OVER}
               AND NOT EXISTS (SELECT 1 FROM ${tableOf(dataset.kind)} WHERE "tenantId" = ${ctx.tenantId} AND "datasetId" = ${dataset.id})
               AND ("status" <> 'DELETED' OR NOT EXISTS (SELECT 1 FROM "AuditDatasetItem" WHERE "tenantId" = ${ctx.tenantId} AND "datasetId" = ${dataset.id}))`;
        return cleared === 1;
    }
}
