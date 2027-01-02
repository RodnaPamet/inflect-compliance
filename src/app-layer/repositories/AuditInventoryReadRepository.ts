/**
 * HOW THE INVENTORY WORK READS THE CLIENT'S DATA (Infleqt Audit 7a). It reads the
 * tables of Phase 6 and writes nothing: importing is `AuditDatasetRepository`'s
 * and the summaries are `AuditDatasetSummaryRepository`'s
 * (`tests/guards/audit-dataset-single-write-seam.test.ts`).
 *
 *   - Every statement asks itself that the list is COMPLETE and added up. One
 *     deleted since the caller looked gives nothing, not what is left of it.
 *   - `"latestUnitValue" IS NULL` is true of every item of a stock list. It is
 *     there because the two indexes of the register hold only such rows.
 *   - Codes are in byte order (`COLLATE "C"`), here and in those indexes.
 *   - A search by code and one by name are two reads, joined. In one `OR` neither
 *     would find its index.
 */
import { Prisma } from '@prisma/client';
import { movementFactsSql, movementTypesSql, type MovementFacts } from './AuditInventoryAgeingSql';
import { CUTOFF_NUMBERS_MAX, CUTOFF_SAME_NUMBER_MAX, cutoffDocumentsOfNumberSql, cutoffDocumentsSql, cutoffEdgesSql, cutoffNumbersSql, cutoffScopeSql, type DocumentRow, type FileEdges, type ScopeRow } from './AuditInventoryCutoffSql';
import { COMPARISON_LIST_ROWS_MAX, COMPARISON_MOVE_ROWS_MAX, comparisonLastDaySql, comparisonListSql, comparisonMovesSql, type ListOfItem, type MoveRow } from './AuditInventoryComparisonSql';
import type { PrismaTx } from '@/lib/db-context';
import { DATASET_KIND_SPECS, columnTypeOf, valueSql, type DatasetColumn } from '@/lib/audit-datasets/kinds';
import { DATASETS_PER_AUDIT } from '@/lib/audit-datasets/limits';
import { UNIT_KEY } from '@/lib/audit-datasets/summaries';
import { COUNT_LINES_MAX, type DrawRound, type LeftOut } from '@/lib/audit-inventory/draw';
import { containsPattern } from '@/lib/db/like-text';
import { type RegisterLook, type RegisterOrder, type RegisterSearch, type StoredItem } from '@/lib/audit-inventory/register';
import type { RequestContext } from '../types';

type Ctx = Pick<RequestContext, 'tenantId'>;
const { sql, raw, join, empty } = Prisma;

/** What the inventory work asks of a dataset before it reads it. */
const FACTS_SELECT = {
    id: true,
    auditId: true,
    datasetKind: true,
    label: true,
    status: true,
    summaryStatus: true,
    summaryTries: true,
    summaryCutOffs: true,
    linesRemovedAt: true,
    presentColumns: true,
    blankCells: true,
    periodStart: true,
    periodEnd: true,
    currency: true,
    vatBasis: true,
    valueTotal: true,
    valueMissingRows: true,
    rowsTotal: true,
    contentHash: true,
    sourceFileSha256: true,
    sheetName: true,
    sourceItemId: true,
    createdAt: true,
    sourceItem: { select: { fileRecordId: true, fileDeletedAt: true } },
} as const satisfies Prisma.AuditDatasetSelect;
export type DatasetForInventory = Prisma.AuditDatasetGetPayload<{ select: typeof FACTS_SELECT }>;

/** What a record of the work says of a dataset it was made from. */
export type NamedDataset = Pick<Prisma.AuditDatasetGetPayload<object>, 'label' | 'currency' | 'periodEnd' | 'warnings' | 'roundedCells' | 'datasetKind' | 'linesRemovedAt'> & { deleted: boolean };

const amount = (column: string) => `trim_scale(i."${column}")::text AS "${column}"`;
const day = (column: string) => `to_char(i."${column}", 'YYYY-MM-DD') AS "${column}"`;
const ITEM = raw(['i."itemCode"', 'i."itemName"', 'i."productGroup"', 'i."unit"', 'i."unitVariants"', 'i."rowCount"', amount('quantity'), 'i."quantityRows"', amount('value'), 'i."valueRows"'].join(', '));

const LOOK: Record<RegisterLook, string> = {
    COST_MISSING: 'i."valueRows" IS DISTINCT FROM i."rowCount"',
    ZERO_QUANTITY: 'i."quantity" = 0',
    BELOW_ZERO: '(i."quantity" < 0 OR i."value" < 0)',
    SEVERAL_UNITS: 'i."unitVariants" > 1',
};

const BY_CODE = raw('i."itemCode" COLLATE "C"');
const BY_VALUE = raw('i."value" DESC NULLS LAST, i."itemCode" COLLATE "C"');

/** The items of a stock list that may be read. */
const itemsOf = (ctx: Ctx, datasetId: string) => sql`
    i."tenantId" = ${ctx.tenantId} AND i."datasetId" = ${datasetId} AND i."latestUnitValue" IS NULL
    AND EXISTS (SELECT 1 FROM "AuditDataset" d WHERE d."tenantId" = ${ctx.tenantId} AND d."id" = ${datasetId}
                   AND d."datasetKind" = 'STOCK_LIST' AND d."status" = 'COMPLETE' AND d."summaryStatus" = 'READY')`;

