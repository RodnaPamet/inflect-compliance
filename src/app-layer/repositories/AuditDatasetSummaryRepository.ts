/**
 * THE ONLY WRITER of the summaries of imported client data (Infleqt Audit 6d):
 * `AuditDatasetItem`, `AuditDatasetItemMonth`, `AuditDatasetGroupMonth`, and
 * what a dataset says of them. The rest of a dataset is
 * `AuditDatasetRepository`'s (`tests/guards/audit-dataset-single-write-seam.test.ts`).
 *
 * They are written once, by one transaction that ends with `settle`: it asks
 * again that the dataset is COMPLETE and waits for a summary, and when it is not,
 * its caller takes everything back. So a dataset deleted meanwhile keeps none.
 */
import { Prisma } from '@prisma/client';
import type { PrismaTx } from '@/lib/db-context';
import { DATASET_KIND_SPECS, isDatasetKind, type DatasetKind } from '@/lib/audit-datasets/kinds';
import { DATASET_CLEAR_STEP, DATASET_LEASE_MS, DATASET_SUMMARY_CUT_OFFS, DATASET_SUMMARY_TIMEOUT_MS, DATASET_SUMMARY_TRIES } from '@/lib/audit-datasets/limits';
import { GROUP_COLUMNS, LATEST_DAY, LATEST_ROLLED_UP, LATEST_VALUE, SUMMARY_COLUMNS, UNIT_KEY, figuresOf, isSummedByMonth, rolledUp, type SummaryColumn, type SummaryFailureCode } from '@/lib/audit-datasets/summaries';
import type { ItemMonth, ItemMonths, SummarisedDataset } from '@/lib/audit-datasets/summary-reading';
import type { RequestContext } from '../types';
import type { WaitingDataset } from './AuditDatasetRepository';

type Ctx = Pick<RequestContext, 'tenantId'>;
const raw = Prisma.raw;

const SUMMARY_TABLES = ['AuditDatasetItemMonth', 'AuditDatasetGroupMonth', 'AuditDatasetItem'] as const;
export type SummaryTable = (typeof SUMMARY_TABLES)[number];
/** Items last: while one is there, the dataset is not cleared. */
export const SUMMARIES_IN_CLEARING_ORDER = SUMMARY_TABLES;
const KEY: Record<SummaryTable, { text: 'itemCode' | 'productGroup'; byMonth: boolean }> = {
    AuditDatasetItem: { text: 'itemCode', byMonth: false },
    AuditDatasetItemMonth: { text: 'itemCode', byMonth: true },
    AuditDatasetGroupMonth: { text: 'productGroup', byMonth: true },
};
/** Where the clearing of one table is: the last key deleted. */
export interface SummaryPlace {
    text: string;
    monthOn: string | null;
}

export interface DatasetToSummarise {
    id: string;
    kind: DatasetKind;
}

const DATASET_TOTALS_SELECT = { id: true, datasetKind: true, rowsTotal: true, quantityTotal: true, valueTotal: true, costValueTotal: true } as const satisfies Prisma.AuditDatasetSelect;

/** Added up over one table of summaries. Decimal text; null where nothing was summed. */
export interface SummedUp {
    rows: number;
    quantity: string | null;
    value: string | null;
    costValue: string | null;
}

/** A holder that nobody gave back: that run was cut off. Asked together with `NOBODY_AT_WORK`. */
const CUT_OFF = `("leaseHolder" IS NOT NULL)::int`;
/** Another run may take it: too few failed, too few were cut off, the last one with them. */
const TRIES_LEFT = `("summaryTries" - ${CUT_OFF} < ${DATASET_SUMMARY_TRIES} AND "summaryCutOffs" + ${CUT_OFF} < ${DATASET_SUMMARY_CUT_OFFS})`;
/** Why there are no months to read. */
export type MonthsUnavailable = 'DATASET_NOT_COMPLETE' | 'DATASET_NOT_SUMMARISED' | 'TOO_MANY_ITEM_MONTHS' | 'KIND_HAS_NO_MONTHS';
/** Every item asked for is in it. One with no months has no lines in the dataset. */
export type ItemMonthsRead = { available: false; why: MonthsUnavailable } | { available: true; items: Map<string, ItemMonths> };
interface StateRead extends Omit<SummarisedDataset, 'kind' | 'firstOn' | 'lastOn'> {
    datasetKind: string;
    status: string;
    summaryStatus: string | null;
    dataFrom: string | null;
    dataTo: string | null;
}

