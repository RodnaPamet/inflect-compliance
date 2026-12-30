/**
 * WHAT A COUNT ON ANOTHER DAY READS, in SQL (Infleqt Audit 7e): what a stock list has of
 * the items counted, and the movements of those items in the days between. It only reads
 * the client's data, and only what is COMPLETE with its lines
 * (`tests/guards/audit-dataset-single-write-seam.test.ts`); the read repository runs it,
 * and the rules are `lib/audit-inventory/count-comparison.ts`'s.
 */
import { Prisma } from '@prisma/client';
import { DATASET_KIND_SPECS, valueSql } from '@/lib/audit-datasets/kinds';
import { UNIT_KEY } from '@/lib/audit-datasets/summaries';
import type { RequestContext } from '../types';

type Ctx = Pick<RequestContext, 'tenantId'>;
const { sql, raw } = Prisma;

/** At most this many rows come back; one more says there were too many. */
export const COMPARISON_LIST_ROWS_MAX = 20_000;
export const COMPARISON_MOVE_ROWS_MAX = 200_000;

function isoDay(day: string): string {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error('not a day');
    return day;
}

/** The lines of a stock list that may be read. */
const stockRows = (ctx: Ctx, datasetId: string) => sql`
    "AuditDatasetStockRow" l WHERE l."tenantId" = ${ctx.tenantId} AND l."datasetId" = ${datasetId}
      AND EXISTS (SELECT 1 FROM "AuditDataset" d WHERE d."tenantId" = ${ctx.tenantId} AND d."id" = ${datasetId}
                     AND d."datasetKind" = 'STOCK_LIST' AND d."status" = 'COMPLETE' AND d."linesRemovedAt" IS NULL)`;

/** The lines of the files of movements that may be read: every one of them complete and there, or none. */
const movementRows = (ctx: Ctx, datasetIds: readonly string[]) => sql`
    "AuditDatasetMovementRow" r WHERE r."tenantId" = ${ctx.tenantId} AND r."datasetId" = ANY (${[...datasetIds]}::text[])
      AND (SELECT count(*) FROM "AuditDataset" d WHERE d."tenantId" = ${ctx.tenantId} AND d."id" = ANY (${[...datasetIds]}::text[])
              AND d."datasetKind" = 'STOCK_MOVEMENTS' AND d."status" = 'COMPLETE' AND d."linesRemovedAt" IS NULL) = ${datasetIds.length}`;

/** What the list has of these items, by place when the count is by place. Quantity NULL: in more than one unit there. */
export interface ListOfItem {
    code: string;
    place: string;
    quantity: string | null;
    value: string | null;
    unit: string | null;
}

export function comparisonListSql(ctx: Ctx, read: { datasetId: string; byPlace: boolean; itemCodes: readonly string[] }): Prisma.Sql {
    const value = valueSql(DATASET_KIND_SPECS.STOCK_LIST.value!);
    return sql`
        SELECT l."itemCode" AS "code", ${raw(read.byPlace ? `COALESCE(l."warehouse", '')` : `''::text`)} AS "place",
               -- Pieces added to boxes are no quantity, as the draw has it.
               CASE WHEN min(${raw(UNIT_KEY)} COLLATE "C") <> max(${raw(UNIT_KEY)} COLLATE "C") THEN NULL ELSE trim_scale(sum(l."quantity"))::text END AS "quantity",
               CASE WHEN count(${raw(value)}) = count(*) THEN trim_scale(sum(${raw(value)}))::text END AS "value",
               min(l."unit" COLLATE "C") AS "unit"
          FROM ${stockRows(ctx, read.datasetId)} AND l."itemCode" = ANY (${[...read.itemCodes]}::text[])
         GROUP BY 1, 2
         ORDER BY 1 COLLATE "C", 2 COLLATE "C"
         LIMIT ${COMPARISON_LIST_ROWS_MAX + 1}`;
}

/** The movements of these items on these days, by item, place, day, flow and whether their type is ticked. */
export interface MoveRow {
    itemCode: string;
    place: string;
    onDate: string;
    flow: 'IN' | 'OUT' | 'TRANSFER';
    ticked: boolean;
    lines: number;
    quantity: string;
    value: string | null;
    units: string[];
}

