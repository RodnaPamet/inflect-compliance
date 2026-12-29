/**
 * THE CALCULATION OF A VALUATION, in SQL (Infleqt Audit 7c): the rules of
 * `lib/audit-inventory/valuation.ts` over a whole stock list and one or two other
 * files. It only reads the client's data, and only what is COMPLETE with its rows
 * (`tests/guards/audit-dataset-single-write-seam.test.ts`); whoever keeps what it
 * finds puts it before their own statement, so a run and its rows are one statement.
 *
 *   - Nothing is sorted by the millions: the last price of an item is the greatest of
 *     [day, fits, price], as the summaries find theirs.
 *   - A line of the other file fits when its unit is the list's, or one of the two
 *     names none. The last day decides: when it has only lines in other units, the
 *     item is not compared, and no older price takes their place.
 *   - `rounded` divides exactly. Postgres's own `/` keeps a number of digits that
 *     depends on its operands, and rounding that again can end one millionth away.
 */
import { Prisma } from '@prisma/client';
import { DATASET_KIND_SPECS, multipliedSql, unitValueSql, valueSql, type DatasetKind } from '@/lib/audit-datasets/kinds';
import { UNIT_KEY } from '@/lib/audit-datasets/summaries';
import { RESULTS_LISTED_MAX } from '@/lib/audit-inventory/runs';
import type { ValuationParameters } from '@/lib/audit-inventory/valuation';
import type { RequestContext } from '../types';

type Ctx = Pick<RequestContext, 'tenantId'>;
const { sql, raw, empty } = Prisma;

export interface ValuationToRun {
    stockDatasetId: string;
    /** `YYYY-MM-DD`. */
    listDay: string;
    parameters: ValuationParameters;
    /** Into the currency of the list, above and below the line (`rateBetween`). */
    sellingRate: { up: string; down: string } | null;
    purchaseRate: { up: string; down: string } | null;
    /** The list has a unit cost and an amount, and its rows. */
    ownArithmetic: boolean;
}

/** `numerator / denominator` in whole millionths, half away from zero. Neither below zero, the second one above it. */
const rounded = (numerator: string, denominator: string) => `(div(2000000 * (${numerator}) + (${denominator}), 2 * (${denominator})) * 0.000001)`;
const text = (amount: string) => `trim_scale(COALESCE(${amount}, 0))::text`;
const dayNumber = (day: string) => `(${day} - DATE '1970-01-01')::numeric`;
/** Older than any day: a price without a first one. */
const NO_DAY = -1_000_000;
const dayOf = (number: string) => `DATE '1970-01-01' + NULLIF(${number}, ${NO_DAY})::int`;
const UNIT = `NULLIF(${UNIT_KEY}, '')`;

/** The rows of a dataset that may be read. */
const rowsOf = (ctx: Ctx, kind: DatasetKind, datasetId: string) => sql`
    ${raw(`"${DATASET_KIND_SPECS[kind].table}"`)} r WHERE r."tenantId" = ${ctx.tenantId} AND r."datasetId" = ${datasetId}
      AND EXISTS (SELECT 1 FROM "AuditDataset" d WHERE d."tenantId" = ${ctx.tenantId} AND d."id" = ${datasetId}
                     AND d."datasetKind" = ${kind} AND d."status" = 'COMPLETE' AND d."linesRemovedAt" IS NULL)`;

/** Each line of the other file whose item is in the list, and whether their units fit. */
const matched = (ctx: Ctx, kind: DatasetKind, datasetId: string, columns: string) => sql`
    (SELECT i."code", (l."unit" IS NULL OR i."unitKey" IS NULL OR l."unit" = i."unitKey")::int AS "fits", (l."unit" IS NULL OR i."unitKey" IS NULL)::int AS "unnamed", l.*
       FROM (SELECT "itemCode" AS "item", ${raw(UNIT)} COLLATE "C" AS "unit", ${raw(columns)} FROM ${rowsOf(ctx, kind, datasetId)}) l
       JOIN list i ON i."code" = l."item") m`;

