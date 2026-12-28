/**
 * The PM module's reads of the work-item transition record (Islestone
 * module A6b, and its analytics since A22; Islestone's
 * `WorkItemTransitionRepository.ts`, same licensor). The only module with
 * queries against `WorkItemTransition`, whose one writer is the trigger
 * `pm.work_item_transition_record`; `app_user` reads it and writes none of
 * it. Every query filters by `tenantId` (row-level security and the module
 * policy also scope it).
 *
 * The analytics reads take only rows at or before the moment of reading, and
 * judge each row's recorded project against the caller's visibility (live
 * projects, archived ones included: their history counts). Their SQL
 * implements the pure rules of `domain/pm/analytics/`, each with a property
 * test against them (`tests/integration/pm-analytics-record.test.ts`). A
 * completion is spelled exactly as the partial index
 * `WorkItemTransition_completions` is declared, a creation as
 * `WorkItemTransition_creations` is, each with `"importId" IS NULL`: an insert
 * row an import wrote (A39a) is the item's arrival, never a creation, a
 * completion or an entry into Started, in every read here.
 *
 * A row written because an item's dates alone changed (7.0, `datesOnly`) is no
 * part of any figure: every read here leaves it out (`NOT x."datesOnly"`), so
 * it sees exactly the rows it saw before the dates were kept. It repeats the
 * item's picture, but where it stands among the rows counts: as the first row
 * of an item from before the record, or the first after an import's arrival,
 * it would be an entry into Started, a first day of history, an item in the
 * flow. A completion and a creation need no such predicate: their own (another
 * category before, or none) no such row meets. The one read that takes them is
 * `dueDateMoves` (7.4a): it asks what the dates did. The rule is held for every
 * read by `tests/unit/pm/transition-reads-leave-date-rows-out.test.ts`.
 */
import { Prisma, type WorkflowStateCategory } from '@prisma/client';

import type { FlowBucket, FlowDelta } from '@/app-layer/domain/pm/analytics/flow';
import type { WaitSegment } from '@/app-layer/domain/pm/analytics/waiting';
import type { Place, PlaceChange } from '@/app-layer/domain/pm/status/changes';
import type { EpochDay } from '@/app-layer/domain/pm/schedule/calendar';
import type { ProjectVisibility } from '@/app-layer/policies/pm/project-visibility';
import type { PrismaTx } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import { firmKey } from '@/lib/pm/firms/firm';

type Ctx = Pick<RequestContext, 'tenantId'>;

/** The most items a burn-up follows (an item ever in the cycle); one past it marks the chart truncated. */
export const BURN_UP_ITEM_CAP = 5_000;
/** The most transitions a burn-up reads (several changes per item). */
export const BURN_UP_TRANSITION_CAP = 100_000;

export interface TransitionRow {
    id: bigint;
    workItemId: string;
    projectId: string;
    cycleId: string | null;
    stateCategory: WorkflowStateCategory;
    deleted: boolean;
    at: Date;
    /** The estimate the row records (A19a); NULL in rows written before. */
    estimatePoints: number | null;
    estimateMinutes: number | null;
}

/** A filter on a recorded id column: these ids, and/or NULL ("none"). */
export interface RecordedIdFilter {
    ids: readonly string[];
    none: boolean;
}

/**
 * What a read covers. Recorded fields are judged on each row as recorded
 * (Islestone's decision 315); `itemIds` is the set a filter on current values selected
 * (null: no such filter).
 */
export interface RecordScope {
    visibility: ProjectVisibility;
    projectIds: readonly string[] | null;
    teamIds: readonly string[] | null;
    cycle: RecordedIdFilter | null;
    milestone: RecordedIdFilter | null;
    itemIds: readonly string[] | null;
}

/** An instant as the record stores it: `timestamp(3)` in UTC. */
function ts(at: Date): Prisma.Sql {
    return Prisma.sql`(${at.toISOString()}::timestamptz AT TIME ZONE 'UTC')`;
}

/** The epoch day a row's instant falls on in `tz`. */
function dayOf(column: Prisma.Sql, tz: string): Prisma.Sql {
    return Prisma.sql`((((${column}) AT TIME ZONE 'UTC') AT TIME ZONE ${tz})::date - DATE '1970-01-01')`;
}

function idFilterSql(column: Prisma.Sql, f: RecordedIdFilter): Prisma.Sql {
    if (f.none && f.ids.length > 0) return Prisma.sql`(${column} IS NULL OR ${column} = ANY(${[...f.ids]}::text[]))`;
    if (f.none) return Prisma.sql`${column} IS NULL`;
    return Prisma.sql`${column} = ANY(${[...f.ids]}::text[])`;
}

/** The scope's predicate on a row aliased `a`: its recorded project visible, and every recorded filter. */
function scopeSql(ctx: Ctx, a: string, s: RecordScope): Prisma.Sql {
    const col = (name: string) => Prisma.raw(`${a}."${name}"`);
    const all = s.visibility.kind === 'ALL';
    const granted = s.visibility.kind === 'GRANTED' ? [...s.visibility.projectIds] : [];
    const parts: Prisma.Sql[] = [
        Prisma.sql`${col('projectId')} IN (SELECT vp."id" FROM "pm"."Project" vp WHERE vp."tenantId" = ${ctx.tenantId} AND vp."deletedAt" IS NULL AND (${all}::boolean OR vp."id" = ANY(${granted}::text[])))`,
    ];
    if (s.projectIds) parts.push(Prisma.sql`${col('projectId')} = ANY(${[...s.projectIds]}::text[])`);
    if (s.teamIds) parts.push(Prisma.sql`${col('teamId')} = ANY(${[...s.teamIds]}::text[])`);
    if (s.cycle) parts.push(idFilterSql(col('cycleId'), s.cycle));
    if (s.milestone) parts.push(idFilterSql(col('milestoneId'), s.milestone));
    return Prisma.join(parts, ' AND ');
}

