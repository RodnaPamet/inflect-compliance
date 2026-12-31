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
 *   - A price without a first day is of the price list's own day.
 *   - Of sales that came back in full, line for line, nothing is left in the price. Only
 *     items with a return are read a second time for it.
 *   - `rounded` divides exactly. Postgres's own `/` keeps a number of digits that
 *     depends on its operands, and rounding that again can end one millionth away.
 */
import { Prisma } from '@prisma/client';
import { DATASET_KIND_SPECS, multipliedSql, valueSql, type DatasetKind } from '@/lib/audit-datasets/kinds';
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
    /** Of the price list: what a price without a first day counts as of. Null: the prices are from sales, or there are none. */
    priceListDay: string | null;
    parameters: ValuationParameters;
    /** Into the currency of the list, above and below the line (`rateBetween`). */
    sellingRate: { up: string; down: string } | null;
    purchaseRate: { up: string; down: string } | null;
    /** The list has a unit cost and an amount, and its rows. */
    ownArithmetic: boolean;
}

/**
 * `amounts × times ÷ (pieces × by)` in whole millionths, half away from zero. Nothing
 * below zero, and what it is divided by above it. `times` and `by` are the auditor's
 * numbers, apart from the columns so that Postgres multiplies them out once.
 */
const rounded = (amounts: string, times: string, pieces: string | null, by: string) =>
    pieces === null ? `(div(${amounts} * (2000000::numeric * ${times}) + (${by}), 2::numeric * ${by}) * 0.000001)` : `(div(${amounts} * (2000000::numeric * ${times}) + ${pieces} * (${by}), ${pieces} * (2::numeric * ${by})) * 0.000001)`;
const text = (amount: string) => `trim_scale(COALESCE(${amount}, 0))::text`;
const dayNumber = (day: string) => `(${day} - DATE '1970-01-01')::numeric`;
const dayOf = (number: string) => `DATE '1970-01-01' + ${number}::int`;
/** What a one is in the last of so many decimals. */
const lastDigit = (decimals: string) => `power(10::numeric, -${decimals})`;
/** How many decimals a column of money shows. */
const decimalsOf = (column: string) => `greatest(2, max(scale(trim_scale("${column}"))))`;
const UNIT = `NULLIF(${UNIT_KEY}, '')`;

/** The rows of a dataset that may be read. */
const rowsOf = (ctx: Ctx, kind: DatasetKind, datasetId: string) => sql`
    ${raw(`"${DATASET_KIND_SPECS[kind].table}"`)} r WHERE r."tenantId" = ${ctx.tenantId} AND r."datasetId" = ${datasetId}
      AND EXISTS (SELECT 1 FROM "AuditDataset" d WHERE d."tenantId" = ${ctx.tenantId} AND d."id" = ${datasetId}
                     AND d."datasetKind" = ${kind} AND d."status" = 'COMPLETE' AND d."linesRemovedAt" IS NULL)`;

/**
 * Each line of the other file whose item is in the list, and whether their units fit.
 * `OFFSET 0`, here and below, keeps a layer as it is written. Folded into the one above
 * it, what it works out would be worked out again at every place that names it.
 */
const matched = (ctx: Ctx, kind: DatasetKind, datasetId: string, columns: string) => sql`
    (SELECT i."code", (l."unit" IS NULL OR i."unitKey" IS NULL OR l."unit" = i."unitKey")::int AS "fits", (l."unit" IS NULL)::int AS "unnamed", l.*
       FROM (SELECT "itemCode" AS "item", ${raw(UNIT)} COLLATE "C" AS "unit", ${raw(columns)} FROM ${rowsOf(ctx, kind, datasetId)} OFFSET 0) l
       JOIN list i ON i."code" = l."item" OFFSET 0) m`;

