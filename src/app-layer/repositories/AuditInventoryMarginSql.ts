/**
 * THE CALCULATION OF A MARGIN, in SQL (Infleqt Audit 8a): the rules of
 * `lib/audit-inventory/margin.ts` over a whole file of sales and, beside it, a file of
 * purchase costs. It only reads the client's data, and only what is COMPLETE with its
 * rows; whoever keeps what it finds puts it before their own statement
 * (`AuditInventoryRunRepository.add`), so a run and its rows are one statement.
 *
 *   - Every line is read once, into `costed`; everything after it adds up what that holds.
 *   - Each amount is rounded once, per line, to whole millionths, half away from zero, and
 *     `div` divides exactly: Postgres's own `/` keeps a number of digits that depends on its
 *     operands, and rounding that again can end one millionth away.
 *   - An item's name, group and unit are those of its latest line that gives one, found as
 *     the greatest of [day, line, text] without sorting the lines. A group's figures add up
 *     each line under its own group.
 *   - What is kept of a product is joined to its periods by a hash, never a loop: each layer
 *     is a CTE the planner takes for one row (`AuditInventoryRunRepository.prepare`).
 */
import { Prisma } from '@prisma/client';
import { DATASET_KIND_SPECS, valueSql, type DatasetKind } from '@/lib/audit-datasets/kinds';
import { UNIT_KEY } from '@/lib/audit-datasets/summaries';
import { MARGIN_FOUND, MARGIN_GROUPS_SHOWN, MARGIN_LISTED_MAX, type MarginParameters, type MarginPeriod } from '@/lib/audit-inventory/margin';
import type { StoredResult } from './AuditInventoryRunRepository';
import type { RequestContext } from '../types';

type Ctx = Pick<RequestContext, 'tenantId'>;
const { sql, raw, empty } = Prisma;

export interface MarginToRun {
    salesDatasetId: string;
    /** `YYYY-MM-DD`: the days the sales cover. Null first day: from their first line. */
    coverFrom: string | null;
    coverTo: string;
    parameters: MarginParameters;
    /** From the purchases' currency into the sales' (`rateBetween`). Null without purchases. */
    purchaseRate: { up: string; down: string } | null;
    /** What makes a margin thin and a move sharp (8b). */
    thresholds: { thinPercent: string; sharpPoints: string };
}

export const MARGIN_COLUMNS = [
    'outcome',
    'rank',
    'itemCode',
    'itemName',
    'productGroup',
    'unit',
    'quantity',
    'value',
    'cost',
    'margin',
    'lines',
    'revenueLines',
    'costedLines',
    'purchaseCostedLines',
    'periods',
    'signs',
    'shortfall',
    'belowCostLines',
    'movedFromOn',
    'movedToOn',
] as const satisfies readonly (keyof StoredResult)[];

const STEP: Readonly<Record<MarginPeriod, { unit: string; step: string }>> = {
    MONTH: { unit: 'month', step: '1 month' },
    QUARTER: { unit: 'quarter', step: '3 months' },
    YEAR: { unit: 'year', step: '1 year' },
};

/** A number the auditor gave, checked by its schema to be a plain decimal. */
const decimal = (value: string) => {
    if (!/^-?\d+(\.\d+)?$/.test(value)) throw new Error('Not a decimal');
    return `${value}::numeric`;
};

/** `numerator ÷ denominator` in whole millionths, half away from zero; the denominator above zero. */
const divided = (numerator: string, denominator: string) => `(div(2000000 * (${numerator}) + sign(${numerator}) * (${denominator}), 2 * (${denominator})) * 0.000001)`;
const text = (amount: string) => `trim_scale(${amount})::text`;
/** The latest line's text, of those that give one. `LATEST_TEXT` reads it. */
const latestText = (column: string) => `max(ARRAY[to_char("onDate", 'YYYYMMDD'), lpad("lineNo"::text, 10, '0'), ${column}]) FILTER (WHERE ${column} IS NOT NULL)`;

const rowsOf = (ctx: Ctx, kind: DatasetKind, datasetId: string) => sql`
    ${raw(`"${DATASET_KIND_SPECS[kind].table}"`)} r WHERE r."tenantId" = ${ctx.tenantId} AND r."datasetId" = ${datasetId}
      AND EXISTS (SELECT 1 FROM "AuditDataset" d WHERE d."tenantId" = ${ctx.tenantId} AND d."id" = ${datasetId}
                     AND d."datasetKind" = ${kind} AND d."status" = 'COMPLETE' AND d."linesRemovedAt" IS NULL)`;