function itemSql(a: string, s: RecordScope): Prisma.Sql {
    return s.itemIds ? Prisma.sql`AND ${Prisma.raw(`${a}."workItemId"`)} = ANY(${[...s.itemIds]}::text[])` : Prisma.empty;
}

/**
 * The completions of the window `[from, to)` that count as of `asOf` (Islestone's
 * decision 311), as a CTE body named `done`.
 *
 * "No later row of the item leaves Done" is a correlated scalar subquery with
 * `LIMIT 1` compared with NULL, never `NOT EXISTS` (Islestone's issue 146): the planner
 * pulls a `NOT EXISTS` up into an anti-join, and once its estimate of the
 * window's completions grows past about a thousand it costs a hash anti-join
 * over every row of the workspace's record (a sequential scan) below the
 * per-completion probes, so the plan flips as the record is written to. A
 * scalar subquery is never pulled up: each completion probes its own item's
 * rows on `WorkItemTransition_tenantId_workItemId_at_idx`, whatever the
 * statistics say. The answer is the same (`SELECT 1` is NULL exactly when no
 * row matches).
 */
function completionsCte(ctx: Ctx, s: RecordScope, from: Date, to: Date, asOf: Date): Prisma.Sql {
    const t = ctx.tenantId;
    return Prisma.sql`
        SELECT c."id", c."workItemId", c."at", c."teamId", c."projectId"
          FROM "pm"."WorkItemTransition" c
         WHERE c."tenantId" = ${t}
           AND c."stateCategory" = 'DONE' AND c."fromStateCategory" IS DISTINCT FROM 'DONE' AND c."importId" IS NULL
           AND c."at" >= ${ts(from)} AND c."at" < ${ts(to)} AND c."at" <= ${ts(asOf)}
           AND ${scopeSql(ctx, 'c', s)}
           ${itemSql('c', s)}
           AND (
               SELECT 1 FROM "pm"."WorkItemTransition" l
                WHERE l."tenantId" = ${t} AND l."workItemId" = c."workItemId"
                  AND l."at" >= c."at" AND l."at" <= ${ts(asOf)}
                  AND (l."at" > c."at" OR l."id" > c."id")
                  AND l."stateCategory" <> 'DONE' AND NOT l."datesOnly"
                LIMIT 1) IS NULL
           AND NOT COALESCE((
               SELECT z."deleted" FROM "pm"."WorkItemTransition" z
                WHERE z."tenantId" = ${t} AND z."workItemId" = c."workItemId" AND z."at" <= ${ts(asOf)} AND NOT z."datesOnly"
                ORDER BY z."at" DESC, z."id" DESC LIMIT 1), true)`;
}

export interface CompletionDurationRow {
    workItemId: string;
    teamId: string;
    completedAt: Date;
    startedAt: Date | null;
    /** The first recorded row; null when it is an import's arrival (A39a). */
    createdAt: Date | null;
}

/** One change of an item's due date as the record holds it (7.4a). */
export interface DueDateMoveRow {
    workItemId: string;
    at: Date;
    /** The date before the change; null: none. */
    from: Date | null;
    /** The date the item had at the end of the window. */
    after: Date | null;
}

export interface AgeRow {
    id: string;
    teamId: string;
    number: number;
    title: string;
    keyPrefix: string;
    startedAt: Date;
    total: number;
}

/** One row of an item with a completion in a forecast's record read (A23a). */
export interface CompletionSpanDbRow {
    workItemId: string;
    seq: number;
    at: Date;
    stateCategory: WorkflowStateCategory;
    fromStateCategory: WorkflowStateCategory | null;
    deleted: boolean;
    /** A completion row whose recorded project is in the read's scope (and visible). */
    inScope: boolean;
}

/** Which projects a forecast's history reads (A23a): visibility, and these projects or this team's. */
export interface HistoryProjects {
    visibility: ProjectVisibility;
    projectIds: readonly string[] | null;
    teamId: string | null;
}

export class WorkItemTransitionRepository {
    // ── The cycle burn-up (A6b) ───────────────────────────────────────

    /**
     * The items ever recorded in a cycle, by id, one past the cap. The one read
     * that does not name `datesOnly`: an item is in a cycle by a row that put it
     * there, so a date row adds no id, and asking for the column would take the
     * read off the index alone.
     */
    static async itemIdsEverInCycle(db: PrismaTx, ctx: Ctx, cycleId: string): Promise<string[]> {
        const rows = await db.workItemTransition.findMany({
            where: { tenantId: ctx.tenantId, cycleId },
            distinct: ['workItemId'],
            orderBy: { workItemId: 'asc' },
            take: BURN_UP_ITEM_CAP + 1,
            select: { workItemId: true },
        });
        return rows.map((r) => r.workItemId);
    }

