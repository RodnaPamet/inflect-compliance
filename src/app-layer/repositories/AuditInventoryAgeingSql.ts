/**
 * THE CALCULATION OF AN AGEING, in SQL (Infleqt Audit 7d): the rules of
 * `lib/audit-inventory/ageing.ts` over a whole stock list and up to five files of its
 * movements, or over the list's own last-movement date. It only reads the client's data,
 * and only what is COMPLETE with its rows (`tests/guards/audit-dataset-single-write-seam.test.ts`);
 * whoever keeps what it finds puts it before their own statement, so a run and its rows
 * are one statement (`AuditInventoryRunRepository.add`).
 *
 *   - A ticked movement type is in no date and no quantity; nor is a line after the
 *     list's day, a transfer, an opening balance, or a line that moves nothing.
 *   - The receipts are counted back only for the items step 1 does not already call
 *     moving: no receipt makes an item older, so for the others it would be work for nothing.
 *   - `rounded` divides exactly, half away from zero, as the valuation's does.
 */
import { Prisma } from '@prisma/client';
import { DATASET_KIND_SPECS, valueSql } from '@/lib/audit-datasets/kinds';
import { RESULTS_LISTED_MAX } from '@/lib/audit-inventory/runs';
import { YEAR_DAYS, type AgeingParameters } from '@/lib/audit-inventory/ageing';
import type { RequestContext } from '../types';

type Ctx = Pick<RequestContext, 'tenantId'>;
const { sql, raw, empty } = Prisma;

export interface AgeingToRun {
    stockDatasetId: string;
    /** `YYYY-MM-DD`. */
    listDay: string;
    parameters: AgeingParameters;
    /** Of movements: the first day the files cover together, and over how many days years of stock are worked out (null: fewer than 90). */
    firstDay: string | null;
    yearDays: number | null;
    /** The data has opening balances, or its first day's receipts are taken as such (`firstDayAsOpening`). */
    hasOpenings: boolean;
    firstDayAsOpening: boolean;
}

/** A day that was checked, as the literal it is put into the statement as. */
function isoDay(day: string): string {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error('not a day');
    return day;
}
function whole(value: number, most: number): string {
    if (!Number.isInteger(value) || value < 0 || value > most) throw new Error('not a number of days');
    return String(value);
}
function decimal(amount: string): string {
    if (!/^\d{1,20}(?:\.\d{1,6})?$/.test(amount)) throw new Error('not an amount');
    return amount;
}

/** `amount × times ÷ (pieces × by)` in whole millionths, half away from zero; all of them above zero. */
const rounded = (amount: string, times: string, pieces: string, by: string) => `(div(${amount} * (2000000::numeric * ${times}) + ${pieces} * ${by}, ${pieces} * (2::numeric * ${by})) * 0.000001)`;
const text = (amount: string) => `trim_scale(COALESCE(${amount}, 0))::text`;

/** The rows of the files of movements that may be read. */
const movementRows = (ctx: Ctx, datasetIds: readonly string[]) => sql`
    "AuditDatasetMovementRow" r WHERE r."tenantId" = ${ctx.tenantId} AND r."datasetId" = ANY (${[...datasetIds]}::text[])
      AND (SELECT count(*) FROM "AuditDataset" d WHERE d."tenantId" = ${ctx.tenantId} AND d."id" = ANY (${[...datasetIds]}::text[])
              AND d."datasetKind" = 'STOCK_MOVEMENTS' AND d."status" = 'COMPLETE' AND d."linesRemovedAt" IS NULL) = ${datasetIds.length}`;

/** The columns of a row, in the order `AuditInventoryRunRepository` keeps them. */
export const AGEING_COLUMNS = ['outcome', 'rank', 'itemCode', 'itemName', 'productGroup', 'unit', 'quantity', 'value', 'signs', 'whyNot', 'lastOutOn', 'lastMovementOn', 'agedFromOn', 'ageDays', 'ageAtLeast', 'receivedSince', 'issuedInYear', 'yearsOfStock'] as const;

/**
 * Everything up to what is kept: `figures`, one row (`AgeingFigures`), and `listed`, the
 * largest of each outcome by what the client carries them at, with the columns of
 * `AGEING_COLUMNS`. To stand after `WITH`.
 */