export interface RegisterQuery {
    datasetId: string;
    search: RegisterSearch | null;
    /** Undefined: every group. Null: the items without one. */
    group: string | null | undefined;
    look: RegisterLook | undefined;
    order: RegisterOrder;
    /** By code: the last code shown. */
    afterCode: string | null;
    /** By value: how many were shown. */
    skip: number;
    take: number;
}

export type StoredItemDetail = StoredItem & { lastMovementOn: string | null; lastMovementRows: number | null; nameVariants: number; groupVariants: number };

/** What another dataset says of the same code. */
export interface ItemElsewhere {
    datasetId: string;
    datasetKind: string;
    label: string;
    periodStart: string | null;
    periodEnd: string;
    currency: string | null;
    vatBasis: string | null;
    linesRemoved: boolean;
    unit: string | null;
    unitVariants: number;
    lastInOn: string | null;
    lastOutOn: string | null;
    latestUnitValue: string | null;
    latestUnitValueOn: string | null;
}

// ─── The draw of a test count (7b) ───

/** The lines of a stock list that may be read, in all its places or in these. */
const linesOf = (ctx: Ctx, datasetId: string, places: readonly string[]) => sql`
    "AuditDatasetStockRow" l WHERE l."tenantId" = ${ctx.tenantId} AND l."datasetId" = ${datasetId}
      AND EXISTS (SELECT 1 FROM "AuditDataset" d WHERE d."tenantId" = ${ctx.tenantId} AND d."id" = ${datasetId}
                     AND d."datasetKind" = 'STOCK_LIST' AND d."status" = 'COMPLETE' AND d."linesRemovedAt" IS NULL)
      ${places.length === 0 ? empty : sql`AND COALESCE(l."warehouse", '') = ANY (${[...places]}::text[])`}`;

const VALUE = valueSql(DATASET_KIND_SPECS.STOCK_LIST.value!);
const placeOf = (byPlace: boolean) => raw(byPlace ? `COALESCE(l."warehouse", '')` : `''::text`);
/** Each unit of the sample, an item or an item in a place, with its figures in the list. */
const unitsOf = (ctx: Ctx, from: ListToDraw, more: Prisma.Sql = empty) => sql`
    SELECT l."itemCode" AS "code", ${placeOf(from.byPlace)} AS "place", min(l."lineNo") AS "line", sum(l."quantity") AS "quantity",
           sum(${raw(VALUE)}) AS "value", count(${raw(VALUE)}) = count(*) AS "whole", min(${raw(UNIT_KEY)} COLLATE "C") <> max(${raw(UNIT_KEY)} COLLATE "C") AS "several",
           min(l."unit" COLLATE "C") AS "unit"${more}
      FROM ${linesOf(ctx, from.datasetId, from.places)}
     GROUP BY 1, 2`;
/** Why one cannot be drawn: the reasons of `LEFT_OUT_REASONS`, in their order. */
const WHY_LEFT_OUT = `WHEN u."several" THEN 'SEVERAL_UNITS' WHEN u."quantity" <= 0 THEN 'QUANTITY_NOT_POSITIVE'`;
const WHY_LEFT_OUT_BY_VALUE = `${WHY_LEFT_OUT} WHEN NOT u."whole" THEN 'NO_VALUE' WHEN u."value" <= 0 THEN 'VALUE_NOT_POSITIVE'`;
/** What was left out, per reason, and how many of the places chosen the list has. */
const summedUp = (from: ListToDraw) => sql`
    (SELECT COALESCE(jsonb_agg(jsonb_build_object('reason', o."why", 'units', o."units", 'value', trim_scale(o."value")::text)), '[]')
       FROM (SELECT "why", count(*)::int AS "units", sum("value") AS "value" FROM units WHERE "why" IS NOT NULL GROUP BY "why") o) AS "leftOut",
    ${from.places.length === 0 ? sql`0` : sql`(SELECT count(*)::int FROM (SELECT DISTINCT "place" FROM units) f)`} AS "placesFound"`;
/** The lines drawn, with the names the register shows them under, in the order of the client's file. */
const drawnLines = (ctx: Ctx, from: ListToDraw) => sql`
    (SELECT COALESCE(jsonb_agg(jsonb_build_object('basis', d."basis", 'code', d."code", 'place', d."place", 'line', d."line", 'name', i."itemName", 'group', i."productGroup", 'unit', d."unit",
                'quantity', trim_scale(d."quantity")::text, 'value', CASE WHEN d."whole" THEN trim_scale(d."value")::text END,
                'hitAt', trim_scale(d."hitAt")::text, 'secondHitAt', trim_scale(d."secondHitAt")::text, 'runningTo', trim_scale(d."runningTo")::text) ORDER BY d."line"), '[]')
       FROM drawn d LEFT JOIN "AuditDatasetItem" i ON i."tenantId" = ${ctx.tenantId} AND i."datasetId" = ${from.datasetId} AND i."itemCode" = d."code") AS "lines"`;

export interface ListToDraw {
    datasetId: string;
    byPlace: boolean;
    /** Empty: all of them. */
    places: readonly string[];
}