    /** Every transition of the items up to `until` (the burn-up's facts). */
    static async transitionsOf(db: PrismaTx, ctx: Ctx, workItemIds: readonly string[], until: Date): Promise<TransitionRow[]> {
        if (workItemIds.length === 0) return [];
        return db.workItemTransition.findMany({
            where: { tenantId: ctx.tenantId, workItemId: { in: [...workItemIds] }, at: { lte: until }, datesOnly: false },
            orderBy: [{ at: 'asc' }, { id: 'asc' }],
            take: BURN_UP_TRANSITION_CAP,
            select: { id: true, workItemId: true, projectId: true, cycleId: true, stateCategory: true, deleted: true, at: true, estimatePoints: true, estimateMinutes: true },
        });
    }

    // ── Analytics (A22a) ──────────────────────────────────────────────

    /**
     * Throughput: the completions of `[from, to)` counting as of `asOf`, per
     * day in `tz` (epoch days). Grouped in the database; the caller compares
     * the total with its bound.
     */
    static async completionsPerDay(db: PrismaTx, ctx: Ctx, s: RecordScope, window: { from: Date; to: Date; asOf: Date; tz: string }): Promise<Array<{ day: EpochDay; count: number }>> {
        const rows = await db.$queryRaw<Array<{ day: number; count: number }>>(Prisma.sql`
            WITH done AS (${completionsCte(ctx, s, window.from, window.to, window.asOf)})
            SELECT ${dayOf(Prisma.sql`done."at"`, window.tz)}::int AS "day", count(*)::int AS "count"
              FROM done
             GROUP BY 1`);
        return rows.map((r) => ({ day: Number(r.day), count: Number(r.count) }));
    }

    /**
     * Cycle time and lead time: each completion of the window counting as of
     * `asOf`, with its first entry into Started at or before it and its first
     * recorded row, the newest first; at most `take`.
     */
    static async completionDurations(db: PrismaTx, ctx: Ctx, s: RecordScope, window: { from: Date; to: Date; asOf: Date }, take: number): Promise<CompletionDurationRow[]> {
        const t = ctx.tenantId;
        return db.$queryRaw<CompletionDurationRow[]>(Prisma.sql`
            WITH done AS (${completionsCte(ctx, s, window.from, window.to, window.asOf)})
            SELECT d."workItemId", d."teamId", d."at" AS "completedAt",
                   (SELECT min(st."at") FROM "pm"."WorkItemTransition" st
                     WHERE st."tenantId" = ${t} AND st."workItemId" = d."workItemId" AND st."stateCategory" = 'STARTED' AND st."importId" IS NULL AND NOT st."datesOnly" AND st."at" <= d."at") AS "startedAt",
                   (SELECT CASE WHEN f."importId" IS NULL THEN f."at" END FROM "pm"."WorkItemTransition" f
                     WHERE f."tenantId" = ${t} AND f."workItemId" = d."workItemId" AND NOT f."datesOnly"
                     ORDER BY f."at", f."id" LIMIT 1) AS "createdAt"
              FROM done d
             ORDER BY d."at" DESC, d."id" DESC
             LIMIT ${take}`);
    }

    /**
     * Counts: the completions of the window counting as of `asOf`, and the
     * items created in it (their first row, its recorded scope) that are live
     * as of `asOf`.
     */
    static async windowCounts(db: PrismaTx, ctx: Ctx, s: RecordScope, window: { from: Date; to: Date; asOf: Date }): Promise<{ done: number; created: number }> {
        const t = ctx.tenantId;
        const [row] = await db.$queryRaw<Array<{ done: number; created: number }>>(Prisma.sql`
            WITH done AS (${completionsCte(ctx, s, window.from, window.to, window.asOf)})
            SELECT (SELECT count(*) FROM done)::int AS "done",
                   (SELECT count(*) FROM "pm"."WorkItemTransition" c
                     WHERE c."tenantId" = ${t} AND c."fromStateCategory" IS NULL AND c."importId" IS NULL
                       AND c."at" >= ${ts(window.from)} AND c."at" < ${ts(window.to)} AND c."at" <= ${ts(window.asOf)}
                       AND ${scopeSql(ctx, 'c', s)}
                       ${itemSql('c', s)}
                       AND NOT COALESCE((
                           SELECT z."deleted" FROM "pm"."WorkItemTransition" z
                            WHERE z."tenantId" = ${t} AND z."workItemId" = c."workItemId" AND z."at" <= ${ts(window.asOf)} AND NOT z."datesOnly"
                            ORDER BY z."at" DESC, z."id" DESC LIMIT 1), true))::int AS "created"`);
        return { done: Number(row?.done ?? 0), created: Number(row?.created ?? 0) };
    }

    /**
     * The items a flow follows: every item with a row in scope at or before
     * `until`, at most `take` (the caller reads one past its bound).
     */
    static async flowItemIds(db: PrismaTx, ctx: Ctx, s: RecordScope, until: Date, take: number): Promise<string[]> {
        const rows = await db.$queryRaw<Array<{ workItemId: string }>>(Prisma.sql`
            SELECT DISTINCT t."workItemId"
              FROM "pm"."WorkItemTransition" t
             WHERE t."tenantId" = ${ctx.tenantId} AND t."at" <= ${ts(until)} AND NOT t."datesOnly"
               AND ${scopeSql(ctx, 't', s)}
               ${itemSql('t', s)}
             LIMIT ${take}`);
        return rows.map((r) => r.workItemId);
    }