/** The figures of the lines under one grouping, as `MarginFigure` holds them. */
const FIGURE_COLUMNS = `count(*)::int AS "lines", count("revenue")::int AS "revenueLines", count("cost")::int AS "costedLines",
    (count(*) FILTER (WHERE "source" = 'PURCHASE_AVERAGE'))::int AS "purchaseCostedLines",
    COALESCE(sum("quantity"), 0) AS "quantity", COALESCE(sum("revenue"), 0) AS "revenue", COALESCE(sum("cost"), 0) AS "cost"`;
/** The same, over rows that are already figures. */
const SUMMED_COLUMNS = `sum("lines")::int AS "lines", sum("revenueLines")::int AS "revenueLines", sum("costedLines")::int AS "costedLines",
    sum("purchaseCostedLines")::int AS "purchaseCostedLines", sum("quantity") AS "quantity", sum("revenue") AS "revenue", sum("cost") AS "cost"`;
/**
 * 8H: the lines' values as filed (before VAT comes off) and their own costs (before a purchase
 * average), added up beside the figures, so what the run read can be held to what the import summed.
 */
const FILED_COLUMNS = `COALESCE(sum("filed"), 0) AS "filed", count("filed")::int AS "filedLines", COALESCE(sum("own"), 0) AS "own", count("own")::int AS "ownLines"`;
const SUMMED_FILED = `COALESCE(sum("filed"), 0) AS "filed", COALESCE(sum("filedLines"), 0)::int AS "filedLines", COALESCE(sum("own"), 0) AS "own", COALESCE(sum("ownLines"), 0)::int AS "ownLines"`;
/** A figure as JSON from the columns of `at`, with its margin only when every line has a revenue and a cost. */
function figureJson(at: string, extra = ''): string {
    const c = (column: string) => `${at}."${column}"`;
    return `jsonb_build_object(${extra}'lines', ${c('lines')}, 'revenueLines', ${c('revenueLines')}, 'costedLines', ${c('costedLines')}, 'purchaseCostedLines', ${c('purchaseCostedLines')},
    'quantity', ${text(c('quantity'))}, 'revenue', ${text(c('revenue'))}, 'cost', ${text(c('cost'))},
    'margin', CASE WHEN ${c('revenueLines')} = ${c('lines')} AND ${c('costedLines')} = ${c('lines')} THEN ${text(`${c('revenue')} - ${c('cost')}`)} END)`;
}
/** Of a line that is a sale (not a return), whether it sold for less than its own cost. */
const BELOW = `"quantity" > 0 AND "revenue" IS NOT NULL AND "cost" IS NOT NULL AND "revenue" < "cost"`;
/** A margin of every line, as `figureJson` and the rows give it. */
const WHOLE = (at: string) => `${at}."revenueLines" = ${at}."lines" AND ${at}."costedLines" = ${at}."lines"`;

/** A product group as a key a hash join can use: the lines without one are apart from every named group. */
const groupKey = (at: string) => `(${at}."group" IS NULL), COALESCE(${at}."group", '')`;

/** Revenue without VAT, rounded once per line. */
function revenueOf(vatRate: string | null): string {
    const value = valueSql(DATASET_KIND_SPECS.SALES_LINES.value!);
    return vatRate === null ? value : divided(`${value} * 100`, `100 + ${decimal(vatRate)}`);
}

/** The purchases of each item in each period: what they cost in all and how many were bought. */
function bought(ctx: Ctx, { parameters, purchaseRate }: MarginToRun, unit: string): Prisma.Sql {
    if (parameters.purchases === null) return empty;
    const value = valueSql(DATASET_KIND_SPECS.PURCHASE_COSTS.value!);
    return sql`, bought AS (
        SELECT "itemCode" COLLATE "C" AS "code", date_trunc(${unit}, "onDate"::timestamp)::date AS "p",
               sum("quantity") AS "q", sum(${raw(value)}) AS "v", count(DISTINCT ${raw(UNIT_KEY)}) AS "units", max(NULLIF(${raw(UNIT_KEY)}, '')) COLLATE "C" AS "unitKey"
          FROM ${rowsOf(ctx, 'PURCHASE_COSTS', parameters.purchases.datasetId)} AND "quantity" > 0 AND ${raw(value)} IS NOT NULL
         GROUP BY 1, 2)`;
}