/** One line drawn. Amounts are decimal text. */
export interface DrawnLine {
    basis: 'CERTAIN' | 'DRAWN';
    code: string;
    place: string;
    /** Its first line in the client's file. */
    line: number;
    name: string | null;
    group: string | null;
    unit: string | null;
    quantity: string;
    value: string | null;
    hitAt: string | null;
    /** By value: it holds the hit of the next step too. */
    secondHitAt: string | null;
    runningTo: string | null;
}

export interface Drawn {
    /** What could be drawn. */
    units: number;
    /** Null: a value is missing in it. */
    value: string | null;
    leftOut: LeftOut[];
    placesFound: number;
    /** Not all of them when there are more than a count holds. */
    lines: DrawnLine[];
    /** Exact, also then, but for a draw by value of more hits than twice what a count holds: of that it is the number of hits. */
    linesDrawn: number;
}

export interface DrawnByValue extends Drawn {
    rounds: DrawRound[];
    interval: string;
    /** The hit in the first step. Null: nothing was left to chance. */
    startAt: string | null;
}

/** Where the hit of each step lies: a new place in each, from the seed (version 2), or the same in all, to draw a count of version 1 again. In cents, up to the interval. */
export type HitsOf = { seed: string } | { start: string };

/** What can be drawn by value. */
export interface Drawable {
    units: number;
    /** Decimal text. */
    value: string;
}
/** `lines`, `value` and `linesWithoutValue` are of all its rows in the file. */
export interface PlaceOfList {
    place: string;
    lines: number;
    value: string | null;
    linesWithoutValue: number;
    drawable: Drawable;
}

const TOTALS_SELECT = { id: true, rowsStored: true, valueTotal: true, valueMissingRows: true, costValueTotal: true, costMissingRows: true } as const satisfies Prisma.AuditDatasetSelect;
const FILE_SELECT = { sourceFileName: true, sourceFileSha256: true, sheetName: true, readingJson: true, mappingJson: true, leftOutAbove: true, leftOutBelow: true } as const satisfies Prisma.AuditDatasetSelect;

/** Until the transaction ends. Off for what an index holds in the order asked: until the statistics know a new list the planner would read it all and sort it. */
async function setSorting(db: PrismaTx, on: boolean): Promise<void> {
    await db.$queryRaw`SELECT set_config('enable_sort', ${on ? 'on' : 'off'}, true)`;
}

export interface MovementType {
    type: string | null;
    flow: string;
    lines: number;
    quantity: string;
}

export class AuditInventoryReadRepository {
    /** What a stock list has of the items of a count on another day (Infleqt Audit 7e). `cut`: more than the most read. */
    static async listForComparison(db: PrismaTx, ctx: Ctx, read: Parameters<typeof comparisonListSql>[1]): Promise<{ rows: ListOfItem[]; cut: boolean }> {
        if (read.itemCodes.length === 0) return { rows: [], cut: false };
        const rows = await db.$queryRaw<ListOfItem[]>(comparisonListSql(ctx, read));
        return { rows: rows.slice(0, COMPARISON_LIST_ROWS_MAX), cut: rows.length > COMPARISON_LIST_ROWS_MAX };
    }

    /** The movements of those items in the days between. `cut`: more than the most read. */
    static async movesForComparison(db: PrismaTx, ctx: Ctx, read: Parameters<typeof comparisonMovesSql>[1]): Promise<{ rows: MoveRow[]; cut: boolean }> {
        if (read.itemCodes.length === 0 || read.datasetIds.length === 0) return { rows: [], cut: false };
        const rows = await db.$queryRaw<MoveRow[]>(comparisonMovesSql(ctx, read));
        return { rows: rows.slice(0, COMPARISON_MOVE_ROWS_MAX), cut: rows.length > COMPARISON_MOVE_ROWS_MAX };
    }

    /** The last day these files of movements move something on. */
    static async lastMovementDay(db: PrismaTx, ctx: Ctx, datasetIds: readonly string[]): Promise<string | null> {
        if (datasetIds.length === 0) return null;
        const [row] = await db.$queryRaw<Array<{ lastDay: string | null }>>(comparisonLastDaySql(ctx, datasetIds));
        return row?.lastDay ?? null;
    }

    // ─── A cut-off test (Infleqt Audit 7e, part 2) ───

    /** By way and side of the period end, what the window holds. */
    static async cutoffScope(db: PrismaTx, ctx: Ctx, read: Parameters<typeof cutoffScopeSql>[1]): Promise<ScopeRow[]> {
        return db.$queryRaw<ScopeRow[]>(cutoffScopeSql(ctx, read));
    }

    /** The lines of the window without a number, and the last day of the file. */
    static async cutoffEdges(db: PrismaTx, ctx: Ctx, read: Parameters<typeof cutoffEdgesSql>[1]): Promise<FileEdges> {
        const [row] = await db.$queryRaw<FileEdges[]>(cutoffEdgesSql(ctx, read));
        return row ?? { linesWithoutNumber: 0, linesWithoutNumberValue: '0', lastDayInFile: null };
    }

    /** A page of the window's documents, nearest to the period end first. */
    static async cutoffDocuments(db: PrismaTx, ctx: Ctx, read: Parameters<typeof cutoffDocumentsSql>[1]): Promise<{ rows: Array<DocumentRow & { distance: number }>; more: boolean }> {
        const rows = await db.$queryRaw<Array<DocumentRow & { distance: number }>>(cutoffDocumentsSql(ctx, read));
        return { rows: rows.slice(0, read.take), more: rows.length > read.take };
    }