    /**
     * The flow sweep in the database (Islestone's decision 331): each row of the items
     * up to `asOf` (and before the day after `toDay` begins) given its bucket
     * (`domain/analytics/flow.ts`) and its weight under the measure; every
     * change of either becomes a −1 and a +1 on its day (rows before the
     * window on the day before it); summed per day and bucket.
     * `flowFromDeltas` turns the rows into the series. The scope's predicate
     * is COALESCEd: a NULL recorded cycle or milestone against an id filter
     * is out of scope, never "unknown".
     *
     * The items' rows are read on `WorkItemTransition_tenantId_workItemId_at_idx`
     * with the ids as `ANY(ARRAY(SELECT … FROM unnest(…)))` (Islestone's issue 166): the planner cannot see the length of a
     * sub-select's array, so it probes the index for the ids, whatever their
     * number. With the array bound directly (`= ANY($n)`) it saw the largest
     * project's 20,000 items at 100k and read the record of every workspace
     * with a sequential scan (at 10k, a bitmap over the whole workspace's
     * cycle index); now the cost grows with the items followed, never with
     * the table.
     */
    static async flowDeltas(
        db: PrismaTx,
        ctx: Ctx,
        s: RecordScope,
        itemIds: readonly string[],
        window: { fromDay: EpochDay; end: Date; asOf: Date; tz: string; doneSince: Date | null; measure: 'items' | 'points' | 'hours' },
    ): Promise<FlowDelta[]> {
        if (itemIds.length === 0) return [];
        const t = ctx.tenantId;
        const weight =
            window.measure === 'items' ? Prisma.sql`1` : window.measure === 'points' ? Prisma.sql`t."estimatePoints"` : Prisma.sql`t."estimateMinutes"`;
        const since = window.doneSince ? Prisma.sql`${ts(window.doneSince)}` : Prisma.sql`NULL::timestamp`;
        const rows = await db.$queryRaw<Array<{ day: number; bucket: FlowBucket; count: number; weight: bigint | number; unestimated: number }>>(Prisma.sql`
            WITH r AS (
                SELECT t."workItemId", t."id", t."at",
                       CASE
                           WHEN t."deleted" OR t."stateCategory" = 'CANCELLED' OR NOT COALESCE((${scopeSql(ctx, 't', s)}), false) THEN 'OUT'
                           WHEN t."stateCategory" = 'DONE' THEN
                               CASE WHEN ${since} IS NOT NULL
                                     AND COALESCE(max(CASE WHEN t."stateCategory" = 'DONE' AND t."fromStateCategory" IS DISTINCT FROM 'DONE' AND t."importId" IS NULL THEN t."at" END) OVER w, '-infinity'::timestamp) < ${since}
                                    THEN 'DONE_BEFORE' ELSE 'DONE' END
                           ELSE t."stateCategory"::text
                       END AS "bucket",
                       ${weight} AS "w"
                  FROM "pm"."WorkItemTransition" t
                 WHERE t."tenantId" = ${t} AND t."workItemId" = ANY(ARRAY(SELECT u."id" FROM unnest(${[...itemIds]}::text[]) AS u("id")))
                   AND t."at" <= ${ts(window.asOf)} AND t."at" < ${ts(window.end)} AND NOT t."datesOnly"
                WINDOW w AS (PARTITION BY t."workItemId" ORDER BY t."at", t."id" ROWS UNBOUNDED PRECEDING)
            ), b AS (
                SELECT r."workItemId", r."id", r."at", r."bucket", CASE WHEN r."bucket" = 'OUT' THEN NULL ELSE r."w" END AS "w"
                  FROM r
            ), e AS (
                SELECT b."bucket", b."w",
                       LAG(b."bucket", 1, 'OUT') OVER p AS "prevBucket",
                       LAG(b."w") OVER p AS "prevW",
                       GREATEST(${dayOf(Prisma.sql`b."at"`, window.tz)}, ${window.fromDay - 1}::int) AS "day"
                  FROM b
                WINDOW p AS (PARTITION BY b."workItemId" ORDER BY b."at", b."id")
            ), changed AS (
                SELECT * FROM e WHERE (e."bucket", e."w") IS DISTINCT FROM (e."prevBucket", e."prevW")
            ), signed AS (
                SELECT c."day", c."prevBucket" AS "bucket", -1 AS "sign", c."prevW" AS "w" FROM changed c WHERE c."prevBucket" <> 'OUT'
                UNION ALL
                SELECT c."day", c."bucket", 1 AS "sign", c."w" FROM changed c WHERE c."bucket" <> 'OUT'
            )
            SELECT s."day"::int AS "day", s."bucket",
                   sum(CASE WHEN s."w" IS NULL THEN 0 ELSE s."sign" END)::int AS "count",
                   COALESCE(sum(s."sign" * s."w"), 0)::bigint AS "weight",
                   sum(CASE WHEN s."w" IS NULL THEN s."sign" ELSE 0 END)::int AS "unestimated"
              FROM signed s
             GROUP BY s."day", s."bucket"`);
        return rows.map((r) => ({ day: Number(r.day), bucket: r.bucket, count: Number(r.count), weight: Number(r.weight), unestimated: Number(r.unestimated) }));
    }