/** `COMPLETE`, and nobody has made its summaries. */
const WAITS = raw(`"status" = 'COMPLETE' AND "summaryStatus" IN ('PENDING', 'FAILED') AND ${TRIES_LEFT}`);
const NOBODY_AT_WORK = raw(`("leaseHolder" IS NULL OR "leaseExpiresAt" <= now())`);
const NOW = raw(`now() AT TIME ZONE 'UTC'`);

const quoted = (columns: readonly string[], prefix = '') => columns.map((column) => `${prefix}"${column}"`).join(', ');

export class AuditDatasetSummaryRepository {
    // ─── Whose turn (as the owning role; the turn itself is `AuditDatasetRepository.lockTurns`) ───

    /**
     * Hold a dataset to summarise it, and count the try: one that is killed is
     * counted too. A run that finds the last one cut off moves that try to the
     * cut-offs, which are allowed more: a deploy says nothing about the data. Of a
     * deleted workspace nothing is added up.
     */
    static async takeLease(owner: PrismaTx, ctx: Ctx, id: string, holder: string): Promise<boolean> {
        const taken = await owner.$executeRaw`
            UPDATE "AuditDataset"
               SET "summaryTries" = "summaryTries" + 1 - ${raw(CUT_OFF)}, "summaryCutOffs" = "summaryCutOffs" + ${raw(CUT_OFF)}, "summaryStatus" = 'PENDING', "summaryFailure" = NULL,
                   "leaseHolder" = ${holder}, "leaseExpiresAt" = now() + ${DATASET_LEASE_MS} * interval '1 millisecond', "nextTryAt" = NULL, "updatedAt" = ${NOW}
             WHERE "id" = ${id} AND "tenantId" = ${ctx.tenantId} AND ${WAITS} AND ${NOBODY_AT_WORK}
               AND EXISTS (SELECT 1 FROM "Tenant" WHERE "id" = ${ctx.tenantId} AND "deletedAt" IS NULL)`;
        return taken === 1;
    }

    /** Stay the holder. Of a deleted one too: its transaction still runs, so its turn is not over. */
    static async renewLease(owner: PrismaTx, ctx: Ctx, id: string, holder: string): Promise<void> {
        await owner.$executeRaw`
            UPDATE "AuditDataset" SET "leaseExpiresAt" = now() + ${DATASET_LEASE_MS} * interval '1 millisecond', "updatedAt" = ${NOW}
             WHERE "id" = ${id} AND "tenantId" = ${ctx.tenantId} AND "leaseHolder" = ${holder}`;
    }

    /** Say when it asks for its turn again. */
    static async waitUntil(owner: PrismaTx, ctx: Ctx, id: string, at: Date): Promise<void> {
        await owner.$executeRaw`
            UPDATE "AuditDataset" SET "nextTryAt" = ${at}, "updatedAt" = ${NOW}
             WHERE "id" = ${id} AND "tenantId" = ${ctx.tenantId} AND ${WAITS} AND ${NOBODY_AT_WORK}`;
    }

    /** Too many runs were cut off: say so, or its page would say for ever that they are being made. */
    static async endCutOff(owner: PrismaTx, ctx: Ctx, id: string): Promise<boolean> {
        const ended = await owner.$executeRaw`
            UPDATE "AuditDataset"
               SET "summaryStatus" = 'FAILED', "summaryFailure" = ${'STOPPED_REPEATEDLY' satisfies SummaryFailureCode}, "summaryCutOffs" = "summaryCutOffs" + ${raw(CUT_OFF)},
                   "leaseHolder" = NULL, "leaseExpiresAt" = NULL, "nextTryAt" = NULL, "updatedAt" = ${NOW}
             WHERE "id" = ${id} AND "tenantId" = ${ctx.tenantId} AND "status" = 'COMPLETE' AND "summaryStatus" = 'PENDING'
               AND NOT ${raw(TRIES_LEFT)} AND ${NOBODY_AT_WORK}`;
        return ended === 1;
    }

