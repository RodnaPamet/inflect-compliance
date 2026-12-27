/**
 * THE ONLY WRITER of the client data an audit firm imports (Infleqt Audit 6a):
 * `AuditDataset`, the five line tables, `AuditDatasetRefusal` and
 * `AuditDatasetMapping` (`tests/guards/audit-dataset-single-write-seam.test.ts`).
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
import { DATASET_CLEAR_STEP, DATASET_LEASE_MS } from '@/lib/audit-datasets/limits';
import { DATASET_KIND_SPECS, columnArrayType, columnTypeOf, valueSql, type DatasetKind } from '@/lib/audit-datasets/kinds';
import { CLEARED_DATASET_STATUSES, RUNNING_DATASET_STATUSES } from '@/lib/audit-datasets/statuses';
import type { DatasetFailedCode, DatasetRefusedCode, DatasetWarning, RowRefusalCode } from '@/lib/audit-datasets/refusals';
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

/** What an import reads of its own dataset. */
export const DATASET_IMPORT_SELECT = {
    id: true,
    auditId: true,
    datasetKind: true,
    status: true,
    leaseHolder: true,
    presentColumns: true,
    currency: true,
    vatBasis: true,
    periodStart: true,
    periodEnd: true,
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
} as const satisfies Prisma.AuditDatasetSelect;
export type ImportedDataset = Prisma.AuditDatasetGetPayload<{ select: typeof DATASET_IMPORT_SELECT }>;

/** What the pages read of one: never the holder of its import, nor how its file was read. */
export const DATASET_VIEW_SELECT = {
    id: true,
    auditId: true,
    requestId: true,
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
    createdByUserId: true,
    deletedByUserId: true,
    createdAt: true,
    sealedAt: true,
    endedAt: true,
    deletedAt: true,
    rowsClearedAt: true,
} as const satisfies Prisma.AuditDatasetSelect;
export type ViewedDataset = Prisma.AuditDatasetGetPayload<{ select: typeof DATASET_VIEW_SELECT }>;

/** A Postgres text array literal: every value quoted, a blank as a bare NULL. */
export function arrayLiteral(values: readonly (string | null)[]): string {
    return `{${values.map((value) => (value === null ? 'NULL' : `"${value.replace(/[\\"]/g, '\\$&')}"`)).join()}}`;
}

const turnOfTheEventLoop = () => new Promise<void>((resolve) => setImmediate(resolve));

function tableOf(kind: DatasetKind): Prisma.Sql {
    return raw(`"${DATASET_KIND_SPECS[kind].table}"`);
}

export class AuditDatasetRepository {
    // ─── Reads ───

    /** The attempts and datasets of a live audit, newest first. */
    static async list(db: PrismaTx, ctx: Ctx, auditId: string, options: { cursor?: string; take: number }): Promise<ViewedDataset[]> {
        return db.auditDataset.findMany({
            where: { tenantId: ctx.tenantId, auditId, audit: { deletedAt: null } },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            take: options.take,
            ...(options.cursor ? { cursor: { id: options.cursor }, skip: 1 } : {}),
            select: DATASET_VIEW_SELECT,
        });
    }

    static async get(db: PrismaTx, ctx: Ctx, id: string): Promise<ViewedDataset | null> {
        return db.auditDataset.findFirst({ where: { id, tenantId: ctx.tenantId, audit: { deletedAt: null } }, select: DATASET_VIEW_SELECT });
    }

    static async getForImport(db: PrismaTx, ctx: Ctx, id: string): Promise<ImportedDataset | null> {
        return db.auditDataset.findFirst({ where: { id, tenantId: ctx.tenantId }, select: DATASET_IMPORT_SELECT });
    }

    /**
     * Until the statistics know a new dataset, the planner expects one line of it
     * and may take any index and sort: each page then reads every line that is
     * left. Without sorting only the key gives the order. Holds until the
     * caller's transaction ends.
     */
    private static async readInKeyOrder(tx: PrismaTx): Promise<void> {
        await tx.$queryRaw`SELECT set_config('enable_sort', 'off', true)`;
    }