    /**
     * Time waiting (A22b; Islestone's decisions 317 and 331), in ONE statement: the items
     * the read follows (every item with a row in scope at or before `asOf`,
     * at most `itemLimit`; the count alone when there are more), and of them
     * the segments `domain/pm/analytics/waiting.ts` needs (`relevantSegments`):
     * each row up to `asOf` whose item is live and in scope, to its next row
     * or to `asOf`, with its position among the item's rows, when it names
     * someone in waiting on, is open (Unstarted or Started, its decision 336)
     * and reaches into the window, or belongs to an item with a review span (`reviewItemIds`, from
     * `ReviewRepository.reviewSpans`). The scope's predicate is COALESCEd (a
     * NULL recorded cycle or milestone against an id filter is out of scope).
     *
     * With them, the key and title of every item that may be waiting at
     * `asOf` (its last row live and in scope, naming someone in waiting on or
     * with a review span still open, `openReviewItemIds`), read from
     * `WorkItem` with its own `deletedAt` and the caller's visibility, so the
     * waiting-now lists need no read of their own. Never a description.
     */
    static async waitSpans(
        db: PrismaTx,
        ctx: Ctx,
        s: RecordScope,
        window: { start: Date; asOf: Date; itemLimit: number; reviewItemIds: readonly string[]; openReviewItemIds: readonly string[] },
    ): Promise<{ items: number; segments: WaitSegment[]; labels: Map<string, { number: number; title: string; keyPrefix: string }> }> {
        const t = ctx.tenantId;
        const all = s.visibility.kind === 'ALL';
        const granted = s.visibility.kind === 'GRANTED' ? [...s.visibility.projectIds] : [];
        const R = ts(window.asOf);
        const start = ts(window.start);
        const rows = await db.$queryRaw<
            Array<{
                kind: 'n' | 's';
                workItemId: string | null;
                teamId: string | null;
                start: Date | null;
                end: Date | null;
                last: boolean | null;
                ord: bigint | number | null;
                open: boolean | null;
                waitsOn: string | null;
                n: number | null;
                number: number | null;
                title: string | null;
                keyPrefix: string | null;
            }>
        >(Prisma.sql`
            WITH items AS (
                SELECT DISTINCT t."workItemId"
                  FROM "pm"."WorkItemTransition" t
                 WHERE t."tenantId" = ${t} AND t."at" <= ${R} AND NOT t."datesOnly"
                   AND ${scopeSql(ctx, 't', s)}
                   ${itemSql('t', s)}
                 LIMIT ${window.itemLimit + 1}
            ), counted AS (
                SELECT count(*)::int AS "n" FROM items
            ), r AS (
                SELECT t."workItemId", t."teamId", t."at", t."stateCategory", COALESCE(t."waitingOnUserId", ${firmKey('')}::text || t."waitingOnFirmId") AS "waitsOn",
                       (NOT t."deleted" AND COALESCE((${scopeSql(ctx, 't', s)}), false)) AS "live",
                       row_number() OVER w AS "ord",
                       LEAD(t."at") OVER w AS "nextAt"
                  FROM "pm"."WorkItemTransition" t
                 WHERE t."tenantId" = ${t} AND t."at" <= ${R} AND NOT t."datesOnly"
                   AND t."workItemId" = ANY(ARRAY(SELECT i."workItemId" FROM items i))
                   AND (SELECT c."n" FROM counted c) <= ${window.itemLimit}
                WINDOW w AS (PARTITION BY t."workItemId" ORDER BY t."at", t."id")
            )
            SELECT 'n' AS "kind", NULL AS "workItemId", NULL AS "teamId", NULL::timestamp AS "start", NULL::timestamp AS "end",
                   NULL::boolean AS "last", NULL::bigint AS "ord", NULL::boolean AS "open", NULL AS "waitsOn", c."n",
                   NULL::int AS "number", NULL AS "title", NULL AS "keyPrefix"
              FROM counted c
            UNION ALL
            SELECT 's', r."workItemId", r."teamId", r."at", COALESCE(r."nextAt", ${R}), r."nextAt" IS NULL, r."ord",
                   r."stateCategory" IN ('UNSTARTED', 'STARTED'), r."waitsOn", NULL,
                   w."number", w."title", p."keyPrefix"
              FROM r
              LEFT JOIN "pm"."WorkItem" w
                     ON r."nextAt" IS NULL
                    AND (r."waitsOn" IS NOT NULL OR r."workItemId" = ANY(${[...window.openReviewItemIds]}::text[]))
                    AND w."tenantId" = ${t} AND w."id" = r."workItemId" AND w."deletedAt" IS NULL
                    AND (${all}::boolean OR w."projectId" = ANY(${granted}::text[]))
              LEFT JOIN "pm"."Project" p ON p."tenantId" = ${t} AND p."id" = w."projectId" AND p."deletedAt" IS NULL
             WHERE r."live"
               AND (r."waitsOn" IS NOT NULL
                    OR (r."stateCategory" IN ('UNSTARTED', 'STARTED') AND COALESCE(r."nextAt", ${R}) > ${start})
                    OR r."workItemId" = ANY(${[...window.reviewItemIds]}::text[]))`);
        let items = 0;
        const segments: WaitSegment[] = [];
        const labels = new Map<string, { number: number; title: string; keyPrefix: string }>();
        for (const row of rows) {
            if (row.kind === 'n') items = Number(row.n);
            else {
                if (row.title !== null && row.keyPrefix !== null) labels.set(row.workItemId!, { number: Number(row.number), title: row.title, keyPrefix: row.keyPrefix });
                segments.push({
                    workItemId: row.workItemId!,
                    ord: Number(row.ord),
                    teamId: row.teamId!,
                    start: row.start!.getTime(),
                    end: row.end!.getTime(),
                    last: row.last === true,
                    open: row.open === true,
                    waitsOn: row.waitsOn,
                });
            }
        }
        return { items, segments, labels };
    }