    /** A person asks for a failed one again: it starts over, with all its tries. As `app_user`, with an audit row. */
    static async startOver(db: PrismaTx, ctx: Ctx, id: string): Promise<boolean> {
        const again = await db.auditDataset.updateMany({
            where: { id, tenantId: ctx.tenantId, status: 'COMPLETE', summaryStatus: 'FAILED', OR: [{ summaryTries: { gte: DATASET_SUMMARY_TRIES } }, { summaryCutOffs: { gte: DATASET_SUMMARY_CUT_OFFS } }] },
            data: { summaryStatus: 'PENDING', summaryFailure: null, summaryTries: 0, summaryCutOffs: 0 },
        });
        return again.count === 1;
    }

    /**
     * Complete with no summary, nobody at work on one, and silent since `before`:
     * the job was lost, the last run failed or was cut off, or the dataset was
     * sealed before there were summaries.
     */
    static async findSilent(owner: PrismaTx, of: Partial<Ctx>, before: Date, take: number): Promise<WaitingDataset[]> {
        return owner.$queryRaw<WaitingDataset[]>`
            SELECT d."id", d."tenantId", d."createdAt" FROM "AuditDataset" d JOIN "Tenant" t ON t."id" = d."tenantId"
             WHERE d."status" = 'COMPLETE' AND t."deletedAt" IS NULL
               AND (d."summaryStatus" = 'PENDING' OR (d."summaryStatus" = 'FAILED' AND d."summaryTries" < ${DATASET_SUMMARY_TRIES} AND d."summaryCutOffs" < ${DATASET_SUMMARY_CUT_OFFS}))
               AND (d."leaseExpiresAt" IS NULL OR d."leaseExpiresAt" <= now())
               AND COALESCE(d."nextTryAt", d."updatedAt" AT TIME ZONE 'UTC') <= ${before}
               AND d."tenantId" = COALESCE(${of.tenantId ?? null}::text, d."tenantId")
             ORDER BY d."createdAt", d."id" LIMIT ${take}`;
    }

    // ─── Adding up (one transaction, as `app_user`) ───

    static async getTotals(db: PrismaTx, ctx: Ctx, id: string) {
        return db.auditDataset.findFirst({ where: { id, tenantId: ctx.tenantId }, select: DATASET_TOTALS_SELECT });
    }

    /**
     * For this transaction only. Postgres's statistics do not know a dataset that
     * was just imported, nor what this transaction has written, and take it for a
     * few lines: it can walk an index (a minute with many different items) or join
     * by going through everything for each item. Its workers share memory through
     * /dev/shm, which is 64 MB in the container.
     */
    static async prepare(db: PrismaTx): Promise<void> {
        await db.$queryRaw`
            SELECT set_config('enable_indexscan', 'off', true), set_config('enable_nestloop', 'off', true),
                   set_config('max_parallel_workers_per_gather', '0', true), set_config('work_mem', '64MB', true),
                   set_config('statement_timeout', ${String(DATASET_SUMMARY_TIMEOUT_MS)}, true)`;
    }

    /** By item and month. False when there are more of them than `most`; then none is left. */
    static async addItemMonths(db: PrismaTx, ctx: Ctx, dataset: DatasetToSummarise, most: number): Promise<boolean> {
        await db.$executeRaw`SAVEPOINT "item_months"`;
        const added = await AuditDatasetSummaryRepository.addByMonth(db, ctx, dataset, 'AuditDatasetItemMonth', most + 1);
        if (added > most) await db.$executeRaw`ROLLBACK TO SAVEPOINT "item_months"`;
        await db.$executeRaw`RELEASE SAVEPOINT "item_months"`;
        return added <= most;
    }

    static async addGroupMonths(db: PrismaTx, ctx: Ctx, dataset: DatasetToSummarise): Promise<void> {
        await AuditDatasetSummaryRepository.addByMonth(db, ctx, dataset, 'AuditDatasetGroupMonth', null);
    }