    /**
     * The lines after one, in the file's order, as canonical text. The caller has
     * asked for `COMPLETE`; the statement asks again.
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
               AND EXISTS (SELECT 1 FROM "AuditDataset" d WHERE d."tenantId" = ${ctx.tenantId} AND d."id" = ${dataset.id} AND d."status" = 'COMPLETE')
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

    /** The complete dataset of this audit and kind with the same lines, if there is one. */
    static async findSameContent(db: PrismaTx, ctx: Ctx, dataset: ImportedDataset, contentHash: string): Promise<{ id: string } | null> {
        return db.auditDataset.findFirst({
            where: { tenantId: ctx.tenantId, auditId: dataset.auditId, datasetKind: dataset.datasetKind, status: 'COMPLETE', contentHash },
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
                sourceFileSha256: dataset.sourceFileSha256,
                ...(firstOn && lastOn ? { OR: [{ firstOn: null }, { firstOn: { lte: lastOn }, lastOn: { gte: firstOn } }] } : {}),
            },
            select: { id: true },
        });
        return found !== null;
    }

    // ─── The import ───

    /** Hold a running dataset, unless another run does. */
    static async takeLease(db: PrismaTx, ctx: Ctx, id: string, holder: string): Promise<boolean> {
        const taken = await db.$executeRaw`
            UPDATE "AuditDataset"
               SET "leaseHolder" = ${holder}, "leaseExpiresAt" = now() + ${DATASET_LEASE_MS} * interval '1 millisecond', "updatedAt" = now() AT TIME ZONE 'UTC'
             WHERE "id" = ${id} AND "tenantId" = ${ctx.tenantId} AND "status" = ANY(${[...RUNNING_DATASET_STATUSES]}::text[])
               AND ("leaseHolder" IS NULL OR "leaseHolder" = ${holder} OR "leaseExpiresAt" < now())`;
        return taken === 1;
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
     */
    static async storeBatch(
        db: PrismaTx,
        ctx: Ctx,
        dataset: { id: string; kind: DatasetKind },
        holder: string,
        lines: readonly CanonicalLine[],
        after: { rowsStored: number; chainHash: string },
    ): Promise<boolean> {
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
        code: DatasetRefusedCode,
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

    static async fail(db: PrismaTx, ctx: Ctx, id: string, holder: string, code: DatasetFailedCode): Promise<boolean> {
        const ended = await db.auditDataset.updateMany({
            where: { id, tenantId: ctx.tenantId, status: { in: ['CHECKING', 'LOADING'] }, leaseHolder: holder },
            data: { status: 'FAILED', failureCode: code, endedAt: new Date(), leaseHolder: null, leaseExpiresAt: null, nextTryAt: null },
        });
        return ended.count === 1;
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

    /**
     * Delete the next lines of a dataset that is over, and return the last of them;
     * null when there are none. The statement names the states itself, so it can
     * never take a line of a complete one. As the owning role: `app_user` holds no
     * DELETE.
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
                   AND EXISTS (SELECT 1 FROM "AuditDataset" WHERE "tenantId" = ${ctx.tenantId} AND "id" = ${dataset.id}
                                  AND "status" = ANY(${[...CLEARED_DATASET_STATUSES]}::text[]))
                 ORDER BY "lineNo" LIMIT ${DATASET_CLEAR_STEP}),
            gone AS (DELETE FROM ${tableOf(dataset.kind)} WHERE ctid = ANY(ARRAY(SELECT "at" FROM chosen)))
            SELECT max("lineNo") AS "last" FROM chosen`;
        return step?.last ?? null;
    }

    /**
     * Say the lines are gone, once they are. A refused import keeps its list of
     * refused lines until it is deleted.
     */
    static async markLinesCleared(owner: PrismaTx, ctx: Ctx, dataset: { id: string; kind: DatasetKind }): Promise<boolean> {
        await owner.$executeRaw`
            DELETE FROM "AuditDatasetRefusal"
             WHERE "tenantId" = ${ctx.tenantId} AND "datasetId" = ${dataset.id}
               AND EXISTS (SELECT 1 FROM "AuditDataset" WHERE "tenantId" = ${ctx.tenantId} AND "id" = ${dataset.id} AND "status" = 'DELETED')`;
        const cleared = await owner.$executeRaw`
            UPDATE "AuditDataset" SET "rowsClearedAt" = now() AT TIME ZONE 'UTC', "updatedAt" = now() AT TIME ZONE 'UTC'
             WHERE "tenantId" = ${ctx.tenantId} AND "id" = ${dataset.id} AND "rowsClearedAt" IS NULL
               AND "status" = ANY(${[...CLEARED_DATASET_STATUSES]}::text[])
               AND NOT EXISTS (SELECT 1 FROM ${tableOf(dataset.kind)} WHERE "tenantId" = ${ctx.tenantId} AND "datasetId" = ${dataset.id})`;
        return cleared === 1;
    }
}