export function comparisonMovesSql(ctx: Ctx, read: { datasetIds: readonly string[]; itemCodes: readonly string[]; from: string; to: string; leftOut: readonly (string | null)[]; byPlace: boolean }): Prisma.Sql {
    const value = valueSql(DATASET_KIND_SPECS.STOCK_MOVEMENTS.value!);
    const leftOutNamed = read.leftOut.filter((type) => type !== null);
    const leftOutNone = read.leftOut.includes(null);
    return sql`
        SELECT r."itemCode", ${raw(read.byPlace ? `COALESCE(r."warehouse", '')` : `''::text`)} AS "place", to_char(r."onDate", 'YYYY-MM-DD') AS "onDate", r."flow",
               (r."movementType" = ANY (${leftOutNamed}::text[]) OR (${leftOutNone} AND r."movementType" IS NULL)) AS "ticked",
               count(*)::int AS "lines", trim_scale(sum(r."quantity"))::text AS "quantity",
               CASE WHEN count(${raw(value)}) = count(*) THEN trim_scale(sum(${raw(value)}))::text END AS "value",
               COALESCE(array_agg(DISTINCT r."unit") FILTER (WHERE r."unit" IS NOT NULL), '{}') AS "units"
          FROM ${movementRows(ctx, read.datasetIds)}
           AND r."itemCode" = ANY (${[...read.itemCodes]}::text[])
           AND r."onDate" BETWEEN ${raw(`DATE '${isoDay(read.from)}'`)} AND ${raw(`DATE '${isoDay(read.to)}'`)}
           AND r."flow" IN ('IN', 'OUT', 'TRANSFER')
         GROUP BY 1, 2, 3, 4, 5
         ORDER BY 1 COLLATE "C", 2 COLLATE "C", 3, 4, 5
         LIMIT ${COMPARISON_MOVE_ROWS_MAX + 1}`;
}

/** The last day any of these files has a movement that moves something on. */
export function comparisonLastDaySql(ctx: Ctx, datasetIds: readonly string[]): Prisma.Sql {
    return sql`
        SELECT to_char(max(r."onDate"), 'YYYY-MM-DD') AS "lastDay"
          FROM ${movementRows(ctx, datasetIds)} AND r."flow" IN ('IN', 'OUT') AND r."quantity" <> 0`;
}

// ─── What is kept ───

/** The columns of a row of a comparison, in the order `AuditInventoryRunRepository` keeps them. */
export const COMPARISON_COLUMNS = ['outcome', 'rank', 'itemCode', 'itemName', 'productGroup', 'unit', 'quantity', 'value', 'signs', 'whyNot', 'countLineId', 'movedQuantity', 'adjustedQuantity', 'edgeOn', 'atListDay', 'listQuantity', 'listValue', 'comparedBy'] as const;

/** One row as it is kept. Amounts are decimal text, days `YYYY-MM-DD`. */
export interface ComparisonRowToKeep {
    outcome: string;
    rank: number;
    itemCode: string | null;
    itemName: string | null;
    productGroup: string | null;
    unit: string | null;
    quantity: string | null;
    value: string | null;
    signs: string[];
    whyNot: string | null;
    countLineId: string;
    movedQuantity: string | null;
    adjustedQuantity: string | null;
    edgeOn: string | null;
    atListDay: string | null;
    listQuantity: string | null;
    listValue: string | null;
    comparedBy: string | null;
}

/**
 * `figures` and `listed` of a comparison worked out before, to stand after `WITH`: a
 * count has at most a thousand lines, so its rules run in the program and not here.
 */
export function comparisonResultsSql(figures: object, rows: readonly ComparisonRowToKeep[]): Prisma.Sql {
    return sql`
        figures AS (SELECT ${JSON.stringify(figures)}::jsonb AS "figures"),
        listed AS (
            SELECT t."outcome", t."rank", t."itemCode", t."itemName", t."productGroup", t."unit", t."quantity", t."value", t."signs", t."whyNot",
                   t."countLineId", t."movedQuantity", t."adjustedQuantity", t."edgeOn", t."atListDay", t."listQuantity", t."listValue", t."comparedBy"
              FROM jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) AS t(
                   "outcome" text, "rank" int, "itemCode" text, "itemName" text, "productGroup" text, "unit" text, "quantity" numeric, "value" numeric, "signs" text[], "whyNot" text,
                   "countLineId" text, "movedQuantity" numeric, "adjustedQuantity" numeric, "edgeOn" date, "atListDay" numeric, "listQuantity" numeric, "listValue" numeric, "comparedBy" text))`;
}