    private static async addByMonth(db: PrismaTx, ctx: Ctx, { id, kind }: DatasetToSummarise, table: 'AuditDatasetItemMonth' | 'AuditDatasetGroupMonth', most: number | null): Promise<number> {
        const { columns, latest } = figuresOf(kind);
        const byItem = table === 'AuditDatasetItemMonth';
        const kept = byItem ? SUMMARY_COLUMNS : GROUP_COLUMNS;
        const figures = kept.flatMap((column) => (columns[column] === null ? [] : [column]));
        const key = byItem ? '"itemCode"' : `COALESCE("productGroup", '')`;
        return db.$executeRaw`
            INSERT INTO ${raw(`"${table}"`)} ("tenantId", "datasetId", ${raw(quoted([KEY[table].text, 'monthOn', ...figures, ...(byItem ? ['latestUnitValue', 'latestUnitValueOn'] : [])]))})
            SELECT ${ctx.tenantId}, ${id}, s."key", s."month", ${raw(quoted(figures, 's.'))} ${raw(byItem ? `, ${LATEST_VALUE}, ${LATEST_DAY}` : '')}
              FROM (SELECT ${raw(key)} AS "key", date_trunc('month', "onDate"::timestamp)::date AS "month",
                           ${raw(figures.map((column) => `${columns[column]} AS "${column}"`).join(', '))} ${raw(byItem ? `, ${latest} AS "latest"` : '')}
                      FROM ${raw(`"${DATASET_KIND_SPECS[kind].table}"`)}
                     WHERE "tenantId" = ${ctx.tenantId} AND "datasetId" = ${id}
                     GROUP BY 1, 2
                     LIMIT ${most}) s`;
    }

    /** One line an item: its figures from its months where they were added, otherwise from the lines; its names always from the lines. */
    static async addItems(db: PrismaTx, ctx: Ctx, { id, kind }: DatasetToSummarise, from: 'months' | 'lines'): Promise<void> {
        const { columns, latest, unitValue } = figuresOf(kind);
        const figures: SummaryColumn[] = SUMMARY_COLUMNS.filter((column) => columns[column] !== null);
        const lines = raw(`"${DATASET_KIND_SPECS[kind].table}"`);
        const stated = kind === 'STOCK_LIST';
        const added = from === 'months' ? figures.map((column) => `${rolledUp(column)} AS "${column}"`) : figures.map((column) => `${columns[column]} AS "${column}"`);
        if (latest) added.push(`${from === 'months' ? LATEST_ROLLED_UP : latest} AS "latest"`);
        if (stated) added.push('max("lastMovementOn") AS "lastMovementOn"', 'count("lastMovementOn")::int AS "lastMovementRows"');
        const texts = ['unitValueLow', 'unitValueHigh', 'itemName', 'productGroup', 'unit', 'nameVariants', 'groupVariants', 'unitVariants'];
        const more = [...figures, ...(stated ? ['lastMovementOn', 'lastMovementRows'] : [])];
        await db.$executeRaw`
            INSERT INTO "AuditDatasetItem" ("tenantId", "datasetId", "itemCode", ${raw(quoted([...more, ...(latest ? ['latestUnitValue', 'latestUnitValueOn'] : []), ...texts]))})
            SELECT ${ctx.tenantId}, ${id}, s."itemCode", ${raw(quoted(more, 's.'))} ${raw(latest ? `, ${LATEST_VALUE}, ${LATEST_DAY}` : '')}, ${raw(quoted(texts, 't.'))}
              FROM (SELECT "itemCode", ${raw(added.join(', '))}
                      FROM ${from === 'months' ? raw('"AuditDatasetItemMonth"') : lines}
                     WHERE "tenantId" = ${ctx.tenantId} AND "datasetId" = ${id}
                     GROUP BY "itemCode") s
              JOIN (SELECT "itemCode", min("low") AS "unitValueLow", max("high") AS "unitValueHigh",
                           min("itemName" COLLATE "C") AS "itemName", min("productGroup" COLLATE "C") AS "productGroup", min("unit") AS "unit",
                           count(DISTINCT "itemName")::int AS "nameVariants", count(DISTINCT "productGroup")::int AS "groupVariants", count(DISTINCT "unitKey")::int AS "unitVariants"
                      FROM (SELECT "itemCode", "itemName", "productGroup", ${raw(UNIT_KEY)} AS "unitKey",
                                   min("unit" COLLATE "C") AS "unit", min(${raw(unitValue)}) AS "low", max(${raw(unitValue)}) AS "high"
                              FROM ${lines}
                             WHERE "tenantId" = ${ctx.tenantId} AND "datasetId" = ${id}
                             GROUP BY 1, 2, 3, 4) named
                     GROUP BY "itemCode") t USING ("itemCode")`;
    }