/** P for Pq pieces of each item, from a price list or from what was sold. The same columns either way. */
function offered(ctx: Ctx, { listDay, parameters: { selling } }: ValuationToRun): Prisma.Sql {
    if (selling === null) return empty;
    if (selling.from === 'PRICE_LIST') {
        const { days } = selling.later;
        const ofTheDay = `FILTER (WHERE m."day" <= t."on")`;
        return sql`,
        offered AS (
            SELECT p."code", p."high"[3] AS "price", p."high" IS NOT NULL AS "priced", COALESCE(p."high"[2] = 0, false) AS "otherUnit", p."high"[3] <> -p."low"[3] AS "several",
                   ${raw(dayOf('p."high"[1]'))} AS "on", p."high"[4] = 1 AS "unnamed", 1::numeric AS "pieces", p."after"[1] AS "laterPrice", ${raw(dayOf('p."after"[2]'))} AS "laterOn", COALESCE(p."after"[3] = 1, false) AS "laterUnnamed",
                   NULL::numeric AS "sold", NULL::numeric AS "returned", NULL::numeric AS "low", NULL::numeric AS "high", false AS "incomplete"
              FROM (SELECT m."code",
                           max(ARRAY[m."day", m."fits", m."price", m."unnamed"]) ${raw(ofTheDay)} AS "high",
                           max(ARRAY[m."day", m."fits", -m."price"]) ${raw(ofTheDay)} AS "low",
                           min(ARRAY[m."price", m."day", m."unnamed"]) FILTER (WHERE m."day" > t."on" AND m."day" <= t."on" + ${days}::int AND m."price" > 0 AND m."fits" = 1) AS "after"
                      FROM ${matched(ctx, 'PRICE_LIST', selling.datasetId, `COALESCE(${dayNumber('"validFrom"')}, ${NO_DAY}) AS "day", "unitPrice" AS "price"`)}
                     CROSS JOIN (SELECT ${raw(dayNumber(`'${isoDay(listDay)}'::date`))} AS "on") t
                     GROUP BY m."code") p)`;
    }
    const spec = DATASET_KIND_SPECS.SALES_LINES;
    const [asked, sold] = [`m."asked" AND m."pieces" >= 0`, `m."asked" AND m."pieces" > 0`];
    return sql`,
        offered AS (
            SELECT m."code", sum(m."worth") FILTER (WHERE ${raw(asked)}) AS "price", COALESCE(bool_or(${raw(sold)}), false) AS "priced",
                   COALESCE(bool_or(m."fits" = 0) FILTER (WHERE ${raw(sold)}), false) AS "otherUnit", false AS "several", NULL::date AS "on",
                   COALESCE(bool_or(m."unnamed" = 1) FILTER (WHERE ${raw(sold)}), false) AS "unnamed", sum(m."pieces") FILTER (WHERE ${raw(sold)}) AS "pieces",
                   NULL::numeric AS "laterPrice", NULL::date AS "laterOn", false AS "laterUnnamed",
                   sum(m."pieces") FILTER (WHERE ${raw(sold)}) AS "sold", -sum(m."pieces") FILTER (WHERE m."asked" AND m."pieces" < 0) AS "returned",
                   min(m."each") FILTER (WHERE ${raw(sold)}) AS "low", max(m."each") FILTER (WHERE ${raw(sold)}) AS "high",
                   COALESCE(bool_or(m."worth" IS NULL) FILTER (WHERE ${raw(asked)}), false) AS "incomplete"
              FROM ${matched(ctx, 'SALES_LINES', selling.datasetId, `"quantity" AS "pieces", ${valueSql(spec.value!)} AS "worth", ${unitValueSql('SALES_LINES')} AS "each", "onDate" BETWEEN '${isoDay(selling.firstDay)}' AND '${isoDay(selling.lastDay)}' AS "asked"`)}
             GROUP BY m."code")`;
}

/**
 * What each item was last bought for: P for Pq pieces, and whether P is a unit cost.
 * An amount of zero is a line at zero whatever unit cost stands beside it. A return to
 * the supplier and a line that only corrects a price are no purchase.
 */
