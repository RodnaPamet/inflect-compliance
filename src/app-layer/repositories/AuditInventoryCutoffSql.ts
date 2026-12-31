/**
 * WHAT A CUT-OFF TEST READS, in SQL (Infleqt Audit 7e, part 2): the receipts and issues of a
 * file of movements near the period end, grouped into documents by number, way and the day
 * they were booked. It only reads the client's data, and only what is COMPLETE with its
 * lines (`tests/guards/audit-dataset-single-write-seam.test.ts`); the read repository runs
 * it, and the rules are `lib/audit-inventory/cutoff.ts`'s.
 */
import { Prisma } from '@prisma/client';
import { DATASET_KIND_SPECS, valueSql } from '@/lib/audit-datasets/kinds';
import type { RequestContext } from '../types';

type Ctx = Pick<RequestContext, 'tenantId'>;
const { sql, raw } = Prisma;

/** Documents of one number found at most; one more says there are more. */
export const CUTOFF_SAME_NUMBER_MAX = 20;
/** Numbers of one way read for the gaps between them. */
export const CUTOFF_NUMBERS_MAX = 5_000;

function isoDay(day: string): string {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error('not a day');
    return day;
}
const dayLiteral = (day: string) => raw(`DATE '${isoDay(day)}'`);

/** The lines of a file of movements that may be read. */
const movementRows = (ctx: Ctx, datasetId: string) => sql`
    "AuditDatasetMovementRow" r WHERE r."tenantId" = ${ctx.tenantId} AND r."datasetId" = ${datasetId}
      AND EXISTS (SELECT 1 FROM "AuditDataset" d WHERE d."tenantId" = ${ctx.tenantId} AND d."id" = ${datasetId}
                     AND d."datasetKind" = 'STOCK_MOVEMENTS' AND d."status" = 'COMPLETE' AND d."linesRemovedAt" IS NULL)`;

const VALUE = () => valueSql(DATASET_KIND_SPECS.STOCK_MOVEMENTS.value!);

/** One document as the file has it. `value` carries the file's sign; NULL: a line of it has none. */
export interface DocumentRow {
    docNo: string;
    flow: 'IN' | 'OUT';
    bookedOn: string;
    lines: number;
    value: string | null;
}

/** The documents of the window, grouped. */
const documents = (ctx: Ctx, read: { datasetId: string; from: string; to: string }) => sql`
    SELECT r."docNo", r."flow", r."onDate", count(*)::int AS "lines",
           CASE WHEN count(${raw(VALUE())}) = count(*) THEN sum(${raw(VALUE())}) END AS "value"
      FROM ${movementRows(ctx, read.datasetId)}
       AND r."flow" IN ('IN', 'OUT') AND r."docNo" IS NOT NULL
       AND r."onDate" BETWEEN ${dayLiteral(read.from)} AND ${dayLiteral(read.to)}
     GROUP BY 1, 2, 3`;

/** Of one way and side of the period end: how many documents, their value without a sign, and how many have none. */
export interface ScopeRow {
    flow: 'IN' | 'OUT';
    side: 'BEFORE' | 'AFTER';
    documents: number;
    value: string;
    withoutValue: number;
}

export function cutoffScopeSql(ctx: Ctx, read: { datasetId: string; from: string; to: string; periodEnd: string }): Prisma.Sql {
    return sql`
        WITH d AS (${documents(ctx, read)})
        SELECT d."flow", CASE WHEN d."onDate" <= ${dayLiteral(read.periodEnd)} THEN 'BEFORE' ELSE 'AFTER' END AS "side",
               count(*)::int AS "documents", trim_scale(COALESCE(sum(abs(d."value")), 0))::text AS "value",
               count(*) FILTER (WHERE d."value" IS NULL)::int AS "withoutValue"
          FROM d GROUP BY 1, 2`;
}

/** The lines of the window that have no number, the last day of the file, and its last day of a receipt or issue. */
export interface FileEdges {
    linesWithoutNumber: number;
    /** Without a sign. NULL: one of them has no value. */
    linesWithoutNumberValue: string | null;
    lastDayInFile: string | null;
}