    /**
     * Age: the live, visible items in a Started state now that the scope's
     * current values select, with their first entry into Started, the oldest
     * first; at most `take`, with the total. Reads `WorkItem` with its own
     * `deletedAt` and visibility (archived projects only with
     * `includeArchived`, as the list).
     */
    static async startedItemsByFirstStart(
        db: PrismaTx,
        ctx: Ctx,
        s: RecordScope & { includeArchived: boolean; initiativeProjectIds: readonly string[] | null },
        take: number,
    ): Promise<AgeRow[]> {
        const t = ctx.tenantId;
        const all = s.visibility.kind === 'ALL';
        const granted = s.visibility.kind === 'GRANTED' ? [...s.visibility.projectIds] : [];
        const parts: Prisma.Sql[] = [];
        if (s.projectIds) parts.push(Prisma.sql`w."projectId" = ANY(${[...s.projectIds]}::text[])`);
        if (s.initiativeProjectIds) parts.push(Prisma.sql`w."projectId" = ANY(${[...s.initiativeProjectIds]}::text[])`);
        if (s.teamIds) parts.push(Prisma.sql`w."teamId" = ANY(${[...s.teamIds]}::text[])`);
        if (s.cycle) parts.push(idFilterSql(Prisma.sql`w."cycleId"`, s.cycle));
        if (s.milestone) parts.push(idFilterSql(Prisma.sql`w."milestoneId"`, s.milestone));
        if (s.itemIds) parts.push(Prisma.sql`w."id" = ANY(${[...s.itemIds]}::text[])`);
        const extra = parts.length > 0 ? Prisma.sql`AND ${Prisma.join(parts, ' AND ')}` : Prisma.empty;
        const rows = await db.$queryRaw<Array<AgeRow & { total: bigint | number }>>(Prisma.sql`
            SELECT x."id", x."teamId", x."number", x."title", x."keyPrefix", x."startedAt", count(*) OVER () AS "total"
              FROM (
                SELECT w."id", w."teamId", w."number", w."title", p."keyPrefix",
                       (SELECT min(st."at") FROM "pm"."WorkItemTransition" st
                         WHERE st."tenantId" = ${t} AND st."workItemId" = w."id" AND st."stateCategory" = 'STARTED' AND st."importId" IS NULL AND NOT st."datesOnly") AS "startedAt"
                  FROM "pm"."WorkItem" w
                  JOIN "pm"."Project" p ON p."id" = w."projectId" AND p."tenantId" = ${t} AND p."deletedAt" IS NULL
                       AND (${s.includeArchived}::boolean OR p."archivedAt" IS NULL)
                 WHERE w."tenantId" = ${t} AND w."deletedAt" IS NULL AND w."stateCategory" = 'STARTED'
                   AND (${all}::boolean OR w."projectId" = ANY(${granted}::text[]))
                   ${extra}
              ) x
             WHERE x."startedAt" IS NOT NULL
             ORDER BY x."startedAt" ASC, x."id" ASC
             LIMIT ${take}`);
        return rows.map((r) => ({ ...r, number: Number(r.number), total: Number(r.total) }));
    }

    // ── Forecasting (A23a) ────────────────────────────────────────────

    /**
     * The first recorded row of a forecast's history: the earliest row of each
     * of its live, visible projects (archived ones included: their history
     * counts), read per project on `WorkItemTransition_tenantId_projectId_at_idx`.
     * A team's history is its CURRENT projects' (a project moved between teams
     * keeps its rows' recorded team, which the completions read judges).
     */
    static async firstRecordedAt(db: PrismaTx, ctx: Ctx, h: HistoryProjects): Promise<Date | null> {
        const t = ctx.tenantId;
        const all = h.visibility.kind === 'ALL';
        const granted = h.visibility.kind === 'GRANTED' ? [...h.visibility.projectIds] : [];
        const projects = h.projectIds ? Prisma.sql`AND p."id" = ANY(${[...h.projectIds]}::text[])` : Prisma.empty;
        const team = h.teamId ? Prisma.sql`AND p."teamId" = ${h.teamId}` : Prisma.empty;
        const [row] = await db.$queryRaw<Array<{ at: Date | null }>>(Prisma.sql`
            SELECT min(m."at") AS "at"
              FROM "pm"."Project" p
              CROSS JOIN LATERAL (
                  SELECT f."at" FROM "pm"."WorkItemTransition" f
                   WHERE f."tenantId" = ${t} AND f."projectId" = p."id" AND NOT f."datesOnly"
                   ORDER BY f."at" LIMIT 1) m
             WHERE p."tenantId" = ${t} AND p."deletedAt" IS NULL
               AND (${all}::boolean OR p."id" = ANY(${granted}::text[]))
               ${projects}
               ${team}`);
        return row?.at ?? null;
    }