function bought(ctx: Ctx, { listDay, parameters: { purchases } }: ValuationToRun): Prisma.Sql {
    if (purchases === null) return empty;
    const bought = `"onDate" <= '${isoDay(listDay)}' AND ("quantity" IS NULL OR "quantity" > 0)`;
    const free = `COALESCE("amount" = 0, "unitCost" = 0)`;
    const columns = `${dayNumber('"onDate"')} AS "day", "lineNo"::numeric AS "line", "unitCost" AS "cost", "amount", "quantity" AS "pieces",
                     (${bought} AND NOT ${free} AND COALESCE("unitCost", "amount") > 0) AS "paid", (${bought} AND ${free}) AS "free"`;
    return sql`,
        bought AS (
            SELECT b."code", b."last"[4] AS "cost", b."last"[5] AS "pieces", b."last"[7] = 1 AS "byUnitCost", COALESCE(b."last"[2] = 0, false) AS "otherUnit", b."last"[6] = 1 AS "unnamed",
                   ${raw(dayOf('b."last"[1]'))} AS "on", b."freeOn" IS NOT NULL AND (b."last" IS NULL OR b."freeOn" >= b."last"[1]) AS "free"
              FROM (SELECT m."code", max(m."day") FILTER (WHERE m."free") AS "freeOn",
                           max(CASE WHEN m."cost" > 0 THEN ARRAY[m."day", m."fits", m."line", m."cost", 1, m."unnamed", 1] ELSE ARRAY[m."day", m."fits", m."line", m."amount", m."pieces", m."unnamed", 0] END) FILTER (WHERE m."paid") AS "last"
                      FROM ${matched(ctx, 'PURCHASE_COSTS', purchases.datasetId, columns)}
                     GROUP BY m."code") b),
        shown AS (SELECT greatest(2, max(scale(trim_scale("unitCost")))) AS "decimals" FROM ${rowsOf(ctx, 'PURCHASE_COSTS', purchases.datasetId)})`;
}

/** Over the list's own lines that have a quantity, a unit cost and an amount. */
const own = (ctx: Ctx, { stockDatasetId, ownArithmetic }: ValuationToRun): Prisma.Sql =>
    !ownArithmetic ? empty : sql`,
        own AS (
            SELECT "itemCode" AS "code", count(*) AS "lines", sum("amount" - ${raw(multipliedSql(DATASET_KIND_SPECS.STOCK_LIST.value!))}) AS "off", sum(abs("quantity")) AS "pieces", max(scale(trim_scale("unitCost"))) AS "decimals"
              FROM ${rowsOf(ctx, 'STOCK_LIST', stockDatasetId)} AND r."amount" IS NOT NULL AND r."unitCost" IS NOT NULL
             GROUP BY 1),
        written AS (SELECT greatest(2, max("decimals")) AS "decimals" FROM own)`;

/** A day that was checked by its schema, as the literal it is put into the statement as. */
function isoDay(day: string): string {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error('not a day');
    return day;
}
/** Decimal text that was checked by its schema, as a literal. */
function decimal(amount: string): string {
    if (!/^\d{1,20}(?:\.\d{1,6})?$/.test(amount)) throw new Error('not an amount');
    return amount;
}

const ITEM_WHY = `CASE WHEN i."several" THEN 'ITEM_HAS_SEVERAL_UNITS' WHEN i."quantity" = 0 AND i."value" = 0 AND NOT i."incomplete" THEN 'NOTHING'
                       WHEN i."incomplete" OR i."value" IS NULL THEN 'COST_INCOMPLETE' WHEN i."quantity" IS NULL OR i."quantity" <= 0 THEN 'QUANTITY_NOT_POSITIVE' END`;

/** The columns of a row, in the order `AuditInventoryRunRepository` keeps them. */
export const VALUATION_COLUMNS = [
    'outcome', 'rank', 'itemCode', 'itemName', 'productGroup', 'unit', 'quantity', 'value', 'signs', 'sellingWhyNot', 'purchaseWhyNot',
    'netPrice', 'priceOn', 'realisable', 'excess', 'laterPrice', 'laterPriceOn', 'quantitySold', 'quantityReturned', 'priceLow', 'priceHigh',
    'purchaseCost', 'purchaseOn', 'purchaseExcess', 'multiplied',
] as const;

/**
 * Everything up to what is kept: `figures`, one row with what adds up over every item
 * (`ValuationFigures`), and `listed`, the largest of each
 * outcome, with the columns of `VALUATION_COLUMNS`. To stand after `WITH`.
 */