    /** The documents of one number and way anywhere in the file. `more`: there are more than are read. */
    static async cutoffDocumentsOfNumber(db: PrismaTx, ctx: Ctx, read: Parameters<typeof cutoffDocumentsOfNumberSql>[1]): Promise<{ rows: DocumentRow[]; more: boolean }> {
        const rows = await db.$queryRaw<DocumentRow[]>(cutoffDocumentsOfNumberSql(ctx, read));
        return { rows: rows.slice(0, CUTOFF_SAME_NUMBER_MAX), more: rows.length > CUTOFF_SAME_NUMBER_MAX };
    }

    /** The numbers of one way in the window. Null: too many to look for gaps between. */
    static async cutoffNumbers(db: PrismaTx, ctx: Ctx, read: Parameters<typeof cutoffNumbersSql>[1]): Promise<string[] | null> {
        const rows = await db.$queryRaw<Array<{ docNo: string }>>(cutoffNumbersSql(ctx, read));
        return rows.length > CUTOFF_NUMBERS_MAX ? null : rows.map(({ docNo }) => docNo);
    }

    /** The movement types of these files of movements (Infleqt Audit 7d), at most 101: one more says there are too many to tick. */
    static async movementTypes(db: PrismaTx, ctx: Ctx, datasetIds: readonly string[]): Promise<MovementType[]> {
        return db.$queryRaw<MovementType[]>(movementTypesSql(ctx, datasetIds));
    }

    /** What an ageing's warnings are said from, read before it. */
    static async movementFacts(db: PrismaTx, ctx: Ctx, run: Parameters<typeof movementFactsSql>[1]): Promise<MovementFacts> {
        // Its CTEs are materialized, and the planner takes each for one row: with nested loops it scanned the whole list
        // once for every line of movements, 119 s for 100,000 items (7H). Hash joins, as the calculation after it is made with.
        await db.$queryRaw`SELECT set_config('enable_nestloop', 'off', true), set_config('enable_mergejoin', 'off', true)`;
        const [facts] = await db.$queryRaw<MovementFacts[]>(movementFactsSql(ctx, run));
        await db.$queryRaw`SELECT set_config('enable_nestloop', 'on', true), set_config('enable_mergejoin', 'on', true)`;
        return facts!;
    }

    /** Before a read of the register: how long a statement may take, and no compiling, which takes longer than the read. Until the transaction ends. */
    static async prepare(db: PrismaTx, timeoutMs: number): Promise<void> {
        await db.$queryRaw`SELECT set_config('statement_timeout', ${String(timeoutMs)}, true), set_config('jit', 'off', true)`;
    }

    /** What an audit holds, newest first, without what was deleted. An audit takes no more of them than this reads. */
    static async listForAudit(db: PrismaTx, ctx: Ctx, auditId: string): Promise<DatasetForInventory[]> {
        return db.auditDataset.findMany({
            where: { tenantId: ctx.tenantId, auditId, status: { not: 'DELETED' }, audit: { deletedAt: null } },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            take: DATASETS_PER_AUDIT,
            select: FACTS_SELECT,
        });
    }

    static async get(db: PrismaTx, ctx: Ctx, datasetId: string): Promise<DatasetForInventory | null> {
        return db.auditDataset.findFirst({ where: { id: datasetId, tenantId: ctx.tenantId, audit: { deletedAt: null } }, select: FACTS_SELECT });
    }

    /** What these are called and whether they are still there, deleted ones too: a record of the work names them. */
    static async namesOf(db: PrismaTx, ctx: Ctx, datasetIds: readonly string[]): Promise<Map<string, NamedDataset>> {
        const found = await db.auditDataset.findMany({ where: { tenantId: ctx.tenantId, id: { in: [...datasetIds] } }, select: { id: true, label: true, currency: true, status: true, periodEnd: true, warnings: true, roundedCells: true, datasetKind: true, linesRemovedAt: true }, take: datasetIds.length });
        return new Map(found.map(({ id, status, ...rest }) => [id, { ...rest, deleted: status === 'DELETED' }]));
    }

    /** Which of these stock lists hold an item worth more than zero: of each its largest value, which the index has first. */
    static async listsWithValue(db: PrismaTx, ctx: Ctx, datasetIds: readonly string[]): Promise<Set<string>> {
        if (datasetIds.length === 0) return new Set();
        await setSorting(db, false);
        const found = await db.$queryRaw<Array<{ id: string }>>`
            SELECT w."id" FROM unnest(${[...datasetIds]}::text[]) AS w("id")
             CROSS JOIN LATERAL (SELECT i."value" FROM "AuditDatasetItem" i WHERE i."tenantId" = ${ctx.tenantId} AND i."datasetId" = w."id" AND i."latestUnitValue" IS NULL
                                  AND EXISTS (SELECT 1 FROM "AuditDataset" d WHERE d."tenantId" = ${ctx.tenantId} AND d."id" = w."id" AND d."status" = 'COMPLETE' AND d."summaryStatus" = 'READY')
                                  ORDER BY ${BY_VALUE} LIMIT 1) largest
             WHERE largest."value" > 0`;
        return new Set(found.map(({ id }) => id));
    }