/** A line's cost from the period's purchases: quantity × their value ÷ their quantity, in the sales' currency and without VAT. */
function averageCost({ parameters, purchaseRate }: MarginToRun): string {
    if (parameters.purchases === null) return 'NULL::numeric';
    const rate = purchaseRate!;
    const vat = parameters.purchases.vatRate;
    const numerator = `s."quantity" * b."v" * ${decimal(rate.up)}${vat === null ? '' : ' * 100'}`;
    const denominator = `b."q" * ${decimal(rate.down)}${vat === null ? '' : ` * (100 + ${decimal(vat)})`}`;
    // One unit, the sales line's or none: an item bought by the box and sold by the piece has no average.
    return `CASE WHEN b."q" > 0 AND b."units" <= 1 AND (b."unitKey" IS NULL OR s."unitKey" IS NULL OR b."unitKey" = s."unitKey") THEN ${divided(numerator, denominator)} END`;
}

/**
 * The calculation, as `AuditInventoryRunRepository.add` puts it after `WITH`: ending in
 * `figures`, one row, and `listed`, the products kept, in `MARGIN_COLUMNS`' order.
 */
export function marginSql(ctx: Ctx, run: MarginToRun): Prisma.Sql {
    const { parameters, coverFrom, coverTo, thresholds } = run;
    const [thin, sharp] = [decimal(thresholds.thinPercent), decimal(thresholds.sharpPoints)];
    const { unit, step } = STEP[parameters.period];
    const { groups } = parameters;
    const named = groups?.filter((group) => group !== null) ?? [];
    const withoutGroup = groups?.includes(null) ?? false;
    const joinBought = parameters.purchases === null ? empty : sql`LEFT JOIN bought b ON b."code" = s."code" AND b."p" = s."p"`;
    const average = averageCost(run);
    return sql`
        sold AS (
            SELECT "itemCode" COLLATE "C" AS "code", date_trunc(${unit}, "onDate"::timestamp)::date AS "p", "onDate", "lineNo", "quantity",
                   ${raw(revenueOf(parameters.vatRate))} AS "revenue", ${raw(valueSql(DATASET_KIND_SPECS.SALES_LINES.costValue!))} AS "own",
                   ${raw(valueSql(DATASET_KIND_SPECS.SALES_LINES.value!))} AS "filed",
                   "itemName", "productGroup" COLLATE "C" AS "group", "unit", NULLIF(${raw(UNIT_KEY)}, '') COLLATE "C" AS "unitKey"
              FROM ${rowsOf(ctx, 'SALES_LINES', run.salesDatasetId)}
               ${groups === null ? empty : sql`AND ("productGroup" = ANY (${named}::text[]) OR (${withoutGroup} AND "productGroup" IS NULL))`}
            OFFSET 0)
        ${bought(ctx, run, unit)},
        costed AS (
            SELECT s.*, COALESCE(s."own", ${raw(average)}) AS "cost",
                   CASE WHEN s."own" IS NOT NULL THEN 'LINE' WHEN ${raw(average)} IS NOT NULL THEN 'PURCHASE_AVERAGE' END AS "source"
              FROM sold s ${joinBought} OFFSET 0),
        cells AS (
            SELECT "code", "p", ${raw(FIGURE_COLUMNS)},
                   (count(*) FILTER (WHERE ${raw(BELOW)}))::int AS "belowLines", COALESCE(sum("cost" - "revenue") FILTER (WHERE ${raw(BELOW)}), 0) AS "belowBy",
                   ${raw(FILED_COLUMNS)},
                   ${raw(latestText('"itemName"'))} AS "nameAt", ${raw(latestText('"group"'))} AS "groupAt", ${raw(latestText('"unit"'))} AS "unitAt"
              FROM costed GROUP BY "code", "p" OFFSET 0),
        items AS (
            SELECT "code", ${raw(SUMMED_COLUMNS)}, ${raw(SUMMED_FILED)}, sum("belowLines")::int AS "belowLines", sum("belowBy") AS "belowBy", (max("nameAt"))[3] AS "name", (max("groupAt"))[3] AS "group", (max("unitAt"))[3] AS "unit",
                   row_number() OVER (ORDER BY sum("revenue") DESC, "code") AS "rank"
              FROM cells GROUP BY "code" OFFSET 0),
        kept AS (SELECT * FROM items WHERE "rank" <= ${MARGIN_LISTED_MAX} OFFSET 0),
        spans AS (
            SELECT g::date AS "startOn", (g + ${step}::interval - interval '1 day')::date AS "endOn"
              FROM (SELECT COALESCE(${coverFrom}::date, (SELECT min("onDate") FROM sold)) AS "from") f,
                   generate_series(date_trunc(${unit}, f."from"::timestamp), date_trunc(${unit}, ${coverTo}::date::timestamp), ${step}::interval) g),
        -- 8b: what each product is found to be, the shortfall being what a decision speaks of.
        losses AS (SELECT "code", "cost" - "revenue" AS "shortfall" FROM items i WHERE ${raw(WHOLE('i'))} AND "revenue" < "cost" OFFSET 0),
        thins AS (
            SELECT "code", ${raw(divided(`${thin} * "revenue" - 100 * ("revenue" - "cost")`, '100'))} AS "shortfall"
              FROM items i WHERE ${raw(WHOLE('i'))} AND "revenue" > 0 AND "revenue" >= "cost" AND 100 * ("revenue" - "cost") < ${raw(thin)} * "revenue" OFFSET 0),
        belows AS (SELECT "code", "belowBy" AS "shortfall", "belowLines" FROM items WHERE "belowLines" > 0 OFFSET 0),
        pairs AS (SELECT "startOn" AS "p", lag("startOn") OVER (ORDER BY "startOn") AS "q" FROM spans),
        moves AS (
            SELECT DISTINCT ON (a."code") a."code", pr."q" AS "fromOn", pr."p" AS "toOn",
                   (a."revenue" - a."cost") - ${raw(divided('(b."revenue" - b."cost") * a."revenue"', 'b."revenue"'))} AS "shortfall"
              FROM pairs pr JOIN cells a ON a."p" = pr."p" JOIN cells b ON b."code" = a."code" AND b."p" = pr."q"
             WHERE ${raw(WHOLE('a'))} AND ${raw(WHOLE('b'))} AND a."revenue" > 0 AND b."revenue" > 0
               AND abs((a."revenue" - a."cost") * b."revenue" - (b."revenue" - b."cost") * a."revenue") * 100 >= ${raw(sharp)} * a."revenue" * b."revenue"
             ORDER BY a."code", abs((a."revenue" - a."cost") / a."revenue" - (b."revenue" - b."cost") / b."revenue") DESC, pr."p"),
        found AS (
            SELECT f.*, row_number() OVER (PARTITION BY f."outcome" ORDER BY abs(f."shortfall") DESC, f."code") AS "rank",
                   count(*) OVER (PARTITION BY f."outcome") AS "items", sum(f."shortfall") OVER (PARTITION BY f."outcome") AS "sum"
              FROM (SELECT 'NEGATIVE' AS "outcome", "code", "shortfall", NULL::int AS "belowLines", NULL::date AS "fromOn", NULL::date AS "toOn" FROM losses
                    UNION ALL SELECT 'THIN', "code", "shortfall", NULL, NULL, NULL FROM thins
                    UNION ALL SELECT 'BELOW_COST', "code", "shortfall", "belowLines", NULL, NULL FROM belows
                    UNION ALL SELECT 'SHARP_MOVE', "code", "shortfall", NULL, "fromOn", "toOn" FROM moves) f OFFSET 0),
        keptFound AS (SELECT * FROM found WHERE "rank" <= ${MARGIN_LISTED_MAX} OFFSET 0),
        flagged AS (SELECT "code" FROM kept UNION SELECT "code" FROM keptFound),
        byPeriod AS (SELECT "p", ${raw(SUMMED_COLUMNS)} FROM cells GROUP BY "p" OFFSET 0),
        groupCells AS (SELECT "group", "p", ${raw(FIGURE_COLUMNS)} FROM costed GROUP BY "group", "p" OFFSET 0),
        byGroup AS (
            SELECT "group", ${raw(SUMMED_COLUMNS)}, row_number() OVER (ORDER BY sum("revenue") DESC, "group" NULLS LAST) AS "rank"
              FROM groupCells GROUP BY "group" OFFSET 0),
        -- 8c: how many products sold lines in each group, so its drill-down says what it lists of them.
        groupItems AS (SELECT "group", count(DISTINCT "code")::int AS "items" FROM costed GROUP BY "group" OFFSET 0),
        shownGroups AS (
            SELECT g."rank", jsonb_build_object('group', g."group", 'items', gi."items", 'all', ${raw(figureJson('g'))},
                   'periods', jsonb_agg(${raw(figureJson('c', `'startOn', c."p"::text, `))} ORDER BY c."p")) AS "json"
              FROM byGroup g JOIN groupCells c ON (${raw(groupKey('c'))}) = (${raw(groupKey('g'))})
                   JOIN groupItems gi ON (${raw(groupKey('gi'))}) = (${raw(groupKey('g'))})
             WHERE g."rank" <= ${MARGIN_GROUPS_SHOWN}
             GROUP BY g."rank", g."group", gi."items", g."lines", g."revenueLines", g."costedLines", g."purchaseCostedLines", g."quantity", g."revenue", g."cost"),
        others AS (SELECT count(*)::int AS "groups", ${raw(SUMMED_COLUMNS)} FROM byGroup WHERE "rank" > ${MARGIN_GROUPS_SHOWN}),
        whole AS (SELECT ${raw(SUMMED_COLUMNS)}, ${raw(SUMMED_FILED)}, count(*)::int AS "items" FROM items),
        figures AS (
            SELECT jsonb_build_object(
                'all', (SELECT ${raw(figureJson('w', `'items', w."items", 'groups', (SELECT count(*)::int FROM byGroup), `))} FROM whole w),
                'periods', (SELECT COALESCE(jsonb_agg(jsonb_build_object('startOn', s."startOn"::text, 'endOn', s."endOn"::text,
                                   'partial', s."startOn" < COALESCE(${coverFrom}::date, (SELECT min("onDate") FROM sold)) OR s."endOn" > ${coverTo}::date,
                                   'lines', COALESCE(b."lines", 0), 'revenueLines', COALESCE(b."revenueLines", 0), 'costedLines', COALESCE(b."costedLines", 0),
                                   'purchaseCostedLines', COALESCE(b."purchaseCostedLines", 0), 'quantity', ${raw(text('COALESCE(b."quantity", 0)'))},
                                   'revenue', ${raw(text('COALESCE(b."revenue", 0)'))}, 'cost', ${raw(text('COALESCE(b."cost", 0)'))},
                                   'margin', CASE WHEN COALESCE(b."revenueLines", 0) = COALESCE(b."lines", 0) AND COALESCE(b."costedLines", 0) = COALESCE(b."lines", 0)
                                                  THEN ${raw(text('COALESCE(b."revenue", 0) - COALESCE(b."cost", 0)'))} END)
                                   ORDER BY s."startOn"), '[]'::jsonb)
                              FROM spans s LEFT JOIN byPeriod b ON b."p" = s."startOn"),
                'groups', (SELECT COALESCE(jsonb_agg("json" ORDER BY "rank"), '[]'::jsonb) FROM shownGroups),
                'otherGroups', (SELECT CASE WHEN o."groups" > 0 THEN jsonb_build_object('groups', o."groups", 'all', ${raw(figureJson('o'))}) END FROM others o),
                'listed', (SELECT count(*)::int FROM kept),
                -- 8H: the file as it was read, through the same cells as every figure, for the page to reconcile to the import.
                'filed', (SELECT jsonb_build_object('lines', w."lines", 'valueLines', w."filedLines", 'value', ${raw(text('w."filed"'))},
                                 'ownCostLines', w."ownLines", 'ownCost', ${raw(text('w."own"'))}) FROM whole w),
                'found', jsonb_build_object(${raw(
                    MARGIN_FOUND.map(
                        (outcome) =>
                            `'${outcome}', (SELECT jsonb_build_object('items', COALESCE(max("items"), 0)::int, 'kept', count(*)::int, 'shortfall', ${text('COALESCE(max("sum"), 0)')}) FROM keptFound WHERE "outcome" = '${outcome}')`,
                    ).join(', '),
                )})) AS "figures"),
        keptCells AS (
            SELECT c."code", jsonb_agg(${raw(figureJson('c', `'startOn', c."p"::text, `))} ORDER BY c."p") AS "periods"
              FROM flagged k JOIN cells c ON c."code" = k."code" GROUP BY c."code" OFFSET 0),
        rowsOut AS (
            SELECT 'LISTED' AS "outcome", "rank", "code", NULL::numeric AS "shortfall", NULL::int AS "belowLines", NULL::date AS "fromOn", NULL::date AS "toOn" FROM kept
            UNION ALL SELECT "outcome", "rank", "code", "shortfall", "belowLines", "fromOn", "toOn" FROM keptFound),
        listed AS (
            SELECT o."outcome", o."rank"::int, i."code", i."name", i."group", i."unit", i."quantity", i."revenue", i."cost",
                   CASE WHEN ${raw(WHOLE('i'))} THEN i."revenue" - i."cost" END,
                   i."lines", i."revenueLines", i."costedLines", i."purchaseCostedLines", p."periods", '{}'::text[],
                   o."shortfall", o."belowLines", o."fromOn", o."toOn"
              FROM rowsOut o JOIN items i ON i."code" = o."code" JOIN keptCells p ON p."code" = o."code")`;
}