export function valuationSql(ctx: Ctx, run: ValuationToRun): Prisma.Sql {
    const { stockDatasetId, parameters, sellingRate, purchaseRate, ownArithmetic } = run;
    const { groups, selling, purchases, smallest } = parameters;
    const named = groups?.filter((group) => group !== null) ?? [];
    const withoutGroup = groups?.includes(null) ?? false;

    // Constants of the auditor's, each checked to be a number and nothing else.
    const [least, share] = [decimal(smallest.amount), decimal(smallest.percent)];
    const vat = (rate: string | null) => `(100 + ${decimal(rate ?? '0')})`;
    const discount = selling?.from === 'PRICE_LIST' ? decimal(selling.discount) : '0';
    const net = sellingRate && `${sellingRate.up} * (100 - ${discount})`;
    const netBelow = sellingRate && `${sellingRate.down} * ${vat(selling!.vatRate)}`;
    const left = selling && `(100 - ${decimal(selling.sellingCost)} - ${decimal(selling.completionCost)})`;
    const cost = purchaseRate && `${purchaseRate.up} * 100`;
    const costBelow = purchaseRate && `${purchaseRate.down} * ${vat(purchases!.vatRate)}`;
    const counts = (difference: string) => `(${difference} > ${least} AND ${difference} * 100 > ${share} * abs(j."value"))`;
    const lower = `(o."laterPrice" < o."price" AND NOT o."several" AND NOT o."otherUnit" AND i."why" IS NULL)`;
    const laterUsed = selling?.from === 'PRICE_LIST' && selling.later.used;
    const price = laterUsed ? `CASE WHEN ${lower} THEN o."laterPrice" ELSE o."price" END` : `o."price"`;
    const fromSales = selling?.from === 'SALES';

    const sellingWhy = selling === null ? `NULL::text` : `COALESCE(NULLIF(i."why", 'NOTHING'), CASE
             WHEN i."why" IS NOT NULL THEN NULL
             ${fromSales ? `WHEN o."code" IS NULL OR NOT o."priced" THEN 'NOT_SOLD_IN_THESE_DAYS'` : `WHEN o."code" IS NULL THEN 'NOT_IN_PRICES' WHEN NOT o."priced" THEN 'FIRST_PRICE_IS_LATER'`}
             WHEN o."otherUnit" THEN 'UNITS_DIFFER' WHEN o."incomplete" THEN 'PRICE_INCOMPLETE' WHEN o."several" THEN 'SEVERAL_PRICES' WHEN o."price" <= 0 THEN 'PRICE_NOT_POSITIVE' END)`;
    const purchaseWhy = purchases === null ? `NULL::text` : `COALESCE(NULLIF(i."why", 'NOTHING'), CASE
             WHEN i."why" IS NOT NULL THEN NULL
             WHEN b."code" IS NULL OR (b."cost" IS NULL AND NOT b."free") THEN 'NOT_IN_PURCHASES' WHEN b."cost" IS NULL THEN 'COST_IS_ZERO' WHEN b."otherUnit" THEN 'UNITS_DIFFER' END)`;

    const list = sql`
        list AS MATERIALIZED (
            SELECT f.*, ${raw(ITEM_WHY.replaceAll('i.', 'f.'))} AS "why"
              FROM (SELECT i."itemCode" AS "code", i."itemName" AS "name", i."productGroup" AS "group", i."unit", ${raw(UNIT.replace('"unit"', 'i."unit"'))} COLLATE "C" AS "unitKey", i."quantity", i."value",
                           i."unitVariants" > 1 AS "several", i."valueRows" IS DISTINCT FROM i."rowCount" AS "incomplete"
                      FROM "AuditDatasetItem" i
                     WHERE i."tenantId" = ${ctx.tenantId} AND i."datasetId" = ${stockDatasetId}
                       AND EXISTS (SELECT 1 FROM "AuditDataset" d WHERE d."tenantId" = ${ctx.tenantId} AND d."id" = ${stockDatasetId}
                                      AND d."datasetKind" = 'STOCK_LIST' AND d."status" = 'COMPLETE' AND d."summaryStatus" = 'READY')
                       ${groups === null ? empty : sql`AND (i."productGroup" = ANY (${named}::text[]) OR (${withoutGroup} AND i."productGroup" IS NULL))`}) f)`;

    // Of an item that cannot be tested itself, as one in two units, no price is shown and nothing is marked.
    const its = (column: string) => `CASE WHEN i."why" IS NULL THEN ${column} END`;

    // Each layer names what the one above it needs, so that no amount is written twice. The rounding
    // of a unit cost is kept as twice what it can come to, so that it is compared without dividing.
    const judged = sql`,
        priced AS (
            SELECT i.*, ${raw(sellingWhy)} AS "sellingWhy", ${raw(purchaseWhy)} AS "purchaseWhy",
                   ${raw(selling === null ? `false AS "inPrices", NULL::numeric AS "price", NULL::numeric AS "pieces", NULL::numeric AS "netPrice", NULL::date AS "priceOn", NULL::numeric AS "laterPrice", NULL::date AS "laterOn", false AS "lower", false AS "priceUnnamed", NULL::numeric AS "sold", NULL::numeric AS "returned", NULL::numeric AS "low", NULL::numeric AS "high", false AS "few"`
                       : `o."code" IS NOT NULL AS "inPrices", ${price} AS "price", o."pieces",
                          CASE WHEN i."why" IS NULL AND o."price" > 0 AND o."pieces" > 0 AND NOT o."several" AND NOT o."otherUnit" THEN ${rounded(`o."price" * ${net}`, `o."pieces" * ${netBelow}`)} END AS "netPrice", o."on" AS "priceOn",
                          CASE WHEN ${lower} THEN ${rounded(`o."laterPrice" * ${net}`, `${netBelow}`)} END AS "laterPrice", CASE WHEN ${lower} THEN o."laterOn" END AS "laterOn", COALESCE(${lower}, false) AS "lower",
                          COALESCE(o."unnamed"${laterUsed ? ` OR (${lower} AND o."laterUnnamed")` : ''}, false) AS "priceUnnamed", ${its('o."sold"')} AS "sold", ${its('o."returned"')} AS "returned", ${its('o."low"')} AS "low", ${its('o."high"')} AS "high",
                          ${fromSales ? `COALESCE(i."why" IS NULL AND o."sold" * 100 < ${decimal(selling.smallestShare)} * i."quantity", false)` : 'false'} AS "few"`)},
                   ${raw(purchases === null ? `false AS "inPurchases", NULL::numeric AS "cost", NULL::numeric AS "costPieces", false AS "byUnitCost", NULL::numeric AS "purchaseCost", NULL::date AS "purchaseOn", false AS "free", false AS "costUnnamed", NULL::numeric AS "costHalf"`
                       : `b."code" IS NOT NULL AS "inPurchases", b."cost", b."pieces" AS "costPieces", b."byUnitCost",
                          CASE WHEN i."why" IS NULL AND NOT b."otherUnit" THEN ${rounded(`b."cost" * ${cost}`, `b."pieces" * ${costBelow}`)} END AS "purchaseCost", b."on" AS "purchaseOn", COALESCE(i."why" IS NULL AND b."free", false) AS "free", COALESCE(b."unnamed", false) AS "costUnnamed",
                          CASE WHEN b."byUnitCost" THEN i."quantity" * power(10::numeric, -s."decimals") * ${cost} ELSE 0 END AS "costHalf"`)},
                   ${raw(ownArithmetic ? `w."off", w."pieces" * power(10::numeric, -h."decimals") AS "ownHalf", COALESCE(w."lines", 0) AS "ownLines"` : `NULL::numeric AS "off", NULL::numeric AS "ownHalf", 0::bigint AS "ownLines"`)}
              FROM list i
              ${selling === null ? empty : sql`LEFT JOIN offered o ON o."code" = i."code"`}
              ${purchases === null ? empty : sql`LEFT JOIN bought b ON b."code" = i."code" CROSS JOIN shown s`}
              ${ownArithmetic ? sql`LEFT JOIN own w ON w."code" = i."code" CROSS JOIN written h` : empty}),
        worked AS (
            SELECT p.*,
                   ${raw(selling === null ? 'NULL::numeric' : `CASE WHEN p."why" IS NULL AND p."sellingWhy" IS NULL THEN ${rounded(`p."price" * p."quantity" * ${net} * ${left}`, `p."pieces" * ${netBelow} * 100`)} END`)} AS "realisable",
                   ${raw(purchases === null ? 'NULL::numeric' : `CASE WHEN p."why" IS NULL AND p."purchaseWhy" IS NULL THEN p."value" - ${rounded(`p."cost" * p."quantity" * ${cost}`, `p."costPieces" * ${costBelow}`)} END`)} AS "dearer"
              FROM priced p),
        judged AS MATERIALIZED (
            SELECT k.*, CASE WHEN k."sellingWhy" IS NULL AND k."few" AND NOT k."isAbove" AND k."why" IS NULL THEN 'SOLD_TOO_FEW' ELSE k."sellingWhy" END AS "sellingWhyNot",
                   ${selling === null ? sql`false` : sql`k."why" IS NULL AND k."sellingWhy" IS NULL AND (k."isAbove" OR NOT k."few")`} AS "sellingTested",
                   ${purchases === null ? sql`false` : sql`k."why" IS NULL AND k."purchaseWhy" IS NULL`} AS "purchaseTested"
              FROM (SELECT j.*, COALESCE(${raw(counts('(j."value" - j."realisable")'))}, false) AS "isAbove",
                           COALESCE(j."dearer" * 2 * ${raw(costBelow ?? '1')} > j."costHalf" AND ${raw(counts('j."dearer"'))}, false) AS "isDearer",
                           COALESCE(abs(j."off") * 2 > j."ownHalf" AND ${raw(counts('abs(j."off")'))}, false) AS "isOff"
                      FROM worked j) k)`;

    /** Reasons with their items, for one side. */
    const why = (column: string) => `(SELECT COALESCE(jsonb_agg(jsonb_build_object('why', y."why", 'items', y."items", 'value', ${text('y."value"')})), '[]') FROM (SELECT "${column}" AS "why", count(*)::int AS "items", sum("value") AS "value" FROM judged WHERE "${column}" IS NOT NULL GROUP BY 1) y)`;
    const some = (where: string) => `count(*) FILTER (WHERE ${where})::int`;
    const itemsAt = (where: string) => `jsonb_build_object('items', ${some(where)}, 'value', ${text(`sum("value") FILTER (WHERE ${where})`)})`;
    const found = (where: string, amount: string) => `jsonb_build_object('items', ${some(where)}, 'amount', ${text(`sum(${amount}) FILTER (WHERE ${where})`)})`;
    const above = `"value" - "realisable"`;
    const figures = raw(`,
        figures AS (
            SELECT jsonb_build_object(
                'all', ${itemsAt('true')},
                'nothingInStock', ${some(`"why" = 'NOTHING'`)},
                'selling', ${selling === null ? 'NULL::jsonb' : `jsonb_build_object(
                    'found', ${some('"inPrices"')}, 'unitNotNamed', ${some('"sellingTested" AND "priceUnnamed"')}, 'tested', ${itemsAt('"sellingTested"')},
                    'soldValue', ${fromSales ? text(`sum(CASE WHEN "value" < 0 THEN 0 ELSE ${rounded('"value" * least("sold", "quantity")', '"quantity"')} END) FILTER (WHERE "sellingTested")`) : 'NULL::text'},
                    'above', ${found('"isAbove"', above)}, 'small', ${found(`"sellingTested" AND NOT "isAbove" AND ${above} > 0`, above)},
                    'notTested', ${why('sellingWhyNot')},
                    'signs', jsonb_build_object('LOWER_PRICE_LATER', ${some('"sellingTested" AND "lower"')}, 'FEW_SOLD', ${some('"sellingTested" AND "few"')}, 'RETURNS_LEFT_OUT', ${some('"sellingTested" AND "returned" > 0')}))`},
                'purchases', ${purchases === null ? 'NULL::jsonb' : `jsonb_build_object(
                    'found', ${some('"inPurchases"')}, 'unitNotNamed', ${some('"purchaseTested" AND "costUnnamed"')}, 'tested', ${itemsAt('"purchaseTested"')},
                    'above', ${found('"isDearer"', '"dearer"')}, 'small', ${found('"dearer" > 0 AND NOT "isDearer"', '"dearer"')},
                    'notTested', ${why('purchaseWhy')}, 'signs', jsonb_build_object('FREE_GOODS', ${some('"purchaseTested" AND "free"')}), 'decimals', (SELECT "decimals" FROM shown))`},
                'arithmetic', ${!ownArithmetic ? 'NULL::jsonb' : `CASE WHEN sum("ownLines") > 0 THEN jsonb_build_object(
                    'lines', sum("ownLines")::int, 'tooHigh', ${found('"isOff" AND "off" > 0', '"off"')}, 'tooLow', ${found('"isOff" AND "off" < 0', '-"off"')},
                    'small', ${found('NOT "isOff" AND "off" <> 0', 'abs("off")')}, 'decimals', (SELECT "decimals" FROM written)) END`},
                'listed', jsonb_build_object('ABOVE_SELLING_PRICE', least(${some('"isAbove"')}, ${RESULTS_LISTED_MAX}), 'ABOVE_LAST_PURCHASE', least(${some('"isDearer"')}, ${RESULTS_LISTED_MAX}),
                    'DOES_NOT_MULTIPLY', least(${some('"isOff"')}, ${RESULTS_LISTED_MAX}), 'NOT_TESTED', least(${some(`"${selling === null ? 'purchaseWhy' : 'sellingWhyNot'}" IS NOT NULL`)}, ${RESULTS_LISTED_MAX}))
              ) AS "figures" FROM judged)`);

    // With a selling side, "not tested" means against a selling price; the other side's reason stands beside it.
    const notTested = selling === null ? '"purchaseWhy"' : '"sellingWhyNot"';
    const largest = (outcome: string, where: string, by: string) => `
            (SELECT '${outcome}' AS "outcome", row_number() OVER ()::int AS "rank", t.* FROM (SELECT * FROM judged WHERE ${where} ORDER BY ${by} DESC NULLS LAST, "code" COLLATE "C" LIMIT ${RESULTS_LISTED_MAX}) t)`;
    const listed = raw(`,
        listed AS (
            SELECT u."outcome", u."rank", u."code", u."name", u."group", u."unit", u."quantity", u."value",
                   array_remove(ARRAY[CASE WHEN "lower" THEN 'LOWER_PRICE_LATER' END, CASE WHEN "few" THEN 'FEW_SOLD' END, CASE WHEN "returned" > 0 THEN 'RETURNS_LEFT_OUT' END, CASE WHEN "free" THEN 'FREE_GOODS' END,
                                      CASE WHEN ("sellingTested" AND "priceUnnamed") OR ("purchaseTested" AND "costUnnamed") THEN 'UNIT_NOT_NAMED' END], NULL) AS "signs",
                   u."sellingWhyNot", u."purchaseWhy", u."netPrice", CASE WHEN u."netPrice" IS NOT NULL THEN u."priceOn" END AS "priceOn", u."realisable", CASE WHEN u."isAbove" THEN u."value" - u."realisable" END AS "excess", u."laterPrice", u."laterOn", u."sold", u."returned", u."low", u."high",
                   u."purchaseCost", CASE WHEN u."purchaseCost" IS NOT NULL THEN u."purchaseOn" END AS "purchaseOn", CASE WHEN u."isDearer" THEN u."dearer" END AS "purchaseExcess", CASE WHEN u."isOff" THEN u."off" END AS "multiplied"
              FROM (${[
                  ...(selling === null ? [] : [largest('ABOVE_SELLING_PRICE', '"isAbove"', above)]),
                  ...(purchases === null ? [] : [largest('ABOVE_LAST_PURCHASE', '"isDearer"', '"dearer"')]),
                  ...(ownArithmetic ? [largest('DOES_NOT_MULTIPLY', '"isOff"', 'abs("off")')] : []),
                  ...(selling === null && purchases === null ? [] : [largest('NOT_TESTED', `${notTested} IS NOT NULL`, '"value"')]),
              ].join(' UNION ALL ')}) u)`);

    return sql`${list}${offered(ctx, run)}${bought(ctx, run)}${own(ctx, run)}${judged}${figures}${listed}`;
}