    /** What one table of a dataset's summaries comes to, opening balances and transfers with it. */
    static async sumUp(db: PrismaTx, ctx: Ctx, id: string, table: SummaryTable): Promise<SummedUp> {
        const whole = (...columns: string[]) => `trim_scale(sum(CASE WHEN COALESCE(${quoted(columns)}) IS NOT NULL THEN ${columns.map((column) => `COALESCE("${column}", 0)`).join(' + ')} END))::text`;
        const [found] = await db.$queryRaw<SummedUp[]>`
            SELECT sum("rowCount" + COALESCE("openingRows", 0) + COALESCE("transferRows", 0))::int AS "rows",
                   ${raw(table === 'AuditDatasetGroupMonth' ? 'NULL' : whole('quantity', 'openingQuantity', 'transferQuantity'))} AS "quantity",
                   ${raw(whole('value', 'openingValue', 'transferValue'))} AS "value", ${raw(whole('costValue'))} AS "costValue"
              FROM ${raw(`"${table}"`)} WHERE "tenantId" = ${ctx.tenantId} AND "datasetId" = ${id}`;
        return found!;
    }

    /** The last write of a summary's transaction. False: the dataset was deleted, or another run holds it, so nothing may stay. */
    static async settle(db: PrismaTx, ctx: Ctx, id: string, holder: string, status: 'READY' | 'PARTIAL', why: SummaryFailureCode | null): Promise<boolean> {
        const settled = await db.auditDataset.updateMany({
            where: { id, tenantId: ctx.tenantId, status: 'COMPLETE', summaryStatus: 'PENDING', leaseHolder: holder },
            data: { summaryStatus: status, summaryFailure: why, summarisedAt: new Date(), leaseHolder: null, leaseExpiresAt: null },
        });
        return settled.count === 1;
    }

    static async fail(db: PrismaTx, ctx: Ctx, id: string, holder: string, code: SummaryFailureCode): Promise<boolean> {
        const failed = await db.auditDataset.updateMany({
            where: { id, tenantId: ctx.tenantId, status: 'COMPLETE', summaryStatus: 'PENDING', leaseHolder: holder },
            data: { summaryStatus: 'FAILED', summaryFailure: code, leaseHolder: null, leaseExpiresAt: null },
        });
        return failed.count === 1;
    }

    // ─── Reading ───

    /**
     * Some items' months, in order, with what says how far they reach; or why there
     * are none to read. So an item with no months has no lines, and never a
     * summary that is not there.
     */
    static async itemMonths(db: PrismaTx, ctx: Ctx, datasetId: string, itemCodes: readonly string[]): Promise<ItemMonthsRead> {
        const amount = (column: string) => `trim_scale(m."${column}")::text AS "${column}"`;
        const day = (column: string) => `to_char(m."${column}", 'YYYY-MM-DD') AS "${column}"`;
        const cells = SUMMARY_COLUMNS.map((column) => (column === 'rowCount' || column.endsWith('Rows') ? `m."${column}"` : column.endsWith('On') ? day(column) : amount(column)));
        // One statement: its state and its months are of one moment.
        const rows = await db.$queryRaw<Array<ItemMonth & StateRead & { itemCode: string | null; unitKey: string | null; unitVariants: number }>>`
            SELECT d."datasetKind", d."status", d."summaryStatus", d."currency", d."vatBasis",
                   to_char(d."periodStart", 'YYYY-MM-DD') AS "periodStart", to_char(d."periodEnd", 'YYYY-MM-DD') AS "periodEnd",
                   to_char(d."firstOn", 'YYYY-MM-DD') AS "dataFrom", to_char(d."lastOn", 'YYYY-MM-DD') AS "dataTo",
                   EXISTS (SELECT 1 FROM "AuditDatasetGroupMonth" g WHERE g."tenantId" = d."tenantId" AND g."datasetId" = d."id" AND g."openingRows" > 0) AS "opens",
                   i."itemCode", i."unitVariants", ${raw(UNIT_KEY)} AS "unitKey",
                   to_char(m."monthOn", 'YYYY-MM') AS "month", ${raw(cells.join(', '))}, ${raw(amount('latestUnitValue'))}, ${raw(day('latestUnitValueOn'))}
              FROM "AuditDataset" d
              LEFT JOIN "AuditDatasetItem" i
                     ON d."status" = 'COMPLETE' AND d."summaryStatus" = 'READY' AND i."tenantId" = d."tenantId" AND i."datasetId" = d."id" AND i."itemCode" = ANY(${[...itemCodes]}::text[])
              LEFT JOIN "AuditDatasetItemMonth" m ON m."tenantId" = i."tenantId" AND m."datasetId" = i."datasetId" AND m."itemCode" = i."itemCode"
             WHERE d."tenantId" = ${ctx.tenantId} AND d."id" = ${datasetId}
             ORDER BY i."itemCode", m."monthOn"`;
        const state = rows[0];
        if (!state || state.status !== 'COMPLETE' || !isDatasetKind(state.datasetKind)) return { available: false, why: 'DATASET_NOT_COMPLETE' };
        if (!isSummedByMonth(state.datasetKind)) return { available: false, why: 'KIND_HAS_NO_MONTHS' };
        if (state.summaryStatus !== 'READY') return { available: false, why: state.summaryStatus === 'PARTIAL' ? 'TOO_MANY_ITEM_MONTHS' : 'DATASET_NOT_SUMMARISED' };
        const { datasetKind: kind, periodStart, periodEnd, dataFrom: firstOn, dataTo: lastOn, currency, vatBasis, opens } = state;
        const dataset: SummarisedDataset = { kind, periodStart, periodEnd, firstOn, lastOn, currency, vatBasis, opens };
        const items = new Map<string, ItemMonths>(itemCodes.map((code) => [code, { dataset, unitKey: null, unitVariants: 0, months: [] }]));
        for (const { itemCode, unitKey, unitVariants, datasetKind: _kind, status: _status, summaryStatus: _summary, periodStart: _start, periodEnd: _end, dataFrom: _from, dataTo: _to, currency: _currency, vatBasis: _vat, opens: _opens, ...month } of rows) {
            if (itemCode === null) continue;
            const item = items.get(itemCode)!;
            item.unitKey = unitKey;
            item.unitVariants = unitVariants;
            item.months.push(month);
        }
        return { available: true, items };
    }