export function ageingSql(ctx: Ctx, run: AgeingToRun): Prisma.Sql {
    const { stockDatasetId, parameters } = run;
    const { groups, source, slowDays, obsoleteDays, yearsLimit } = parameters;
    const named = groups?.filter((group) => group !== null) ?? [];
    const withoutGroup = groups?.includes(null) ?? false;
    const day = `DATE '${isoDay(run.listDay)}'`;
    const [slow, obsolete, limit] = [whole(slowDays, 3_650), whole(obsoleteDays, 3_650), decimal(yearsLimit)];
    const fromList = source.from === 'LIST';

    const list = sql`
        list AS MATERIALIZED (
            SELECT i."itemCode" AS "code", i."quantity", i."value", i."unitVariants" > 1 AS "several",
                   i."valueRows" IS DISTINCT FROM i."rowCount" OR i."value" IS NULL AS "unknown",
                   i."lastMovementOn" AS "listMoved", COALESCE(i."lastMovementRows", 0) <> i."rowCount" AS "listMissing"
              FROM "AuditDatasetItem" i
             WHERE i."tenantId" = ${ctx.tenantId} AND i."datasetId" = ${stockDatasetId}
               AND EXISTS (SELECT 1 FROM "AuditDataset" d WHERE d."tenantId" = ${ctx.tenantId} AND d."id" = ${stockDatasetId}
                              AND d."datasetKind" = 'STOCK_LIST' AND d."status" = 'COMPLETE' AND d."summaryStatus" = 'READY')
               ${groups === null ? empty : sql`AND (i."productGroup" = ANY (${named}::text[]) OR (${withoutGroup} AND i."productGroup" IS NULL))`})`;

    let moved: Prisma.Sql;
    let aged: string;
    if (source.from === 'MOVEMENTS') {
        const leftOutNamed = source.leftOut.filter((type) => type !== null);
        const leftOutNone = source.leftOut.includes(null);
        const ticked = sql`(r."movementType" = ANY (${leftOutNamed}::text[]) OR (${leftOutNone} AND r."movementType" IS NULL))`;
        const firstDay = isoDay(run.firstDay!);
        const asOpening = run.firstDayAsOpening ? `(r."flow" = 'IN' AND r."onDate" = DATE '${firstDay}')` : 'false';
        const yearFrom = run.yearDays === null ? null : `${day} - ${Number(whole(run.yearDays, YEAR_DAYS)) - 1}`;
        const value = valueSql(DATASET_KIND_SPECS.STOCK_MOVEMENTS.value!);
        moved = sql`,
        lines AS MATERIALIZED (
            SELECT r."itemCode" AS "code", r."lineNo", r."onDate", r."flow", r."quantity", ${ticked} AS "ticked", ${raw(asOpening)} AS "opening", ${raw(value)} AS "worth"
              FROM ${movementRows(ctx, source.datasetIds)}
               AND r."itemCode" IN (SELECT "code" FROM list)),
        moves AS MATERIALIZED (
            SELECT l."code",
                   max(l."onDate") FILTER (WHERE l."flow" = 'OUT' AND l."quantity" < 0 AND l."onDate" <= ${raw(day)} AND NOT l."ticked") AS "lastOut",
                   max(l."onDate") FILTER (WHERE l."flow" = 'IN' AND l."quantity" > 0 AND l."onDate" <= ${raw(day)} AND NOT l."ticked" AND NOT l."opening") AS "lastIn",
                   min(l."onDate") FILTER (WHERE l."flow" = 'IN' AND l."quantity" > 0 AND l."onDate" <= ${raw(day)} AND NOT l."ticked" AND NOT l."opening") AS "firstIn",
                   bool_or(l."flow" = 'OPENING' OR l."opening") AS "hasOpening",
                   ${yearFrom === null ? sql`NULL::numeric` : sql`-sum(l."quantity") FILTER (WHERE l."flow" = 'OUT' AND l."quantity" < 0 AND l."onDate" BETWEEN ${raw(yearFrom)} AND ${raw(day)} AND NOT l."ticked")`} AS "issued",
                   bool_or(l."flow" IN ('IN', 'OUT') AND l."quantity" <> 0 AND l."onDate" > ${raw(day)} AND NOT l."ticked") AS "after"
              FROM lines l
             GROUP BY l."code"),
        leftOut AS (
            SELECT count(*)::int AS "lines", sum(abs(l."quantity")) AS "quantity", sum(abs(l."worth")) AS "value"
              FROM lines l WHERE l."ticked" AND l."flow" IN ('IN', 'OUT') AND l."onDate" <= ${raw(day)}),
        first AS (
            SELECT i.*, m."lastOut", m."lastIn", m."firstIn", COALESCE(m."hasOpening", false) AS "hasOpening", m."issued", COALESCE(m."after", false) AS "after",
                   CASE WHEN ${source.basis === 'LAST_ISSUE'} AND NOT i."several" THEN m."lastOut" ELSE greatest(m."lastIn", m."lastOut") END AS "byBasis"
              FROM list i LEFT JOIN moves m ON m."code" = i."code"
            OFFSET 0),
        step1 AS (
            SELECT f.*,
                   COALESCE(f."byBasis", CASE WHEN ${run.hasOpenings} AND NOT f."hasOpening" THEN f."firstIn" END, DATE '${raw(firstDay)}' - 1) AS "from1",
                   f."byBasis" IS NULL AND NOT (${run.hasOpenings} AND NOT f."hasOpening" AND f."firstIn" IS NOT NULL) AS "atLeast1"
              FROM first f
            OFFSET 0),
        counted AS (
            SELECT c."code", max(c."onDate") FILTER (WHERE c."upTo" >= c."needed" AND c."upTo" - c."quantity" < c."needed") AS "covered",
                   sum(c."quantity") FILTER (WHERE c."onDate" > c."from1") AS "since"
              FROM (SELECT l."code", l."onDate", l."quantity", s."quantity" AS "needed", s."from1",
                           sum(l."quantity") OVER (PARTITION BY l."code" ORDER BY l."onDate" DESC, l."lineNo" DESC ROWS UNBOUNDED PRECEDING) AS "upTo"
                      FROM lines l
                      JOIN step1 s ON s."code" = l."code"
                     WHERE l."flow" = 'IN' AND l."quantity" > 0 AND l."onDate" <= ${raw(day)} AND NOT l."ticked" AND NOT l."opening"
                       AND NOT s."several" AND s."quantity" > 0 AND (s."atLeast1" OR ${raw(day)} - s."from1" >= ${raw(slow)})) c
             GROUP BY c."code"),
        dated AS (
            SELECT s.*, CASE WHEN k."covered" > s."from1" THEN k."covered" ELSE s."from1" END AS "agedFrom",
                   s."atLeast1" AND NOT COALESCE(k."covered" > s."from1", false) AS "atLeast",
                   CASE WHEN k."covered" IS NULL THEN NULLIF(k."since", 0) END AS "receivedSince",
                   ${run.yearDays === null ? sql`NULL::numeric` : sql`CASE WHEN NOT s."several" THEN s."issued" END`} AS "issuedInYear",
                   ${run.yearDays === null ? sql`NULL::numeric` : sql`CASE WHEN NOT s."several" AND s."issued" > 0 AND s."quantity" > 0 THEN ${raw(rounded('s."quantity"', whole(run.yearDays, YEAR_DAYS), 's."issued"', String(YEAR_DAYS)))} END`} AS "years",
                   NULL::text AS "listWhy"
              FROM step1 s LEFT JOIN counted k ON k."code" = s."code"
            OFFSET 0)`;
        aged = `d."lastOut" AS "lastOutOn", greatest(d."lastIn", d."lastOut") AS "lastMovementOn"`;
    } else {
        moved = sql`,
        dated AS (
            SELECT i.*, NULL::date AS "lastOut", false AS "after", i."listMoved" AS "agedFrom", false AS "atLeast", NULL::numeric AS "receivedSince", NULL::numeric AS "issuedInYear", NULL::numeric AS "years",
                   CASE WHEN i."listMissing" OR i."listMoved" IS NULL THEN 'LAST_MOVEMENT_MISSING' WHEN i."listMoved" > ${raw(day)} THEN 'DATE_AFTER_LIST_DAY' END AS "listWhy"
              FROM list i
            OFFSET 0)`;
        aged = `NULL::date AS "lastOutOn", d."listMoved" AS "lastMovementOn"`;
    }

    const judged = raw(`,
        judged AS MATERIALIZED (
            SELECT j.*,
                   CASE WHEN j."whyNot" IS NOT NULL THEN 'NOT_TESTED'
                        WHEN j."ageDays" >= ${obsolete} THEN 'OBSOLETE'
                        WHEN j."ageDays" >= ${slow} THEN 'SLOW'
                        WHEN j."years" > ${limit} THEN 'MANY_YEARS_OF_STOCK'
                        WHEN j."atLeast" THEN 'NOT_TESTED' END AS "found",
                   CASE WHEN j."whyNot" IS NOT NULL THEN j."whyNot"
                        WHEN j."ageDays" < ${slow} AND COALESCE(j."years" <= ${limit}, true) AND j."atLeast" THEN 'MOVEMENTS_TOO_SHORT' END AS "why"
              FROM (SELECT d.*, ${aged},
                           CASE WHEN d."quantity" IS NULL OR d."quantity" < 0 THEN 'QUANTITY_NOT_POSITIVE' ELSE d."listWhy" END AS "whyNot",
                           CASE WHEN d."quantity" > 0 AND d."listWhy" IS NULL THEN ${day} - d."agedFrom" END AS "ageDays"
                      FROM dated d
                     WHERE d."quantity" IS DISTINCT FROM 0) j)`);

    const some = (where: string) => `count(*) FILTER (WHERE ${where})::int`;
    const itemsAt = (where: string) => `jsonb_build_object('items', ${some(where)}, 'value', ${text(`sum("value") FILTER (WHERE ${where})`)})`;
    const found = (outcome: string) => `'${outcome}', ${itemsAt(`"found" = '${outcome}'`)}`;
    const figures = raw(`,
        figures AS (
            SELECT jsonb_build_object(
                'all', ${itemsAt('true')},
                'nothingInStock', (SELECT count(*)::int FROM list WHERE "quantity" = 0),
                'moving', ${itemsAt('"found" IS NULL')},
                'found', jsonb_build_object(${found('OBSOLETE')}, ${found('SLOW')}, ${found('MANY_YEARS_OF_STOCK')}),
                'obsoleteUnknown', ${itemsAt(`"found" = 'SLOW' AND "atLeast"`)},
                'atLeast', ${some('"atLeast" AND "whyNot" IS NULL')},
                'notTested', (SELECT COALESCE(jsonb_agg(jsonb_build_object('why', y."why", 'items', y."items", 'value', ${text('y."value"')}) ORDER BY y."why"), '[]') FROM (SELECT "why", count(*)::int AS "items", sum("value") AS "value" FROM judged WHERE "found" = 'NOT_TESTED' GROUP BY 1) y),
                'unknown', ${some('"unknown"')},
                'leftOut', ${fromList ? 'NULL::jsonb' : `(SELECT jsonb_build_object('lines', "lines", 'quantity', ${text('"quantity"')}, 'value', ${text('"value"')}) FROM leftOut)`},
                'movedAfter', ${some('"after"')},
                'firstDay', ${fromList ? 'NULL::text' : `'${isoDay(run.firstDay!)}'`},
                'lastDay', ${fromList ? 'NULL::text' : `(SELECT max("onDate")::text FROM lines WHERE "flow" IN ('IN', 'OUT') AND "quantity" <> 0)`},
                'yearDays', ${run.yearDays === null ? 'NULL::int' : whole(run.yearDays, YEAR_DAYS)},
                'listed', jsonb_build_object(${['OBSOLETE', 'SLOW', 'MANY_YEARS_OF_STOCK', 'NOT_TESTED'].map((outcome) => `'${outcome}', least(${some(`"found" = '${outcome}'`)}, ${RESULTS_LISTED_MAX})`).join(', ')})
              ) AS "figures" FROM judged)`);

    const largest = (outcome: string) => `
            (SELECT '${outcome}' AS "outcome", row_number() OVER ()::int AS "rank", t.* FROM (SELECT * FROM judged WHERE "found" = '${outcome}' ORDER BY "value" DESC NULLS LAST, "code" COLLATE "C" LIMIT ${RESULTS_LISTED_MAX}) t)`;
    const called = sql`,
        called AS (SELECT i."itemCode", i."itemName", i."productGroup", i."unit" FROM "AuditDatasetItem" i WHERE i."tenantId" = ${ctx.tenantId} AND i."datasetId" = ${stockDatasetId})`;
    const listed = raw(`,
        listed AS (
            SELECT u."outcome", u."rank", u."code", n."itemName", n."productGroup", n."unit", u."quantity", u."value",
                   array_remove(ARRAY[CASE WHEN u."outcome" = 'SLOW' AND u."atLeast" THEN 'OBSOLETE_UNKNOWN' END, CASE WHEN u."several" THEN 'SEVERAL_UNITS' END,
                                      CASE WHEN u."after" THEN 'MOVED_AFTER_LIST_DAY' END, CASE WHEN u."unknown" THEN 'VALUE_INCOMPLETE' END], NULL) AS "signs",
                   -- What was not aged at all says only when it last moved.
                   u."why", u."lastOutOn", u."lastMovementOn",
                   CASE WHEN u."ageDays" IS NOT NULL THEN u."agedFrom" END, u."ageDays", u."atLeast" AND u."ageDays" IS NOT NULL,
                   CASE WHEN u."ageDays" IS NOT NULL THEN u."receivedSince" END, CASE WHEN u."ageDays" IS NOT NULL THEN u."issuedInYear" END, CASE WHEN u."ageDays" IS NOT NULL THEN u."years" END
              FROM (${['OBSOLETE', 'SLOW', 'MANY_YEARS_OF_STOCK', 'NOT_TESTED'].map(largest).join(' UNION ALL ')}) u
              JOIN called n ON n."itemCode" = u."code")`);

    return sql`${list}${moved}${judged}${figures}${called}${listed}`;
}