/** P for Pq pieces of each item, from a price list or from what was sold. The same columns either way. */
function offered(ctx: Ctx, { listDay, priceListDay, parameters: { selling } }: ValuationToRun): Prisma.Sql {
    if (selling === null) return empty;
    if (selling.from === 'PRICE_LIST') {
        const day = `DATE '${isoDay(listDay)}'`;
        const from = `COALESCE("validFrom", DATE '${isoDay(priceListDay ?? '')}')`;
        return sql`,
        offered AS (
            SELECT p."code", p."high"[3] AS "price", p."high" IS NOT NULL AS "priced", COALESCE(p."high"[2] = 0, false) AS "otherUnit", COALESCE(p."high"[3] <> -p."low"[3], false) AS "several",
                   ${raw(dayOf('p."high"[1]'))} AS "on", p."high"[4] = 1 AS "unnamed", 1::numeric AS "pieces", p."after"[1] AS "laterPrice", ${raw(dayOf('p."after"[2]'))} AS "laterOn", COALESCE(p."after"[3] = 1, false) AS "laterUnnamed",
                   NULL::numeric AS "sold", NULL::numeric AS "returned", NULL::numeric AS "cancelled", NULL::numeric AS "corrections", NULL::numeric AS "low", NULL::numeric AS "high", false AS "incomplete"
              FROM (SELECT m."code",
                           max(ARRAY[m."day", m."fits", m."price", m."unnamed"]) FILTER (WHERE m."before") AS "high",
                           max(ARRAY[m."day", m."fits", -m."price"]) FILTER (WHERE m."before") AS "low",
                           min(ARRAY[m."price", m."day", m."unnamed"]) FILTER (WHERE m."later" AND m."fits" = 1) AS "after"
                      FROM ${matched(ctx, 'PRICE_LIST', selling.datasetId, `${dayNumber(from)} AS "day", "unitPrice" AS "price", ${from} <= ${day} AS "before",
                                                 (${from} > ${day} AND ${from} <= ${day} + ${Number(selling.later.days)} AND "unitPrice" > 0) AS "later"`)}
                     GROUP BY m."code") p
            OFFSET 0)`;
    }
    const spec = DATASET_KIND_SPECS.SALES_LINES;
    const asked = `"onDate" BETWEEN '${isoDay(selling.firstDay)}' AND '${isoDay(selling.lastDay)}'`;
    const lines = matched(ctx, 'SALES_LINES', selling.datasetId, `abs("quantity") AS "pieces", CASE WHEN ${asked} THEN ${valueSql(spec.value!)} END AS "worth",
                                                     ${asked} AND "quantity" >= 0 AS "asked", ${asked} AND "quantity" > 0 AS "isSold", ${asked} AND "quantity" < 0 AS "isBack"`);
    const each = 'round(m."worth" / NULLIF(m."pieces", 0), 6)';
    return sql`,
        sums AS MATERIALIZED (
            SELECT m."code", sum(m."worth") FILTER (WHERE m."asked") AS "price", COALESCE(bool_or(m."isSold"), false) AS "priced", COALESCE(bool_or(m."fits" = 0) FILTER (WHERE m."isSold"), false) AS "otherUnit",
                   COALESCE(bool_or(m."unnamed" = 1) FILTER (WHERE m."isSold"), false) AS "unnamed", sum(m."pieces") FILTER (WHERE m."isSold") AS "sold", NULL::numeric AS "returned", NULL::numeric AS "cancelled",
                   NULLIF(sum(m."worth") FILTER (WHERE m."asked" AND NOT m."isSold"), 0) AS "corrections", min(${raw(each)}) FILTER (WHERE m."isSold") AS "low", max(${raw(each)}) FILTER (WHERE m."isSold") AS "high",
                   COALESCE(bool_or(m."worth" IS NULL) FILTER (WHERE m."asked"), false) AS "incomplete", COALESCE(bool_or(m."isBack"), false) AS "back"
              FROM ${lines}
             GROUP BY m."code"),
        again AS (
            SELECT g."code", sum(g."worth" * (g."sold" - g."undone" + g."notes")) AS "price", bool_or(g."sold" > 0) AS "priced", COALESCE(bool_or(g."fits" = 0) FILTER (WHERE g."sold" > g."undone" OR g."back" > g."undone"), false) AS "otherUnit",
                   COALESCE(bool_or(g."unnamed" = 1) FILTER (WHERE g."sold" > g."undone"), false) AS "unnamed", CASE WHEN bool_or(g."sold" > 0) THEN sum(g."pieces" * (g."sold" - g."undone")) END AS "sold",
                   NULLIF(sum(g."pieces" * (g."back" - g."undone")), 0) AS "returned", NULLIF(sum(g."pieces" * g."undone"), 0) AS "cancelled", NULLIF(sum(g."worth" * g."notes"), 0) AS "corrections",
                   min(${raw(each.replaceAll('m.', 'g.'))}) FILTER (WHERE g."sold" > g."undone") AS "low", max(${raw(each.replaceAll('m.', 'g.'))}) FILTER (WHERE g."sold" > g."undone") AS "high",
                   COALESCE(bool_or(g."worth" IS NULL AND g."sold" + g."notes" > 0), false) AS "incomplete", true AS "back"
              FROM (SELECT n.*, CASE WHEN n."worth" IS NULL THEN 0 ELSE least(n."sold", n."back") END AS "undone"
                      FROM (SELECT m."code", m."unit", min(m."fits") AS "fits", min(m."unnamed") AS "unnamed", m."pieces", CASE WHEN m."isBack" THEN -m."worth" ELSE m."worth" END AS "worth",
                                   count(*) FILTER (WHERE m."isSold") AS "sold", count(*) FILTER (WHERE m."isBack") AS "back", count(*) FILTER (WHERE m."asked" AND NOT m."isSold") AS "notes"
                              FROM ${lines}
                              JOIN sums s ON s."code" = m."code" AND s."back"
                             WHERE m."asked" OR m."isBack"
                             GROUP BY 1, 2, 5, 6) n
                    OFFSET 0) g
             GROUP BY g."code"),
        offered AS (
            SELECT a.*, false AS "several", NULL::date AS "on", a."sold" AS "pieces", NULL::numeric AS "laterPrice", NULL::date AS "laterOn", false AS "laterUnnamed"
              FROM (SELECT * FROM sums WHERE NOT "back" UNION ALL SELECT * FROM again) a)`;
}