    /**
     * The forecast's record read (Islestone's decision 325, "the scope's own
     * record"): every item with a completion in scope from `from` to `asOf`,
     * at most `take` items (the caller reads one past its bound), and each such
     * item's rows from its first such completion to `asOf`, in the record's
     * order. `completionSpans` turns them into when each completion counted.
     * `OFFSET 0` keeps each item's rows read by its index, the plan Islestone's
     * volumes choose: over the module's 10k seed the planner read the whole
     * record instead, in 24 ms against 6 for a project of 1,250 items.
     */
    static async completionSpanRows(db: PrismaTx, ctx: Ctx, s: RecordScope, window: { from: Date; asOf: Date }, take: number): Promise<CompletionSpanDbRow[]> {
        const t = ctx.tenantId;
        const rows = await db.$queryRaw<Array<CompletionSpanDbRow & { seq: bigint | number }>>(Prisma.sql`
            WITH c AS (
                SELECT c."workItemId", min(c."at") AS "firstAt"
                  FROM "pm"."WorkItemTransition" c
                 WHERE c."tenantId" = ${t}
                   AND c."stateCategory" = 'DONE' AND c."fromStateCategory" IS DISTINCT FROM 'DONE' AND c."importId" IS NULL
                   AND c."at" >= ${ts(window.from)} AND c."at" <= ${ts(window.asOf)}
                   AND ${scopeSql(ctx, 'c', s)}
                   ${itemSql('c', s)}
                 GROUP BY c."workItemId"
                 LIMIT ${take}
            )
            SELECT r."workItemId", r."id" AS "seq", r."at", r."stateCategory", r."fromStateCategory", r."deleted",
                   (r."importId" IS NOT NULL) AS "arrival",
                   (r."stateCategory" = 'DONE' AND r."fromStateCategory" IS DISTINCT FROM 'DONE' AND r."importId" IS NULL AND COALESCE((${scopeSql(ctx, 'r', s)}), false)) AS "inScope"
              FROM c
              CROSS JOIN LATERAL (
                    SELECT x.*
                      FROM "pm"."WorkItemTransition" x
                     WHERE x."tenantId" = ${t} AND x."workItemId" = c."workItemId" AND x."at" >= c."firstAt" AND x."at" <= ${ts(window.asOf)} AND NOT x."datesOnly"
                    OFFSET 0) r
             ORDER BY r."workItemId", r."at", r."id"`);
        return rows.map((r) => ({ ...r, seq: Number(r.seq) }));
    }

    // ── A project's status (7.4a) ─────────────────────────────────────

    /**
     * Each step in the window by which an item came into the project's work or
     * left it, or was made there, in the record's order: `scopeChangesOf`
     * (`domain/pm/status/changes.ts`) judges them. The items are those ever
     * recorded in the project; one with no row in the window is not read
     * further. At most `take`.
     *
     * An item's first row says that it is its first, unless the item is older
     * than the record: then it was where that row finds it, and cancelled when
     * its state before was.
     */
    static async projectPlaceChanges(db: PrismaTx, ctx: Ctx, projectId: string, window: { from: Date; to: Date; asOf: Date }, take: number): Promise<PlaceChange[]> {
        const t = ctx.tenantId;
        const from = ts(window.from);
        const upTo = (a: string) => Prisma.sql`${Prisma.raw(`${a}."at"`)} < ${ts(window.to)} AND ${Prisma.raw(`${a}."at"`)} <= ${ts(window.asOf)}`;
        const picture = (a: string) => {
            const col = (name: string) => Prisma.raw(`${a}."${name}"`);
            return Prisma.sql`${col('id')}, ${col('at')},
                       CASE WHEN ${col('deleted')} THEN 'DELETED' WHEN ${col('projectId')} <> ${projectId} THEN 'ELSEWHERE'
                            WHEN ${col('stateCategory')} = 'CANCELLED' THEN 'CANCELLED' ELSE 'IN' END AS "place",
                       CASE WHEN ${col('fromStateCategory')} IS NOT NULL THEN NULL WHEN ${col('importId')} IS NULL THEN 'CREATED' ELSE 'IMPORTED' END AS "first",
                       CASE WHEN ${col('projectId')} <> ${projectId} THEN 'ELSEWHERE' WHEN ${col('fromStateCategory')} = 'CANCELLED' THEN 'CANCELLED' ELSE 'IN' END AS "older"`;
        };
        return db.$queryRaw<Array<{ workItemId: string; at: Date; from: Place | null; to: Place; first: 'CREATED' | 'IMPORTED' | null }>>(Prisma.sql`
            WITH ever AS (
                SELECT DISTINCT e."workItemId"
                  FROM "pm"."WorkItemTransition" e
                 WHERE e."tenantId" = ${t} AND e."projectId" = ${projectId} AND ${upTo('e')} AND NOT e."datesOnly"
            ), active AS (
                SELECT ever."workItemId" FROM ever
                 WHERE (SELECT 1 FROM "pm"."WorkItemTransition" m
                         WHERE m."tenantId" = ${t} AND m."workItemId" = ever."workItemId" AND m."at" >= ${from} AND ${upTo('m')} AND NOT m."datesOnly"
                         LIMIT 1) IS NOT NULL
            ), r AS (
                SELECT a."workItemId", x.*
                  FROM active a
                  CROSS JOIN LATERAL (
                       (SELECT ${picture('b')} FROM "pm"."WorkItemTransition" b
                         WHERE b."tenantId" = ${t} AND b."workItemId" = a."workItemId" AND b."at" < ${from} AND NOT b."datesOnly"
                         ORDER BY b."at" DESC, b."id" DESC LIMIT 1)
                       UNION ALL
                       (SELECT ${picture('d')} FROM "pm"."WorkItemTransition" d
                         WHERE d."tenantId" = ${t} AND d."workItemId" = a."workItemId" AND d."at" >= ${from} AND ${upTo('d')} AND NOT d."datesOnly")) x
            ), steps AS (
                SELECT r."workItemId", r."id", r."at", r."place", r."first",
                       COALESCE(LAG(r."place") OVER w, CASE WHEN r."first" IS NULL THEN r."older" END) AS "was"
                  FROM r
                WINDOW w AS (PARTITION BY r."workItemId" ORDER BY r."at", r."id")
            )
            SELECT s."workItemId", s."at", s."was" AS "from", s."place" AS "to", s."first"
              FROM steps s
             WHERE s."at" >= ${from} AND s."place" IS DISTINCT FROM s."was"
             ORDER BY s."at", s."id"
             LIMIT ${take}`);
    }