export function cutoffEdgesSql(ctx: Ctx, read: { datasetId: string; from: string; to: string }): Prisma.Sql {
    const value = raw(VALUE());
    const inWindow = sql`r."flow" IN ('IN', 'OUT') AND r."docNo" IS NULL AND r."onDate" BETWEEN ${dayLiteral(read.from)} AND ${dayLiteral(read.to)}`;
    return sql`
        SELECT (count(*) FILTER (WHERE ${inWindow}))::int AS "linesWithoutNumber",
               CASE WHEN count(${value}) FILTER (WHERE ${inWindow}) = count(*) FILTER (WHERE ${inWindow})
                    THEN trim_scale(COALESCE(sum(abs(${value})) FILTER (WHERE ${inWindow}), 0))::text END AS "linesWithoutNumberValue",
               to_char(max(r."onDate"), 'YYYY-MM-DD') AS "lastDayInFile"
          FROM ${movementRows(ctx, read.datasetId)}`;
}

/** Where a page of documents begins: after this one, in the order nearest to the period end first. */
export interface DocumentCursor {
    distance: number;
    bookedOn: string;
    flow: 'IN' | 'OUT';
    docNo: string;
}

/** A page of the window's documents, nearest to the period end first. One more than asked says there are more. */
export function cutoffDocumentsSql(ctx: Ctx, read: { datasetId: string; from: string; to: string; periodEnd: string; after: DocumentCursor | null; take: number }): Prisma.Sql {
    const distance = sql`abs(d."onDate" - ${dayLiteral(read.periodEnd)})`;
    const after = read.after
        ? sql`WHERE (${distance}, d."onDate", d."flow", d."docNo" COLLATE "C") > (${read.after.distance}::int, ${dayLiteral(read.after.bookedOn)}, ${read.after.flow}::text, ${read.after.docNo}::text COLLATE "C")`
        : sql``;
    return sql`
        WITH d AS (${documents(ctx, read)})
        SELECT d."docNo", d."flow", to_char(d."onDate", 'YYYY-MM-DD') AS "bookedOn", d."lines", trim_scale(d."value")::text AS "value", ${distance}::int AS "distance"
          FROM d ${after}
         ORDER BY ${distance}, d."onDate", d."flow", d."docNo" COLLATE "C"
         LIMIT ${read.take + 1}`;
}

/** The documents of one number and way anywhere in the file, the day they were booked first. */
export function cutoffDocumentsOfNumberSql(ctx: Ctx, read: { datasetId: string; docNo: string; flow: 'IN' | 'OUT' }): Prisma.Sql {
    return sql`
        SELECT r."docNo", r."flow", to_char(r."onDate", 'YYYY-MM-DD') AS "bookedOn", count(*)::int AS "lines",
               CASE WHEN count(${raw(VALUE())}) = count(*) THEN trim_scale(sum(${raw(VALUE())}))::text END AS "value"
          FROM ${movementRows(ctx, read.datasetId)} AND r."docNo" = ${read.docNo} AND r."flow" = ${read.flow}
         GROUP BY r."docNo", r."flow", r."onDate"
         ORDER BY r."onDate"
         LIMIT ${CUTOFF_SAME_NUMBER_MAX + 1}`;
}

/** The numbers of one way in the window, for the gaps between them. One more than the most says there are too many. */
export function cutoffNumbersSql(ctx: Ctx, read: { datasetId: string; from: string; to: string; flow: 'IN' | 'OUT' }): Prisma.Sql {
    return sql`
        SELECT DISTINCT r."docNo" COLLATE "C" AS "docNo"
          FROM ${movementRows(ctx, read.datasetId)}
           AND r."flow" = ${read.flow} AND r."docNo" IS NOT NULL
           AND r."onDate" BETWEEN ${dayLiteral(read.from)} AND ${dayLiteral(read.to)}
         ORDER BY 1
         LIMIT ${CUTOFF_NUMBERS_MAX + 1}`;
}