    /** A page of the register. */
    static async items(db: PrismaTx, ctx: Ctx, query: RegisterQuery): Promise<StoredItem[]> {
        const { datasetId, search, group, look, skip, take } = query;
        const byCode = query.order === 'code';
        const order = byCode ? BY_CODE : BY_VALUE;
        // Where an index holds what is asked in the order asked, no sorting: until the
        // statistics know a new list the planner expects one row of it, and would read
        // them all for each page. For anything else it chooses well enough by itself.
        const inIndexOrder = group === undefined && !look && (search === null || (search.name === null && byCode));
        await setSorting(db, !inIndexOrder);
        const asked = sql`${itemsOf(ctx, datasetId)}
            ${group === undefined ? empty : group === null ? sql`AND i."productGroup" IS NULL` : sql`AND i."productGroup" = ${group}`}
            ${look ? sql`AND ${raw(LOOK[look])}` : empty}
            ${query.afterCode === null ? empty : sql`AND i."itemCode" COLLATE "C" > ${query.afterCode}`}`;
        if (search === null) return db.$queryRaw<StoredItem[]>`SELECT ${ITEM} FROM "AuditDatasetItem" i WHERE ${asked} ORDER BY ${order} OFFSET ${skip} LIMIT ${take}`;
        // Each reads as far as the page reaches, so that the page is right whatever the others find.
        const found = (what: Prisma.Sql) => sql`(SELECT ${ITEM}, i."value" AS "worth" FROM "AuditDatasetItem" i WHERE ${asked} AND ${what} ORDER BY ${order} LIMIT ${skip + take})`;
        const codes = search.codes.map(({ from, below }) => found(sql`i."itemCode" COLLATE "C" >= ${from} AND i."itemCode" COLLATE "C" < ${below}`));
        const names = search.name === null ? [] : [found(sql`i."itemName" ILIKE ${containsPattern(search.name)}`)];
        // An item two of them found is one: `UNION` keeps it once.
        return db.$queryRaw<StoredItem[]>`
            SELECT * FROM (${join([...codes, ...names], ' UNION ')}) f
             ORDER BY ${byCode ? empty : sql`f."worth" DESC NULLS LAST,`} f."itemCode" COLLATE "C" OFFSET ${skip} LIMIT ${take}`;
    }

    /** The items of these codes, for raising a finding or a request about them (7f); at most 50 codes, each by the list's key. */
    static async itemsOfCodes(db: PrismaTx, ctx: Ctx, datasetId: string, codes: readonly string[]): Promise<StoredItem[]> {
        if (codes.length === 0) return [];
        return db.$queryRaw<StoredItem[]>`SELECT ${ITEM} FROM "AuditDatasetItem" i WHERE ${itemsOf(ctx, datasetId)} AND i."itemCode" = ANY(${[...codes]}::text[]) ORDER BY ${BY_CODE}`;
    }

    /** How many items there are, how many each look finds, and the product groups, the largest first. One pass over the list. */
    static async facets(db: PrismaTx, ctx: Ctx, datasetId: string, groupsShown: number): Promise<{ items: number; looks: Record<RegisterLook, number>; groups: Array<{ name: string | null; items: number }>; cut: boolean }> {
        const looks = raw((Object.keys(LOOK) as RegisterLook[]).map((look) => `count(*) FILTER (WHERE ${LOOK[look]})::int AS "${look}"`).join(', '));
        const rows = await db.$queryRaw<Array<Record<RegisterLook, number> & { whole: boolean; name: string | null; items: number }>>`
            SELECT GROUPING(i."productGroup") = 1 AS "whole", i."productGroup" AS "name", count(*)::int AS "items", ${looks}
              FROM "AuditDatasetItem" i WHERE ${itemsOf(ctx, datasetId)}
             GROUP BY GROUPING SETS ((), (i."productGroup"))
             ORDER BY 1 DESC, 3 DESC, i."productGroup" COLLATE "C" LIMIT ${groupsShown + 2}`;
        const [whole, ...groups] = rows;
        const { COST_MISSING, ZERO_QUANTITY, BELOW_ZERO, SEVERAL_UNITS } = whole!;
        return {
            items: whole!.items,
            looks: { COST_MISSING, ZERO_QUANTITY, BELOW_ZERO, SEVERAL_UNITS },
            groups: groups.slice(0, groupsShown).map(({ name, items }) => ({ name, items })),
            cut: groups.length > groupsShown,
        };
    }

    static async item(db: PrismaTx, ctx: Ctx, datasetId: string, code: string): Promise<StoredItemDetail | null> {
        const [found] = await db.$queryRaw<StoredItemDetail[]>`
            SELECT ${ITEM}, ${raw(day('lastMovementOn'))}, i."lastMovementRows", i."nameVariants", i."groupVariants"
              FROM "AuditDatasetItem" i JOIN "AuditDataset" d ON d."tenantId" = i."tenantId" AND d."id" = i."datasetId"
             WHERE i."tenantId" = ${ctx.tenantId} AND i."datasetId" = ${datasetId} AND i."itemCode" = ${code}
               AND d."datasetKind" = 'STOCK_LIST' AND d."status" = 'COMPLETE' AND d."summaryStatus" = 'READY'`;
        return found ?? null;
    }