/**
 * What each item was last bought for: P for Pq pieces, and whether P is a unit cost. The
 * amount for the quantity comes first, because a discount or a cost beside the price is in
 * it and not in the unit cost; that is taken where one of the two is missing. An amount of
 * zero is a line at zero whatever unit cost stands beside it. A return to the supplier and
 * a line that only corrects a price are no purchase.
 */
function bought(ctx: Ctx, { listDay, parameters: { purchases } }: ValuationToRun): Prisma.Sql {
    if (purchases === null) return empty;
    const bought = `"onDate" <= '${isoDay(listDay)}' AND ("quantity" IS NULL OR "quantity" > 0)`;
    const free = `COALESCE("amount" = 0, "unitCost" = 0)`;
    const whole = `("amount" IS NOT NULL AND "quantity" IS NOT NULL)`;
    const columns = `${dayNumber('"onDate"')} AS "day", "lineNo"::numeric AS "line", CASE WHEN ${whole} THEN "amount" ELSE "unitCost" END AS "cost", CASE WHEN ${whole} THEN "quantity" ELSE 1 END AS "pieces", (NOT ${whole})::int AS "each",
                     (${bought} AND NOT ${free} AND COALESCE(CASE WHEN ${whole} THEN "amount" ELSE "unitCost" END > 0, false)) AS "paid", (${bought} AND ${free}) AS "free"`;
    return sql`,
        bought AS (
            SELECT b."code", b."last"[4] AS "cost", b."last"[5] AS "pieces", b."last"[7] = 1 AS "byUnitCost", COALESCE(b."last"[2] = 0, false) AS "otherUnit", b."last"[6] = 1 AS "unnamed",
                   ${raw(dayOf('b."last"[1]'))} AS "on", b."freeOn" IS NOT NULL AND (b."last" IS NULL OR b."freeOn" >= b."last"[1]) AS "free"
              FROM (SELECT m."code", max(m."day") FILTER (WHERE m."free") AS "freeOn", max(ARRAY[m."day", m."fits", m."line", m."cost", m."pieces", m."unnamed", m."each"]) FILTER (WHERE m."paid") AS "last"
                      FROM ${matched(ctx, 'PURCHASE_COSTS', purchases.datasetId, columns)}
                     GROUP BY m."code") b
            OFFSET 0),
        shown AS (SELECT x.*, ${raw(lastDigit('x."decimals"'))} AS "digit", ${raw(lastDigit('x."amountDecimals"'))} AS "amountDigit" FROM (SELECT ${raw(decimalsOf('unitCost'))} AS "decimals", ${raw(decimalsOf('amount'))} AS "amountDecimals" FROM ${rowsOf(ctx, 'PURCHASE_COSTS', purchases.datasetId)}) x)`;
}

/**
 * Over the list's own lines that have a quantity, a unit cost and an amount: `own`, the
 * items with a line that is off, their lines added together, and `written`, how many lines
 * there are of the groups chosen.
 */