// ─── What the form and the run read first ───

/** The movement types of these files, with their flow, lines and quantity, for the auditor to tick those that are no purchase, use or sale. Null: no type. */
export function movementTypesSql(ctx: Ctx, datasetIds: readonly string[]): Prisma.Sql {
    return sql`
        SELECT r."movementType" AS "type", r."flow", count(*)::int AS "lines", trim_scale(sum(abs(r."quantity")))::text AS "quantity"
          FROM ${movementRows(ctx, datasetIds)}
         GROUP BY 1, 2
         ORDER BY count(*) DESC, r."movementType" COLLATE "C" NULLS LAST, r."flow"
         LIMIT 101`;
}

/** What the warnings of a run, and whether its first day's receipts are an opening balance, are said from. Days `YYYY-MM-DD`. */
export interface MovementFacts {
    lastLineOn: string | null;
    hasOpenings: boolean;
    /** Items to age: in the groups chosen, with a quantity above zero. */
    items: number;
    receivedOnFirstDay: number;
    onlyReceivedOnFirstDay: number;
    movedAfter: number;
}

export function movementFactsSql(ctx: Ctx, run: Omit<AgeingToRun, 'yearDays' | 'hasOpenings' | 'firstDayAsOpening'>): Prisma.Sql {
    const { stockDatasetId, parameters } = run;
    if (parameters.source.from !== 'MOVEMENTS') throw new Error('not from movements');
    const { groups, source } = parameters;
    const named = groups?.filter((group) => group !== null) ?? [];
    const withoutGroup = groups?.includes(null) ?? false;
    const leftOutNamed = source.leftOut.filter((type) => type !== null);
    const leftOutNone = source.leftOut.includes(null);
    const [day, firstDay] = [raw(`DATE '${isoDay(run.listDay)}'`), raw(`DATE '${isoDay(run.firstDay!)}'`)];
    return sql`
        WITH items AS MATERIALIZED (
            SELECT i."itemCode" AS "code", i."quantity"
              FROM "AuditDatasetItem" i
             WHERE i."tenantId" = ${ctx.tenantId} AND i."datasetId" = ${stockDatasetId}
               AND EXISTS (SELECT 1 FROM "AuditDataset" d WHERE d."tenantId" = ${ctx.tenantId} AND d."id" = ${stockDatasetId}
                              AND d."datasetKind" = 'STOCK_LIST' AND d."status" = 'COMPLETE' AND d."summaryStatus" = 'READY')
               ${groups === null ? empty : sql`AND (i."productGroup" = ANY (${named}::text[]) OR (${withoutGroup} AND i."productGroup" IS NULL))`}),
        lines AS MATERIALIZED (
            SELECT r."itemCode" AS "code", r."onDate", r."flow", r."quantity",
                   (r."movementType" = ANY (${leftOutNamed}::text[]) OR (${leftOutNone} AND r."movementType" IS NULL)) AS "ticked"
              FROM ${movementRows(ctx, source.datasetIds)}),
        first AS (
            SELECT l."code", bool_and(l."flow" = 'IN' AND l."quantity" > 0) AS "only"
              FROM lines l WHERE l."onDate" = ${firstDay} AND l."code" IN (SELECT "code" FROM items WHERE "quantity" > 0)
             GROUP BY l."code" HAVING bool_or(l."flow" = 'IN' AND l."quantity" > 0 AND NOT l."ticked"))
        SELECT (SELECT max("onDate")::text FROM lines WHERE "flow" IN ('IN', 'OUT') AND "quantity" <> 0) AS "lastLineOn",
               EXISTS (SELECT 1 FROM lines WHERE "flow" = 'OPENING') AS "hasOpenings",
               (SELECT count(*)::int FROM items WHERE "quantity" > 0) AS "items",
               (SELECT count(*)::int FROM first) AS "receivedOnFirstDay",
               (SELECT count(*)::int FROM first WHERE "only") AS "onlyReceivedOnFirstDay",
               (SELECT count(DISTINCT l."code")::int FROM lines l JOIN items i ON i."code" = l."code"
                 WHERE i."quantity" <> 0 AND l."flow" IN ('IN', 'OUT') AND l."quantity" <> 0 AND l."onDate" > ${day} AND NOT l."ticked") AS "movedAfter"`;
}