    /** The item's lines in the list, in the file's order. None once they were removed. */
    static async itemLines(db: PrismaTx, ctx: Ctx, datasetId: string, code: string, take: number): Promise<Array<{ lineNo: number; values: (string | null)[] }>> {
        const cell = (column: DatasetColumn) => {
            const type = columnTypeOf(column);
            return type === 'numeric' ? `trim_scale(l."${column}")::text` : type === 'date' ? `to_char(l."${column}", 'YYYY-MM-DD')` : `l."${column}"`;
        };
        return db.$queryRaw<Array<{ lineNo: number; values: (string | null)[] }>>`
            SELECT l."lineNo", ARRAY[${raw(DATASET_KIND_SPECS.STOCK_LIST.columns.map(cell).join(', '))}]::text[] AS "values"
              FROM "AuditDatasetStockRow" l
             WHERE l."tenantId" = ${ctx.tenantId} AND l."datasetId" = ${datasetId} AND l."itemCode" = ${code}
               AND EXISTS (SELECT 1 FROM "AuditDataset" d WHERE d."tenantId" = ${ctx.tenantId} AND d."id" = ${datasetId} AND d."status" = 'COMPLETE' AND d."linesRemovedAt" IS NULL)
             ORDER BY l."lineNo" LIMIT ${take}`;
    }

    /** What the audit's other data says of a code, by its key in each. */
    static async itemElsewhere(db: PrismaTx, ctx: Ctx, auditId: string, datasetId: string, code: string): Promise<ItemElsewhere[]> {
        return db.$queryRaw<ItemElsewhere[]>`
            SELECT d."id" AS "datasetId", d."datasetKind", d."label", to_char(d."periodStart", 'YYYY-MM-DD') AS "periodStart", to_char(d."periodEnd", 'YYYY-MM-DD') AS "periodEnd",
                   d."currency", d."vatBasis", d."linesRemovedAt" IS NOT NULL AS "linesRemoved", i."unit", i."unitVariants",
                   ${raw([day('lastInOn'), day('lastOutOn'), amount('latestUnitValue'), day('latestUnitValueOn')].join(', '))}
              FROM "AuditDataset" d JOIN "AuditDatasetItem" i ON i."tenantId" = d."tenantId" AND i."datasetId" = d."id" AND i."itemCode" = ${code}
             WHERE d."tenantId" = ${ctx.tenantId} AND d."auditId" = ${auditId} AND d."id" <> ${datasetId}
               AND d."datasetKind" <> 'STOCK_LIST' AND d."status" = 'COMPLETE' AND d."summaryStatus" IN ('READY', 'PARTIAL')
             ORDER BY d."datasetKind", d."periodEnd" DESC, d."id" LIMIT ${DATASETS_PER_AUDIT}`;
    }

    // ─── The draw of a test count (7b) ───

    /** One draw at a time in a workspace: false while another works. Held until the transaction ends. */
    static async takeDrawTurn(db: PrismaTx, ctx: Ctx): Promise<boolean> {
        const [turn] = await db.$queryRaw<Array<{ taken: boolean }>>`SELECT pg_try_advisory_xact_lock(hashtext('audit-inventory-draw'), hashtext(${ctx.tenantId})) AS "taken"`;
        return turn!.taken;
    }