function own(ctx: Ctx, { stockDatasetId, ownArithmetic, parameters: { groups } }: ValuationToRun): Prisma.Sql {
    if (!ownArithmetic) return empty;
    const rows = sql`${rowsOf(ctx, 'STOCK_LIST', stockDatasetId)} AND r."amount" IS NOT NULL AND r."unitCost" IS NOT NULL`;
    return sql`,
        own AS (
            SELECT l."code", count(*)::int AS "rows", sum(l."quantity") AS "quantity", CASE WHEN count(*) = 1 THEN min(l."unitCost") END AS "unitCost", sum(l."multiplied") AS "multiplied", sum(l."amount") AS "amount",
                   sum(l."amount" - l."multiplied") AS "off", sum(abs(l."amount" - l."multiplied")) AS "apart", sum(abs(l."quantity")) AS "pieces"
              FROM (SELECT "itemCode" AS "code", "quantity", "unitCost", "amount", ${raw(multipliedSql(DATASET_KIND_SPECS.STOCK_LIST.value!))} AS "multiplied" FROM ${rows} OFFSET 0) l
             GROUP BY 1
            HAVING bool_or(l."amount" <> l."multiplied")),
        written AS (
            SELECT x.*, ${raw(lastDigit('x."decimals"'))} AS "digit"
              FROM (SELECT ${groups === null ? sql`count(*)::int` : sql`(count(*) FILTER (WHERE "itemCode" IN (SELECT "code" FROM list)))::int`} AS "lines", ${raw(decimalsOf('unitCost'))} AS "decimals"
                      FROM ${rows}) x)`;
}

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
    'netPrice', 'priceOn', 'realisable', 'excess', 'laterPrice', 'laterPriceOn', 'quantitySold', 'quantityReturned', 'quantityCancelled', 'priceCorrections', 'priceLow', 'priceHigh',
    'purchaseCost', 'purchaseOn', 'purchaseExcess', 'multiplied', 'priceInFile', 'laterPriceInFile', 'costInFile', 'costPieces',
    'rowsCompared', 'rowsQuantity', 'rowsUnitCost', 'rowsMultiplied', 'rowsAmount', 'rowsApart',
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
    const counts = (difference: string) => `(${difference} > ${least}${Number(share) === 0 ? '' : ` AND ${difference} * 100 > ${share} * abs(j."value")`})`;
    const laterUsed = selling?.from === 'PRICE_LIST' && selling.later.used;
    const lower = `COALESCE(o."laterPrice" < o."price" AND NOT o."several" AND NOT o."otherUnit" AND i."why" IS NULL, false)`;
    // A price of the list's own day after the stock list's, or a first price after it: the only ones there are.
    const only = laterUsed ? `COALESCE(NOT o."priced" AND o."laterPrice" IS NOT NULL AND i."why" IS NULL, false)` : 'false';
    const price = laterUsed ? `CASE WHEN ${lower} OR ${only} THEN o."laterPrice" ELSE o."price" END` : `o."price"`;
    /** Really sold: what came back is no sale. */
    const kept = `(COALESCE(o."sold", 0) - COALESCE(o."returned", 0))`;
    const fromSales = selling?.from === 'SALES';

    const sellingWhy = selling === null ? `NULL::text` : `COALESCE(NULLIF(i."why", 'NOTHING'), CASE
             WHEN i."why" IS NOT NULL THEN NULL
             ${fromSales ? `WHEN o."code" IS NULL OR NOT o."priced" THEN 'NOT_SOLD_IN_THESE_DAYS'` : `WHEN o."code" IS NULL THEN 'NOT_IN_PRICES' WHEN NOT o."priced" AND NOT ${only} THEN 'FIRST_PRICE_IS_LATER'`}
             WHEN o."otherUnit" THEN 'UNITS_DIFFER' ${fromSales ? `WHEN ${kept} <= 0 THEN 'ALL_RETURNED'` : ''} WHEN o."incomplete" THEN 'PRICE_INCOMPLETE' WHEN o."several" THEN 'SEVERAL_PRICES' WHEN o."price" <= 0 THEN 'PRICE_NOT_POSITIVE' END)`;
    const purchaseWhy = purchases === null ? `NULL::text` : `COALESCE(NULLIF(i."why", 'NOTHING'), CASE
             WHEN i."why" IS NOT NULL THEN NULL
             WHEN b."code" IS NULL OR (b."cost" IS NULL AND NOT b."free") THEN 'NOT_IN_PURCHASES' WHEN b."cost" IS NULL THEN 'COST_IS_ZERO' WHEN b."otherUnit" THEN 'UNITS_DIFFER' END)`;

    // Only what is worked with: what an item is called is read for those that are listed.
    const list = sql`
        list AS MATERIALIZED (
            SELECT f."code", f."unitKey", f."quantity", f."value", f."incomplete" OR f."value" IS NULL AS "unknown", ${raw(ITEM_WHY.replaceAll('i.', 'f.'))} AS "why"
              FROM (SELECT i."itemCode" AS "code", ${raw(UNIT.replace('"unit"', 'i."unit"'))} COLLATE "C" AS "unitKey", i."quantity", i."value",
                           i."unitVariants" > 1 AS "several", i."valueRows" IS DISTINCT FROM i."rowCount" AS "incomplete"
                      FROM "AuditDatasetItem" i
                     WHERE i."tenantId" = ${ctx.tenantId} AND i."datasetId" = ${stockDatasetId}
                       AND EXISTS (SELECT 1 FROM "AuditDataset" d WHERE d."tenantId" = ${ctx.tenantId} AND d."id" = ${stockDatasetId}
                                      AND d."datasetKind" = 'STOCK_LIST' AND d."status" = 'COMPLETE' AND d."summaryStatus" = 'READY')
                       ${groups === null ? empty : sql`AND (i."productGroup" = ANY (${named}::text[]) OR (${withoutGroup} AND i."productGroup" IS NULL))`}) f)`;

    // Of an item that cannot be tested itself, as one in two units, no price is shown and nothing is marked.
    const its = (column: string) => `CASE WHEN i."why" IS NULL THEN ${column} END`;

    // Each layer names what the one above it needs, so that no amount is written twice. What the last
    // decimal of a cost can come to is kept twice over and for its pieces, so that it is compared without dividing.
    const judged = sql`,
        priced AS (
            SELECT i.*, ${raw(sellingWhy)} AS "sellingWhy", ${raw(purchaseWhy)} AS "purchaseWhy",
                   ${raw(selling === null ? `false AS "inPrices", NULL::numeric AS "price", NULL::numeric AS "pieces", NULL::numeric AS "shownPrice", NULL::date AS "priceOn", NULL::numeric AS "laterPrice", NULL::date AS "laterOn", false AS "lower", false AS "only", false AS "priceUnnamed",
                          NULL::numeric AS "sold", NULL::numeric AS "returned", NULL::numeric AS "cancelled", NULL::numeric AS "corrections", NULL::numeric AS "kept", NULL::numeric AS "low", NULL::numeric AS "high", false AS "few"`
                       : `o."code" IS NOT NULL AS "inPrices", ${price} AS "price", o."pieces",
                          CASE WHEN i."why" IS NULL AND o."price" > 0 AND o."pieces" > 0 AND NOT o."several" AND NOT o."otherUnit" THEN o."price" END AS "shownPrice", o."on" AS "priceOn",
                          CASE WHEN ${lower} OR ${only} THEN o."laterPrice" END AS "laterPrice", CASE WHEN ${lower} OR ${only} THEN o."laterOn" END AS "laterOn", ${lower} AS "lower", ${only} AS "only",
                          COALESCE(o."unnamed", false)${laterUsed ? ` OR ((${lower} OR ${only}) AND o."laterUnnamed")` : ''} AS "priceUnnamed",
                          ${its('o."sold"')} AS "sold", ${its('o."returned"')} AS "returned", ${its('o."cancelled"')} AS "cancelled", ${its('o."corrections"')} AS "corrections", ${kept} AS "kept", ${its('o."low"')} AS "low", ${its('o."high"')} AS "high",
                          ${fromSales ? `COALESCE(i."why" IS NULL AND o."priced" AND ${kept} * 100 < ${decimal(selling.smallestShare)} * i."quantity", false)` : 'false'} AS "few"`)},
                   ${raw(purchases === null ? `false AS "inPurchases", NULL::numeric AS "cost", NULL::numeric AS "costPieces", false AS "byUnitCost", NULL::numeric AS "shownCost", NULL::date AS "purchaseOn", false AS "free", false AS "costUnnamed", NULL::numeric AS "costHalf"`
                       : `b."code" IS NOT NULL AS "inPurchases", b."cost", b."pieces" AS "costPieces", b."byUnitCost",
                          CASE WHEN i."why" IS NULL AND NOT b."otherUnit" THEN b."cost" END AS "shownCost", b."on" AS "purchaseOn", COALESCE(i."why" IS NULL AND b."free", false) AS "free", COALESCE(b."unnamed", false) AS "costUnnamed",
                          i."quantity" * (CASE WHEN b."byUnitCost" THEN s."digit" ELSE s."amountDigit" END * ${cost}) AS "costHalf"`)},
                   ${raw(ownArithmetic ? `w."off", w."apart", w."rows", w."quantity" AS "rowsQuantity", w."unitCost" AS "rowsUnitCost", w."multiplied" AS "rowsMultiplied", w."amount" AS "rowsAmount", w."pieces" * h."digit" AS "ownHalf"`
                       : `NULL::numeric AS "off", NULL::numeric AS "apart", NULL::int AS "rows", NULL::numeric AS "rowsQuantity", NULL::numeric AS "rowsUnitCost", NULL::numeric AS "rowsMultiplied", NULL::numeric AS "rowsAmount", NULL::numeric AS "ownHalf"`)}
              FROM list i
              ${selling === null ? empty : sql`LEFT JOIN offered o ON o."code" = i."code"`}
              ${purchases === null ? empty : sql`LEFT JOIN bought b ON b."code" = i."code" CROSS JOIN shown s`}
              ${ownArithmetic ? sql`LEFT JOIN own w ON w."code" = i."code" CROSS JOIN written h` : empty}
            OFFSET 0),
        worked AS (
            SELECT p.*,
                   ${raw(selling === null ? 'NULL::numeric' : `CASE WHEN p."why" IS NULL AND p."sellingWhy" IS NULL THEN ${rounded('p."price" * p."quantity"', `${net} * ${left}`, fromSales ? 'p."pieces"' : null, `${netBelow} * 100`)} END`)} AS "realisable",
                   ${raw(purchases === null ? 'NULL::numeric' : `CASE WHEN p."why" IS NULL AND p."purchaseWhy" IS NULL THEN p."value" - ${rounded('p."cost" * p."quantity"', cost!, 'p."costPieces"', costBelow!)} END`)} AS "dearer"
              FROM priced p
            OFFSET 0),
        judged AS MATERIALIZED (
            SELECT k."code", k."unitKey" IS NULL AS "noUnit", k."unknown", k."quantity", k."value", k."why", k."purchaseWhy", k."inPrices", k."shownPrice", k."pieces", k."priceOn", k."laterPrice", k."laterOn", k."lower", k."only", k."priceUnnamed", k."sold", k."returned", k."cancelled",
                   k."corrections", k."kept", k."low", k."high", k."few", k."inPurchases", k."shownCost", k."costPieces", k."purchaseOn", k."free", k."costUnnamed", k."off", k."apart", k."rows", k."rowsQuantity", k."rowsUnitCost", k."rowsMultiplied", k."rowsAmount",
                   k."realisable", k."dearer", k."isAbove", k."isDearer", k."isOff", k."isEven",
                   CASE WHEN k."sellingWhy" IS NULL AND k."few" AND NOT k."isAbove" AND k."why" IS NULL THEN 'SOLD_TOO_FEW' ELSE k."sellingWhy" END AS "sellingWhyNot",
                   ${selling === null ? sql`false` : sql`k."why" IS NULL AND k."sellingWhy" IS NULL AND (k."isAbove" OR NOT k."few")`} AS "sellingTested",
                   ${purchases === null ? sql`false` : sql`k."why" IS NULL AND k."purchaseWhy" IS NULL`} AS "purchaseTested",
                   k."isEven" OR COALESCE(k."why" IS NULL AND ((k."sellingWhy" IS NULL AND NOT k."isAbove" AND NOT k."few" AND (k."lower" OR COALESCE(k."returned", k."cancelled") IS NOT NULL))
                                                               OR (k."purchaseWhy" IS NULL AND NOT k."isDearer" AND k."free")), false) AS "isMarked"
              FROM (SELECT e.*, NOT e."isOff" AND COALESCE(e."apart" <> abs(e."off") AND e."apart" * 2 > e."ownHalf" AND ${raw(counts('e."apart"').replaceAll('j.', 'e.'))}, false) AS "isEven"
                      FROM (SELECT j.*, COALESCE(${raw(counts('(j."value" - j."realisable")'))}, false) AS "isAbove",
                                   COALESCE(j."dearer" * j."costPieces" * (2 * ${raw(costBelow ?? '1')}) > j."costHalf" AND ${raw(counts('j."dearer"'))}, false) AS "isDearer",
                                   COALESCE(abs(j."off") * 2 > j."ownHalf" AND ${raw(counts('abs(j."off")'))}, false) AS "isOff"
                              FROM worked j
                            OFFSET 0) e
                    OFFSET 0) k)`;

    /** Reasons with their items, for one side. */
    const why = (column: string) => `(SELECT COALESCE(jsonb_agg(jsonb_build_object('why', y."why", 'items', y."items", 'value', ${text('y."value"')}, 'unknown', y."unknown")), '[]') FROM (SELECT "${column}" AS "why", count(*)::int AS "items", sum("value") AS "value", count(*) FILTER (WHERE "unknown")::int AS "unknown" FROM judged WHERE "${column}" IS NOT NULL GROUP BY 1) y)`;
    const some = (where: string) => `count(*) FILTER (WHERE ${where})::int`;
    const itemsAt = (where: string) => `jsonb_build_object('items', ${some(where)}, 'value', ${text(`sum("value") FILTER (WHERE ${where})`)})`;
    const testedAt = (where: string) => `jsonb_build_object('items', ${some(where)}, 'value', ${text(`sum("value") FILTER (WHERE ${where})`)}, 'aboveZero', ${text(`sum("value") FILTER (WHERE ${where} AND "value" > 0)`)})`;
    const found = (where: string, amount: string) => `jsonb_build_object('items', ${some(where)}, 'amount', ${text(`sum(${amount}) FILTER (WHERE ${where})`)})`;
    const above = `"value" - "realisable"`;
    const figures = raw(`,
        figures AS (
            SELECT jsonb_build_object(
                'all', ${itemsAt('true')},
                'aboveZero', ${itemsAt('"value" > 0')},
                'belowZero', ${itemsAt('"value" < 0')},
                'unknown', ${some('"unknown"')},
                'marked', ${some('"isMarked"')},
                'nothingInStock', ${some(`"why" = 'NOTHING'`)},
                'selling', ${selling === null ? 'NULL::jsonb' : `jsonb_build_object(
                    'found', ${some('"inPrices"')}, 'tested', ${testedAt('"sellingTested"')},
                    'soldValue', ${fromSales ? text(`sum(CASE WHEN "value" < 0 THEN 0 ELSE ${rounded('"value" * least("kept", "quantity")', '1', '"quantity"', '1')} END) FILTER (WHERE "sellingTested")`) : 'NULL::text'},
                    'above', ${found('"isAbove"', above)}, 'small', ${found(`"sellingTested" AND NOT "isAbove" AND ${above} > 0`, above)},
                    'notTested', ${why('sellingWhyNot')},
                    'signs', jsonb_build_object('LOWER_PRICE_LATER', ${some('"sellingTested" AND "lower"')}, 'ONLY_LATER_PRICE', ${some('"sellingTested" AND "only"')}, 'FEW_SOLD', ${some('"sellingTested" AND "few"')}, 'RETURNS_LEFT_OUT', ${some('"sellingTested" AND "returned" > 0')},
                        'SALES_CANCELLED', ${some('"sellingTested" AND "cancelled" > 0')}, 'UNIT_NOT_IN_LIST', ${some('"sellingTested" AND "noUnit"')}, 'UNIT_NOT_IN_PRICES', ${some('"sellingTested" AND "priceUnnamed"')}))`},
                'purchases', ${purchases === null ? 'NULL::jsonb' : `jsonb_build_object(
                    'found', ${some('"inPurchases"')}, 'tested', ${testedAt('"purchaseTested"')},
                    'above', ${found('"isDearer"', '"dearer"')}, 'small', ${found('"dearer" > 0 AND NOT "isDearer"', '"dearer"')},
                    'notTested', ${why('purchaseWhy')}, 'signs', jsonb_build_object('FREE_GOODS', ${some('"purchaseTested" AND "free"')}, 'UNIT_NOT_IN_LIST', ${some('"purchaseTested" AND "noUnit"')}, 'UNIT_NOT_IN_PURCHASES', ${some('"purchaseTested" AND "costUnnamed"')}),
                    'decimals', (SELECT "decimals" FROM shown), 'amountDecimals', (SELECT "amountDecimals" FROM shown))`},
                'arithmetic', ${!ownArithmetic ? 'NULL::jsonb' : `CASE WHEN (SELECT "lines" FROM written) > 0 THEN jsonb_build_object(
                    'lines', (SELECT "lines" FROM written), 'tooHigh', ${found('"isOff" AND "off" > 0', '"off"')}, 'tooLow', ${found('"isOff" AND "off" < 0', '-"off"')},
                    'small', ${found('NOT "isOff" AND "off" <> 0', 'abs("off")')}, 'evenOut', ${found('"isEven"', '"apart"')}, 'decimals', (SELECT "decimals" FROM written)) END`},
                'listed', jsonb_build_object('ABOVE_SELLING_PRICE', least(${some('"isAbove"')}, ${RESULTS_LISTED_MAX}), 'ABOVE_LAST_PURCHASE', least(${some('"isDearer"')}, ${RESULTS_LISTED_MAX}),
                    'DOES_NOT_MULTIPLY', least(${some('"isOff"')}, ${RESULTS_LISTED_MAX}), 'MARKED', least(${some('"isMarked"')}, ${RESULTS_LISTED_MAX}),
                    'NOT_TESTED', least(${some(`"${selling === null ? 'purchaseWhy' : 'sellingWhyNot'}" IS NOT NULL`)}, ${RESULTS_LISTED_MAX}), 'NOT_COMPARED_WITH_PURCHASE', ${selling === null || purchases === null ? '0' : `least(${some('"purchaseWhy" IS NOT NULL')}, ${RESULTS_LISTED_MAX})`})
              ) AS "figures" FROM judged)`);

    // With a selling side, "not tested" means against a selling price; what was not compared with a purchase is listed apart.
    const notTested = selling === null ? '"purchaseWhy"' : '"sellingWhyNot"';
    const largest = (outcome: string, where: string, by: string) => `
            (SELECT '${outcome}' AS "outcome", row_number() OVER ()::int AS "rank", t.* FROM (SELECT * FROM judged WHERE ${where} ORDER BY ${by} DESC NULLS LAST, "code" COLLATE "C" LIMIT ${RESULTS_LISTED_MAX}) t)`;
    // For one piece, and only of what is listed: over every item it would take seconds for nothing.
    const each = (amount: string, pieces: string | null, up: string | null, down: string | null) => (up === null || down === null ? 'NULL::numeric' : rounded(amount, up, pieces, down));
    const called = sql`,
        called AS (SELECT i."itemCode", i."itemName", i."productGroup", i."unit" FROM "AuditDatasetItem" i WHERE i."tenantId" = ${ctx.tenantId} AND i."datasetId" = ${stockDatasetId})`;
    const listed = raw(`,
        listed AS (
            SELECT u."outcome", u."rank", u."code", n."itemName", n."productGroup", n."unit", u."quantity", u."value",
                   array_remove(ARRAY[CASE WHEN "lower" THEN 'LOWER_PRICE_LATER' END, CASE WHEN "only" THEN 'ONLY_LATER_PRICE' END, CASE WHEN "few" THEN 'FEW_SOLD' END, CASE WHEN "returned" > 0 THEN 'RETURNS_LEFT_OUT' END, CASE WHEN "cancelled" > 0 THEN 'SALES_CANCELLED' END,
                                      CASE WHEN "free" THEN 'FREE_GOODS' END, CASE WHEN "isEven" THEN 'ROWS_EVEN_OUT' END, CASE WHEN "noUnit" AND ("sellingTested" OR "purchaseTested") THEN 'UNIT_NOT_IN_LIST' END,
                                      CASE WHEN "sellingTested" AND "priceUnnamed" THEN 'UNIT_NOT_IN_PRICES' END, CASE WHEN "purchaseTested" AND "costUnnamed" THEN 'UNIT_NOT_IN_PURCHASES' END], NULL) AS "signs",
                   u."sellingWhyNot", u."purchaseWhy", ${each('u."shownPrice"', 'u."pieces"', net, netBelow)} AS "netPrice", CASE WHEN u."shownPrice" IS NOT NULL THEN u."priceOn" END AS "priceOn", u."realisable", CASE WHEN u."isAbove" THEN u."value" - u."realisable" END AS "excess", ${each('u."laterPrice"', null, net, netBelow)} AS "laterPrice", u."laterOn", u."sold", u."returned", u."cancelled", u."corrections", u."low", u."high",
                   ${each('u."shownCost"', 'u."costPieces"', cost, costBelow)} AS "purchaseCost", CASE WHEN u."shownCost" IS NOT NULL THEN u."purchaseOn" END AS "purchaseOn", CASE WHEN u."isDearer" THEN u."dearer" END AS "purchaseExcess", CASE WHEN u."isOff" OR u."isEven" THEN u."off" END AS "multiplied",
                   u."shownPrice" AS "priceInFile", u."laterPrice" AS "laterPriceInFile", u."shownCost" AS "costInFile", CASE WHEN u."shownCost" IS NOT NULL THEN u."costPieces" END AS "costPieces",
                   ${['rows', 'rowsQuantity', 'rowsUnitCost', 'rowsMultiplied', 'rowsAmount', 'apart'].map((column) => `CASE WHEN u."isOff" OR u."isEven" THEN u."${column}" END AS "own_${column}"`).join(', ')}
              FROM (${[
                  ...(selling === null ? [] : [largest('ABOVE_SELLING_PRICE', '"isAbove"', above)]),
                  ...(purchases === null ? [] : [largest('ABOVE_LAST_PURCHASE', '"isDearer"', '"dearer"')]),
                  ...(ownArithmetic ? [largest('DOES_NOT_MULTIPLY', '"isOff"', 'abs("off")')] : []),
                  largest('MARKED', '"isMarked"', '"value"'),
                  ...(selling === null && purchases === null ? [] : [largest('NOT_TESTED', `${notTested} IS NOT NULL`, '"value"')]),
                  ...(selling === null || purchases === null ? [] : [largest('NOT_COMPARED_WITH_PURCHASE', '"purchaseWhy" IS NOT NULL', '"value"')]),
              ].join(' UNION ALL ')}) u
              JOIN called n ON n."itemCode" = u."code")`);

    return sql`${list}${offered(ctx, run)}${bought(ctx, run)}${own(ctx, run)}${judged}${figures}${called}${listed}`;
}