    // ─── The end ───

    /** Only then do its summaries go. As the owning role. */
    static async isDeleted(owner: PrismaTx, ctx: Ctx, id: string): Promise<boolean> {
        const [found] = await owner.$queryRaw<Array<{ deleted: boolean }>>`
            SELECT "status" = 'DELETED' AS "deleted" FROM "AuditDataset" WHERE "tenantId" = ${ctx.tenantId} AND "id" = ${id}`;
        return found?.deleted === true;
    }

    /** Delete the next rows of a deleted dataset's summaries, and say where that was; null when there are none. As the owning role. */
    static async clearNext(owner: PrismaTx, ctx: Ctx, id: string, table: SummaryTable, after: SummaryPlace | null): Promise<SummaryPlace | null> {
        // As `AuditDatasetRepository.clearNextLines`: only the key gives the order without a sort.
        await owner.$queryRaw`SELECT set_config('enable_sort', 'off', true), set_config('jit', 'off', true)`;
        const { text, byMonth } = KEY[table];
        const key = quoted(byMonth ? [text, 'monthOn'] : [text]);
        const past = after === null ? Prisma.sql`TRUE` : byMonth ? Prisma.sql`(${raw(key)}) > (${after.text}, ${after.monthOn}::date)` : Prisma.sql`${raw(key)} > ${after.text}`;
        const gone = await owner.$queryRaw<SummaryPlace[]>`
            WITH chosen AS MATERIALIZED (
                SELECT ctid AS "at", ${raw(key)} FROM ${raw(`"${table}"`)}
                 WHERE "tenantId" = ${ctx.tenantId} AND "datasetId" = ${id} AND ${past}
                   AND EXISTS (SELECT 1 FROM "AuditDataset" WHERE "tenantId" = ${ctx.tenantId} AND "id" = ${id} AND "status" = 'DELETED')
                 ORDER BY ${raw(key)} LIMIT ${DATASET_CLEAR_STEP}),
            gone AS (DELETE FROM ${raw(`"${table}"`)} WHERE ctid = ANY(ARRAY(SELECT "at" FROM chosen)))
            SELECT ${raw(`"${text}"`)} AS "text", ${raw(byMonth ? `to_char("monthOn", 'YYYY-MM-DD')` : 'NULL::text')} AS "monthOn"
              FROM chosen ORDER BY ${raw(quoted(byMonth ? [text, 'monthOn'] : [text]).replaceAll(',', ' DESC,'))} DESC LIMIT 1`;
        return gone[0] ?? null;
    }
}