    /**
     * Draw by value (`lib/audit-inventory/draw.ts`), in one pass over the list. `size`
     * is the interval the misstatement gave, or the number asked for. Every division is
     * of whole numbers, so none is rounded up.
     */
    static async drawByValue(db: PrismaTx, ctx: Ctx, from: ListToDraw, size: { interval: string } | { asked: number }, hits: HitsOf): Promise<DrawnByValue> {
        const asked = 'asked' in size ? size.asked : null;
        const interval = 'interval' in size ? size.interval : null;
        // No number typed can make more certain than this: `J` is at least half of what an equal share would be.
        const top = COUNT_LINES_MAX + 1;
        const intoStep = 'start' in hits
            ? sql`${hits.start}::numeric`
            : sql`(mod(('0x' || encode(sha256(convert_to(${hits.seed} || chr(10) || k, 'UTF8')), 'hex'))::numeric, p."interval" * 100) + 1) / 100`;
        const [found] = await db.$queryRaw<Array<Omit<DrawnByValue, 'rounds'> & { rounds: DrawRound[] }>>`
            WITH RECURSIVE units AS MATERIALIZED (SELECT u.*, CASE ${raw(WHY_LEFT_OUT_BY_VALUE)} END AS "why" FROM (${unitsOf(ctx, from)}) u),
            population AS MATERIALIZED (SELECT count(*)::int AS "units", COALESCE(sum("value"), 0) AS "total" FROM units WHERE "why" IS NULL),
            largest AS MATERIALIZED (
                SELECT "value", row_number() OVER (ORDER BY "value" DESC) AS "rank"
                  FROM (SELECT "value" FROM units WHERE "why" IS NULL AND ${asked}::int IS NOT NULL ORDER BY "value" DESC LIMIT ${top}) t),
            rounds AS (
                SELECT 1 AS "round", p."total", ${asked}::int AS "asked", j."interval", t."taken", t."worth", 0::bigint AS "before"
                  FROM population p,
                       LATERAL (SELECT COALESCE(${interval}::numeric, greatest(div(p."total" * 100, ${asked}::int) / 100, 0.01))::numeric AS "interval") j,
                       LATERAL (SELECT count(*) AS "taken", COALESCE(sum("value"), 0) AS "worth" FROM units WHERE "why" IS NULL AND "value" >= j."interval") t
                UNION ALL
                SELECT r."round" + 1, r."total" - r."worth", r."asked" - r."taken"::int, j."interval", t."taken", t."worth", r."before" + r."taken"
                  FROM rounds r,
                       LATERAL (SELECT greatest(div((r."total" - r."worth") * 100, r."asked" - r."taken") / 100, 0.01)::numeric AS "interval") j,
                       LATERAL (SELECT count(*) AS "taken", COALESCE(sum("value"), 0) AS "worth" FROM largest WHERE "rank" > r."before" + r."taken" AND "value" >= j."interval") t
                 WHERE r."asked" > r."taken" AND r."taken" > 0 AND r."total" > r."worth"),
            -- A line has two hits at most, so more than twice what a count holds is too much
            -- wherever they fall. Then none is worked out, which is what takes longest.
            plan AS MATERIALIZED (
                SELECT e.*, c.*, c."chance" AND 2 * e."certain" + c."fullSteps" <= ${2 * COUNT_LINES_MAX} AS "draws"
                  FROM (SELECT r."asked", r."taken", r."interval", r."total" - r."worth" AS "rest",
                               (SELECT min("interval") FROM rounds WHERE "taken" > 0) AS "certainFrom", (SELECT sum("taken") FROM rounds) AS "certain"
                          FROM rounds r ORDER BY r."round" DESC LIMIT 1) e,
                       LATERAL (SELECT e."rest" > 0 AND (e."asked" IS NULL OR e."asked" > e."taken") AS "chance", div(e."rest", e."interval") AS "fullSteps") c),
            -- What is left are units below the interval, so there are never more steps than units.
            steps AS MATERIALIZED (SELECT k AS "step", k * p."interval" + ${intoStep} AS "hitAt" FROM plan p, LATERAL generate_series(0, div(p."rest", p."interval")::bigint) k WHERE p."draws"),
            running AS (
                SELECT u.*, p."interval", sum(u."value") OVER (ORDER BY u."line" ROWS UNBOUNDED PRECEDING) AS "upTo"
                  FROM units u, plan p WHERE p."draws" AND u."why" IS NULL AND (p."certainFrom" IS NULL OR u."value" < p."certainFrom")),
            -- A unit lies in the step it begins in and at most in the next one, where it ends.
            hit AS MATERIALIZED (
                SELECT r.*, CASE WHEN f."hitAt" > r."upTo" - r."value" AND f."hitAt" <= r."upTo" THEN f."hitAt" END AS "first",
                       CASE WHEN l."step" > f."step" AND l."hitAt" <= r."upTo" THEN l."hitAt" END AS "next"
                  FROM running r JOIN steps f ON f."step" = div(r."upTo" - r."value", r."interval")::bigint
                       JOIN steps l ON l."step" = div(r."upTo", r."interval")::bigint
                 WHERE (f."hitAt" > r."upTo" - r."value" AND f."hitAt" <= r."upTo") OR (l."step" > f."step" AND l."hitAt" <= r."upTo")),
            drawn AS (
                (SELECT 'CERTAIN' AS "basis", "code", "place", "line", "unit", "quantity", "value", "whole", NULL::numeric AS "hitAt", NULL::numeric AS "secondHitAt", NULL::numeric AS "runningTo"
                  FROM units WHERE "why" IS NULL AND "value" >= (SELECT "certainFrom" FROM plan) LIMIT ${COUNT_LINES_MAX})
                UNION ALL
                (SELECT 'DRAWN', "code", "place", "line", "unit", "quantity", "value", "whole", COALESCE("first", "next"), CASE WHEN "first" IS NOT NULL THEN "next" END, "upTo" FROM hit LIMIT ${COUNT_LINES_MAX}))
            SELECT p."units", trim_scale(p."total")::text AS "value", ${summedUp(from)},
                   (SELECT jsonb_agg(jsonb_build_object('total', trim_scale("total")::text, 'asked', "asked", 'interval', round("interval", 2)::text,
                                                        'taken', "taken", 'takenValue', trim_scale("worth")::text) ORDER BY "round") FROM rounds) AS "rounds",
                   round(plan."interval", 2)::text AS "interval", (SELECT round("hitAt", 2)::text FROM steps WHERE "step" = 0) AS "startAt",
                   (plan."certain" + CASE WHEN plan."chance" AND NOT plan."draws" THEN plan."fullSteps" ELSE (SELECT count(*) FROM hit) END)::int AS "linesDrawn",
                   ${drawnLines(ctx, from)}
              FROM population p, plan`;
        return found!;
    }

    /** Draw at random (`lib/audit-inventory/draw.ts`), in one pass over the list. */
    static async drawAtRandom(db: PrismaTx, ctx: Ctx, from: ListToDraw, asked: number, seed: string): Promise<Drawn> {
        const [found] = await db.$queryRaw<Drawn[]>`
            WITH units AS MATERIALIZED (SELECT u.*, CASE ${raw(WHY_LEFT_OUT)} END AS "why" FROM (${unitsOf(ctx, from)}) u),
            drawn AS MATERIALIZED (
                SELECT 'DRAWN' AS "basis", "code", "place", "line", "unit", "quantity", "value", "whole", NULL::numeric AS "hitAt", NULL::numeric AS "secondHitAt", NULL::numeric AS "runningTo"
                  FROM units WHERE "why" IS NULL
                 ORDER BY sha256(convert_to(${seed} || chr(10) || "code" || chr(10) || "place", 'UTF8')) LIMIT ${asked})
            SELECT p."units", CASE WHEN p."whole" THEN trim_scale(p."total")::text END AS "value", ${summedUp(from)}, (SELECT count(*)::int FROM drawn) AS "linesDrawn", ${drawnLines(ctx, from)}
              FROM (SELECT count(*)::int AS "units", sum("value") AS "total", bool_and("whole") AS "whole" FROM units WHERE "why" IS NULL) p`;
        return found!;
    }