    /**
     * THE read of the rows a change of dates alone wrote (`datesOnly`, 7.0),
     * beside those where a date moved with something else: each change of a due
     * date in the window, recorded in the project, of an item in the project's
     * work at the window's end, in the record's order, at most `take`.
     * `dueDateOutcome` (`domain/pm/status/slips.ts`) counts each item once. The
     * date an item came with is not a change of it, and a row from before the
     * dates were kept shows none (both sides are NULL). The line that says so is
     * the partial index `WorkItemTransition_due_date_moves`'s own, word for word:
     * written another way, Postgres reads every row of the period instead (f6).
     */
    static async dueDateMoves(db: PrismaTx, ctx: Ctx, projectId: string, window: { from: Date; to: Date; asOf: Date }, take: number): Promise<DueDateMoveRow[]> {
        const t = ctx.tenantId;
        return db.$queryRaw<DueDateMoveRow[]>(Prisma.sql`
            SELECT m."workItemId", m."at", m."fromDueDate" AS "from", z."dueDate" AS "after"
              FROM "pm"."WorkItemTransition" m
              CROSS JOIN LATERAL (
                   SELECT l."dueDate", l."deleted", l."projectId", l."stateCategory" FROM "pm"."WorkItemTransition" l
                    WHERE l."tenantId" = ${t} AND l."workItemId" = m."workItemId" AND l."at" < ${ts(window.to)} AND l."at" <= ${ts(window.asOf)}
                    ORDER BY l."at" DESC, l."id" DESC LIMIT 1) z
             WHERE m."tenantId" = ${t} AND m."projectId" = ${projectId}
               AND m."at" >= ${ts(window.from)} AND m."at" < ${ts(window.to)} AND m."at" <= ${ts(window.asOf)}
               AND m."fromStateCategory" IS NOT NULL AND m."dueDate" IS DISTINCT FROM m."fromDueDate"
               AND NOT z."deleted" AND z."projectId" = ${projectId} AND z."stateCategory" <> 'CANCELLED'
             ORDER BY m."at", m."id"
             LIMIT ${take}`);
    }

    /**
     * Since when due dates are recorded, as the rows themselves show it (7.0:
     * every row says whether its dates were written down, and once one was, all
     * later ones are). `always`: the project's first row is the making of an
     * item with its dates written down, so nothing of it is missing. Else
     * `before`: some row of a project the reader sees was already before the
     * window; `since`: the first such row in the window. One or two index probes
     * a project. The rows of dates alone are left to `dueDateMoves`: what it
     * finds before `since` moves that day back.
     */
    static async dueDatesRecorded(db: PrismaTx, ctx: Ctx, v: ProjectVisibility, projectId: string, window: { from: Date; asOf: Date }): Promise<{ always: boolean; before: boolean; since: Date | null }> {
        const t = ctx.tenantId;
        const all = v.kind === 'ALL';
        const granted = v.kind === 'GRANTED' ? [...v.projectIds] : [];
        const [row] = await db.$queryRaw<Array<{ always: boolean | null; before: boolean | null; since: Date | null }>>(Prisma.sql`
            SELECT (SELECT o."datesRecorded" AND o."fromStateCategory" IS NULL FROM "pm"."WorkItemTransition" o
                     WHERE o."tenantId" = ${t} AND o."projectId" = ${projectId} AND NOT o."datesOnly"
                     ORDER BY o."at" LIMIT 1) AS "always",
                   bool_or(b."datesRecorded") AS "before", min(k."at") AS "since"
              FROM "pm"."Project" p
              LEFT JOIN LATERAL (
                   SELECT q."datesRecorded" FROM "pm"."WorkItemTransition" q
                    WHERE q."tenantId" = ${t} AND q."projectId" = p."id" AND q."at" < ${ts(window.from)} AND NOT q."datesOnly"
                    ORDER BY q."at" DESC LIMIT 1) b ON true
              LEFT JOIN LATERAL (
                   SELECT f."at" FROM "pm"."WorkItemTransition" f
                    WHERE f."tenantId" = ${t} AND f."projectId" = p."id" AND f."at" >= ${ts(window.from)} AND f."at" <= ${ts(window.asOf)} AND f."datesRecorded" AND NOT f."datesOnly"
                    ORDER BY f."at" LIMIT 1) k ON true
             WHERE p."tenantId" = ${t} AND p."deletedAt" IS NULL AND (${all}::boolean OR p."id" = ANY(${granted}::text[]))`);
        // A project with no row at all has nothing that could be missing.
        return { always: row?.always ?? true, before: row?.before === true, since: row?.since ?? null };
    }
}