    /** One item in one place, as the list has it, for a line added by hand. `elsewhere`: the list has the item, but not there. */
    static async unitInList(db: PrismaTx, ctx: Ctx, from: ListToDraw, code: string, place: string): Promise<{ unit: Omit<DrawnLine, 'basis' | 'hitAt' | 'secondHitAt' | 'runningTo' | 'quantity'> & { quantity: string | null } | null; elsewhere: boolean }> {
        const lines = linesOf(ctx, from.datasetId, []);
        const [unit] = await db.$queryRaw<Array<Omit<DrawnLine, 'basis' | 'hitAt' | 'secondHitAt' | 'runningTo' | 'quantity'> & { quantity: string | null }>>`
            SELECT l."itemCode" AS "code", ${place} AS "place", min(l."lineNo") AS "line", min(l."itemName" COLLATE "C") AS "name", min(l."productGroup" COLLATE "C") AS "group",
                   min(l."unit" COLLATE "C") AS "unit",
                   -- Pieces added to boxes are no quantity.
                   CASE WHEN min(${raw(UNIT_KEY)} COLLATE "C") <> max(${raw(UNIT_KEY)} COLLATE "C") THEN NULL ELSE trim_scale(sum(l."quantity"))::text END AS "quantity",
                   CASE WHEN count(${raw(VALUE)}) = count(*) THEN trim_scale(sum(${raw(VALUE)}))::text END AS "value"
              FROM ${lines} AND l."itemCode" = ${code} AND ${placeOf(from.byPlace)} = ${place}
             GROUP BY l."itemCode"`;
        if (unit) return { unit, elsewhere: false };
        const [other] = await db.$queryRaw<Array<{ one: number }>>`SELECT 1 AS "one" FROM ${lines} AND l."itemCode" = ${code} LIMIT 1`;
        return { unit: null, elsewhere: other !== undefined };
    }

    /** What can be drawn from a list by value, whole and in each place, `''` for what has none. By the rules of the draw itself, in one pass over it. */
    static async drawableOf(db: PrismaTx, ctx: Ctx, from: ListToDraw, placesShown: number): Promise<{ whole: Drawable; places: PlaceOfList[]; cut: boolean }> {
        const rows = await db.$queryRaw<Array<Omit<PlaceOfList, 'drawable'> & { units: number; canBeDrawn: string }>>`
            WITH units AS MATERIALIZED (
                SELECT u.*, CASE ${raw(WHY_LEFT_OUT_BY_VALUE)} END AS "why"
                  FROM (${unitsOf(ctx, from, sql`, count(*) AS "lines", count(${raw(VALUE)}) AS "valued"`)}) u)
            SELECT "place", COALESCE(sum("lines"), 0)::int AS "lines", trim_scale(sum("value"))::text AS "value", COALESCE(sum("lines" - "valued"), 0)::int AS "linesWithoutValue",
                   count(*) FILTER (WHERE "why" IS NULL)::int AS "units", trim_scale(COALESCE(sum("value") FILTER (WHERE "why" IS NULL), 0))::text AS "canBeDrawn"
              FROM units GROUP BY GROUPING SETS ((), ("place"))
             ORDER BY GROUPING("place") DESC, "place" COLLATE "C" LIMIT ${placesShown + 2}`;
        const [whole, ...places] = rows.map(({ units, canBeDrawn, ...row }) => ({ ...row, drawable: { units, value: canBeDrawn } }));
        return { whole: whole!.drawable, places: places.slice(0, placesShown), cut: places.length > placesShown };
    }

    static async hasPlace(db: PrismaTx, ctx: Ctx, datasetId: string, place: string): Promise<boolean> {
        const found = await db.$queryRaw<unknown[]>`SELECT 1 FROM ${linesOf(ctx, datasetId, [place])} LIMIT 1`;
        return found.length > 0;
    }

    /** The client's file a list came from and how it was read. Both are known also once the list was deleted. */
    /** What the import summed of these files, which a margin reconciles to (8H). */
    static async totalsOf(db: PrismaTx, ctx: Ctx, datasetIds: readonly string[]): Promise<Map<string, Prisma.AuditDatasetGetPayload<{ select: typeof TOTALS_SELECT }>>> {
        if (datasetIds.length === 0) return new Map();
        const rows = await db.auditDataset.findMany({ where: { tenantId: ctx.tenantId, id: { in: [...datasetIds] } }, select: TOTALS_SELECT, take: datasetIds.length });
        return new Map(rows.map((row) => [row.id, row]));
    }

    static async fileOf(db: PrismaTx, ctx: Ctx, datasetId: string): Promise<Prisma.AuditDatasetGetPayload<{ select: typeof FILE_SELECT }> | null> {
        return db.auditDataset.findFirst({ where: { id: datasetId, tenantId: ctx.tenantId }, select: FILE_SELECT });
    }
}
