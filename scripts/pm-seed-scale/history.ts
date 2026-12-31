/**
 * The PM scale seed's back-dated record (Islestone module A6b). The bulk
 * writer's items each carry one transition, written by the trigger at seed
 * time, which gives the burn-up's reads (and, later, the module's analytics)
 * nothing realistic to measure: a record that small is read faster by a
 * sequential scan than by its indexes. This step replaces a workspace's
 * record with a plausible one over the 52 weeks before the seed ran, written
 * by the seeding superuser directly (the trigger stays the only writer in the
 * product; `app_user` holds SELECT alone), with explicit `at` and
 * `fromStateCategory`:
 *
 *   - every item is created, leaves the backlog, is estimated after creation
 *     (most estimated items; A21b), joins its cycle, waits on somebody for a spell (about 30 %, a quarter of those twice; A10a), is
 *     started, goes to review (about 60 % of done items, a quarter of those
 *     sent back once), is reopened once (about 8 % of done items), moves from
 *     another project (about 3 %), and ends on its CURRENT picture: its
 *     project, team, state, cycle, milestone, waiting on, estimate and deletion exactly
 *     as the item row holds them (`verifyHistory` checks every item's last
 *     row against its row);
 *   - closings follow a non-stationary year: growth across the year, a slow
 *     quarter, and a holiday dip in late December; open items were created
 *     in the last half year;
 *   - an item with a due date had it moved up to three times, mostly later,
 *     each a row of its own between two others (7.0, `datesOnly`);
 *   - each item's rows are strictly increasing in time and end before the
 *     seed ran; about five rows per item.
 *
 * Deterministic for a given run: one stream per item, named by its key.
 * Islestone's `scripts/seed-scale/history.ts` (same licensor), cut to the
 * columns the module's plans read today.
 */
import type { WorkflowStateCategory } from '@prisma/client';

import { prisma } from '@/lib/prisma';

import { stream, type Rng } from './random';

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const INSERT_CHUNK = 10_000;

interface ItemRow {
    id: string;
    number: number;
    keyPrefix: string;
    projectId: string;
    teamId: string;
    stateId: string;
    stateCategory: WorkflowStateCategory;
    cycleId: string | null;
    milestoneId: string | null;
    waitingOnUserId: string | null;
    waitingOnFirmId: string | null;
    estimatePoints: number | null;
    estimateMinutes: number | null;
    dueDate: Date | null;
    deletedAt: Date | null;
}

interface Picture {
    projectId: string;
    teamId: string;
    stateId: string;
    stateCategory: WorkflowStateCategory;
    cycleId: string | null;
    milestoneId: string | null;
    waitingOnUserId: string | null;
    waitingOnFirmId: string | null;
    estimatePoints: number | null;
    estimateMinutes: number | null;
    deleted: boolean;
}

export interface HistoryRow extends Picture {
    tenantId: string;
    workItemId: string;
    fromStateCategory: WorkflowStateCategory | null;
    at: Date;
    dueDate: Date | null;
    fromDueDate: Date | null;
    datesRecorded: true;
    datesOnly: boolean;
}

type OpenCategory = 'BACKLOG' | 'UNSTARTED' | 'STARTED' | 'REVIEW' | 'DONE';

/** The weight of week `w` (0 the oldest of 52) whose Monday is `monday`: growth, a slow quarter, a holiday dip. */
export function weekWeight(w: number, monday: Date): number {
    const growth = 0.6 + (0.8 * w) / 51;
    const slow = w >= 26 && w <= 38 ? 0.55 : 1;
    const end = new Date(monday.getTime() + 6 * DAY_MS);
    const holiday = [monday, end].some((d) => (d.getUTCMonth() === 11 && d.getUTCDate() >= 22) || (d.getUTCMonth() === 0 && d.getUTCDate() <= 2)) ? 0.25 : 1;
    return growth * slow * holiday;
}

/**
 * Where the record's 52 weeks begin: the Monday 52 weeks before the week the
 * seed runs in, so a seeded week is a calendar week and its quiet days are
 * Saturday and Sunday whatever day the seed runs on. Counted from the anchor
 * itself, a seed run on a Tuesday was quiet on Sundays and Mondays and busy on
 * Saturdays, and the forecast's calibration (A23a) moved between 79 and 91 %
 * with the weekday; on whole weeks it holds at 86 to 87 % on each of them.
 */
function yearStartOf(anchor: Date): number {
    const day = Math.floor(anchor.getTime() / DAY_MS);
    const monday = day - ((day + 3) % 7); // 1 January 1970 was a Thursday
    return (monday - 52 * 7) * DAY_MS;
}

/** An instant in the 52 weeks before `anchor`'s, by the weekly weights (weekdays mostly, office hours). */
function closingInstant(rng: Rng, anchor: Date, weeks: ReadonlyArray<readonly [number, number]>): number {
    const w = rng.weighted(weeks);
    const yearStart = yearStartOf(anchor);
    const weekday = rng.weighted([[0, 1], [1, 1], [2, 1], [3, 1], [4, 1], [5, 0.12], [6, 0.08]] as const);
    return yearStart + (w * 7 + weekday) * DAY_MS + rng.int(8 * HOUR_MS, 18 * HOUR_MS) + rng.int(0, 999);
}

/**
 * The rows with the due date in each and a row for each time it moved (7.0):
 * the item's last row keeps its place and holds the date the item has now.
 */
function withDueDates(rng: Rng, rows: ReadonlyArray<Omit<HistoryRow, 'dueDate' | 'fromDueDate' | 'datesRecorded' | 'datesOnly'>>, due: Date | null): HistoryRow[] {
    const moves = due === null ? 0 : rng.weighted([[0, 4], [1, 3], [2, 2], [3, 1]] as const);
    // Which row each move follows, and at what moment before the next one.
    const after = Array.from({ length: moves }, () => rng.int(0, rows.length - 2))
        .map((i) => ({ i, at: rng.int(rows[i]!.at.getTime() + 1, rows[i + 1]!.at.getTime() - 1) }))
        .filter((m) => m.at > rows[m.i]!.at.getTime() && m.at < rows[m.i + 1]!.at.getTime())
        .sort((a, b) => a.at - b.at)
        .filter((m, k, all) => k === 0 || m.at > all[k - 1]!.at);
    // The dates it had, read back from the one it has: four moves in five were to a later day.
    const dates = [due];
    for (const _ of after) dates.unshift(new Date(dates[0]!.getTime() + (rng.chance(0.8) ? -1 : 1) * rng.int(1, 14) * DAY_MS));
    const out: HistoryRow[] = [];
    let k = 0;
    rows.forEach((row, i) => {
        const before = out.at(-1)?.dueDate ?? null;
        out.push({ ...row, dueDate: dates[k]!, fromDueDate: before, datesRecorded: true, datesOnly: false });
        for (; after[k]?.i === i; k += 1) {
            out.push({ ...row, fromStateCategory: row.stateCategory, at: new Date(after[k]!.at), dueDate: dates[k + 1]!, fromDueDate: dates[k]!, datesRecorded: true, datesOnly: true });
        }
    });
    return out;
}

/** One item's rows, ending on its current picture. */
export function itemHistory(
    rng: Rng,
    item: ItemRow,
    ctx: {
        tenantId: string;
        anchor: Date;
        weeks: ReadonlyArray<readonly [number, number]>;
        statesOf: (teamId: string) => Partial<Record<OpenCategory, string>>;
        otherProject: (projectId: string) => { projectId: string; teamId: string } | null;
        /** The people an item may wait on. */
        members: readonly string[];
    },
): HistoryRow[] {
    const anchor = ctx.anchor.getTime();
    const final: Picture = {
        projectId: item.projectId,
        teamId: item.teamId,
        stateId: item.stateId,
        stateCategory: item.stateCategory,
        cycleId: item.cycleId,
        milestoneId: item.milestoneId,
        waitingOnUserId: item.waitingOnUserId,
        waitingOnFirmId: item.waitingOnFirmId,
        estimatePoints: item.estimatePoints,
        estimateMinutes: item.estimateMinutes,
        deleted: item.deletedAt !== null,
    };
    const closed = item.stateCategory === 'DONE' || item.stateCategory === 'CANCELLED';
    // When the item reached its current state, and when it was created.
    let endAt: number;
    let createdAt: number;
    if (closed) {
        endAt = closingInstant(rng, ctx.anchor, ctx.weeks);
        const leadDays = Math.min(60, Math.floor(Math.exp(rng.next() * 3.6)));
        createdAt = endAt - leadDays * DAY_MS - rng.int(HOUR_MS, 20 * HOUR_MS);
    } else {
        createdAt = anchor - rng.int(2 * DAY_MS, 26 * 7 * DAY_MS);
        endAt = createdAt + Math.floor((anchor - HOUR_MS - createdAt) * (0.2 + 0.8 * rng.next()));
    }
    const span = Math.max(endAt - createdAt, HOUR_MS);
    const at = (fraction: number) => createdAt + Math.floor(span * fraction);
    const states = ctx.statesOf(item.teamId);
    const moved = rng.chance(0.03) ? ctx.otherProject(item.projectId) : null;

    // The picture at creation.
    const start: Picture = {
        ...final,
        projectId: moved?.projectId ?? final.projectId,
        teamId: moved?.teamId ?? final.teamId,
        stateCategory: item.stateCategory === 'BACKLOG' || rng.chance(0.3) ? 'BACKLOG' : 'UNSTARTED',
        stateId: '',
        cycleId: null,
        // A milestone is its project's: an item moved in joins it on the move.
        milestoneId: moved ? null : final.milestoneId,
        waitingOnUserId: null,
        waitingOnFirmId: null,
        deleted: false,
    };
    start.stateId = (moved ? ctx.statesOf(moved.teamId) : states)[start.stateCategory as 'BACKLOG' | 'UNSTARTED'] ?? final.stateId;

    const events: Array<{ at: number; patch: Partial<Picture> }> = [];
    if (moved) events.push({ at: at(0.03 + 0.03 * rng.next()), patch: { projectId: final.projectId, teamId: final.teamId, milestoneId: final.milestoneId, stateId: states[start.stateCategory as 'BACKLOG' | 'UNSTARTED'] ?? final.stateId } });
    // Triage: out of the backlog before any work.
    if (start.stateCategory === 'BACKLOG' && item.stateCategory !== 'BACKLOG' && states.UNSTARTED) events.push({ at: at(0.1 + 0.05 * rng.next()), patch: { stateCategory: 'UNSTARTED', stateId: states.UNSTARTED } });
    if (final.cycleId) events.push({ at: at(0.2 + 0.1 * rng.next()), patch: { cycleId: final.cycleId } });
    // An estimate given after creation (A21b).
    if ((final.estimatePoints !== null || final.estimateMinutes !== null) && rng.chance(0.6)) {
        start.estimatePoints = null;
        start.estimateMinutes = null;
        events.push({ at: at(0.17), patch: { estimatePoints: final.estimatePoints, estimateMinutes: final.estimateMinutes } });
    }
    // Waiting on (Islestone's decision 107): one spell on about 30 %, a second on a quarter of those.
    if (rng.chance(0.3) && ctx.members.length > 0) {
        events.push({ at: at(0.3 + 0.1 * rng.next()), patch: { waitingOnUserId: rng.pick(ctx.members) } });
        events.push({ at: at(0.45 + 0.05 * rng.next()), patch: { waitingOnUserId: null } });
        if (rng.chance(0.25)) {
            events.push({ at: at(0.6 + 0.06 * rng.next()), patch: { waitingOnUserId: rng.pick(ctx.members) } });
            events.push({ at: at(0.68), patch: { waitingOnUserId: null } });
        }
    }
    const startedFinal = item.stateCategory === 'STARTED';
    const goesThroughStarted = startedFinal || (item.stateCategory === 'DONE' && rng.chance(0.85)) || (item.stateCategory === 'CANCELLED' && rng.chance(0.3));
    if (goesThroughStarted && states.STARTED) {
        events.push({ at: at(0.55 + 0.1 * rng.next()), patch: { stateCategory: 'STARTED', stateId: states.STARTED } });
        if (item.stateCategory === 'DONE' && states.REVIEW && rng.chance(0.6)) {
            events.push({ at: at(0.72), patch: { stateCategory: 'STARTED', stateId: states.REVIEW } });
            if (rng.chance(0.25)) {
                events.push({ at: at(0.76), patch: { stateCategory: 'STARTED', stateId: states.STARTED } });
                events.push({ at: at(0.79), patch: { stateCategory: 'STARTED', stateId: states.REVIEW } });
            }
        }
    }
    if (item.stateCategory === 'DONE' && states.DONE && states.STARTED && rng.chance(0.08)) {
        events.push({ at: at(0.82), patch: { stateCategory: 'DONE', stateId: states.DONE } });
        events.push({ at: at(0.9), patch: { stateCategory: 'STARTED', stateId: states.STARTED } });
    }
    // The current picture, then its deletion when it is deleted.
    events.push({ at: endAt, patch: { ...final, deleted: false } });
    if (final.deleted) events.push({ at: Math.min(endAt + rng.int(HOUR_MS, 10 * DAY_MS), anchor - 1000), patch: { deleted: true } });
    events.sort((a, b) => a.at - b.at);

    const rows: Array<Omit<HistoryRow, 'dueDate' | 'fromDueDate' | 'datesRecorded' | 'datesOnly'>> = [];
    let picture: Picture = { ...start };
    let previous: WorkflowStateCategory | null = null;
    let last = -Infinity;
    const push = (t: number) => {
        const when = Math.min(Math.max(t, last + 1), anchor - 1);
        last = when;
        rows.push({ tenantId: ctx.tenantId, workItemId: item.id, ...picture, fromStateCategory: previous, at: new Date(when) });
        previous = picture.stateCategory;
    };
    push(createdAt);
    for (const e of events) {
        picture = { ...picture, ...e.patch };
        push(e.at);
    }
    // The last row is the item's row, whatever the clamping did.
    const tail = rows[rows.length - 1]!;
    Object.assign(tail, final);
    // Drawn last, so the rest of the item's history is the one it had before.
    return withDueDates(rng, rows, item.dueDate);
}

/** Replace a workspace's record with its back-dated history, ending at `anchor`; returns the rows written. */
export async function seedHistory(tenantId: string, slug: string, anchor: Date): Promise<number> {
    const items = await prisma.$queryRaw<ItemRow[]>`
        SELECT w."id", w."number", p."keyPrefix", w."projectId", w."teamId", w."stateId", w."stateCategory", w."cycleId", w."milestoneId", w."waitingOnUserId", w."waitingOnFirmId", w."estimatePoints", w."estimateMinutes", w."dueDate", w."deletedAt"
          FROM "pm"."WorkItem" w JOIN "pm"."Project" p ON p."id" = w."projectId"
         WHERE w."tenantId" = ${tenantId}
         ORDER BY p."keyPrefix", w."number"`;
    const stateRows = await prisma.$queryRaw<Array<{ id: string; teamId: string; category: WorkflowStateCategory }>>`
        SELECT "id", "teamId", "category" FROM "pm"."WorkflowState" WHERE "tenantId" = ${tenantId} AND "archivedAt" IS NULL ORDER BY "teamId", "sortKey"`;
    const projects = await prisma.$queryRaw<Array<{ id: string; teamId: string }>>`
        SELECT "id", "teamId" FROM "pm"."Project" WHERE "tenantId" = ${tenantId} AND "deletedAt" IS NULL ORDER BY "id"`;
    const members = await prisma.$queryRaw<Array<{ userId: string }>>`
        SELECT "userId" FROM "TenantMembership" WHERE "tenantId" = ${tenantId} AND "status" = 'ACTIVE' ORDER BY "userId"`;

    const states = new Map<string, Partial<Record<OpenCategory, string>>>();
    for (const s of stateRows) {
        const own = states.get(s.teamId) ?? {};
        if (s.category === 'STARTED' && own.STARTED) own.REVIEW ??= s.id;
        else if (s.category !== 'CANCELLED') own[s.category as Exclude<OpenCategory, 'REVIEW'>] ??= s.id;
        states.set(s.teamId, own);
    }
    const yearStart = yearStartOf(anchor);
    const weeks = Array.from({ length: 52 }, (_, w) => [w, weekWeight(w, new Date(yearStart + w * 7 * DAY_MS))] as const);
    const ctx = {
        tenantId,
        anchor,
        weeks,
        statesOf: (teamId: string) => states.get(teamId) ?? {},
        otherProject: (projectId: string) => {
            const others = projects.filter((p) => p.id !== projectId);
            return others.length ? { projectId: others[0]!.id, teamId: others[0]!.teamId } : null;
        },
        members: members.map((m) => m.userId),
    };

    const rows: HistoryRow[] = [];
    for (const item of items) rows.push(...itemHistory(stream(slug, `history:${item.keyPrefix}-${item.number}`), item, ctx));
    await prisma.$executeRaw`DELETE FROM "pm"."WorkItemTransition" WHERE "tenantId" = ${tenantId}`;
    for (let i = 0; i < rows.length; i += INSERT_CHUNK) {
        // guardrail-allow: n+1 — a bulk insert in chunks, once.
        await prisma.workItemTransition.createMany({ data: rows.slice(i, i + INSERT_CHUNK) });
    }
    return rows.length;
}

/** The back-dated record holds: every item's last row is its picture, each row chains on its item's previous one (the state and the due date). */
export async function verifyHistory(tenantId: string, slug: string, count: number): Promise<string[]> {
    const problems: string[] = [];
    const n = async (sql: TemplateStringsArray, ...values: unknown[]) => Number((await prisma.$queryRaw<Array<{ n: bigint }>>(sql, ...values))[0]?.n ?? 0);
    const rows = await n`SELECT count(*) AS n FROM "pm"."WorkItemTransition" WHERE "tenantId" = ${tenantId}`;
    if (rows < count * 3) problems.push(`${slug} has ${rows} transition rows, fewer than three an item`);
    const lastRowMismatches = await n`
        SELECT count(*) AS n
          FROM "pm"."WorkItem" w
          LEFT JOIN LATERAL (
              SELECT t.* FROM "pm"."WorkItemTransition" t
               WHERE t."tenantId" = w."tenantId" AND t."workItemId" = w."id"
               ORDER BY t."at" DESC, t."id" DESC LIMIT 1) l ON true
         WHERE w."tenantId" = ${tenantId}
           AND (l."id" IS NULL OR l."projectId" <> w."projectId" OR l."teamId" <> w."teamId" OR l."stateId" <> w."stateId"
                OR l."stateCategory" <> w."stateCategory" OR l."cycleId" IS DISTINCT FROM w."cycleId"
                OR l."milestoneId" IS DISTINCT FROM w."milestoneId" OR l."waitingOnUserId" IS DISTINCT FROM w."waitingOnUserId"
                OR l."waitingOnFirmId" IS DISTINCT FROM w."waitingOnFirmId"
                OR l."estimatePoints" IS DISTINCT FROM w."estimatePoints" OR l."estimateMinutes" IS DISTINCT FROM w."estimateMinutes"
                OR l."dueDate" IS DISTINCT FROM w."dueDate" OR l."deleted" <> (w."deletedAt" IS NOT NULL))`;
    if (lastRowMismatches > 0) problems.push(`${slug} has ${lastRowMismatches} items whose last transition is not their picture`);
    const chainMismatches = await n`
        SELECT count(*) AS n FROM (
            SELECT "fromStateCategory", LAG("stateCategory") OVER w AS "previous", "fromDueDate", LAG("dueDate") OVER w AS "previousDue",
                   "datesOnly", "dueDate"
              FROM "pm"."WorkItemTransition" WHERE "tenantId" = ${tenantId}
            WINDOW w AS (PARTITION BY "workItemId" ORDER BY "at", "id")) x
         WHERE x."fromStateCategory" IS DISTINCT FROM x."previous" OR x."fromDueDate" IS DISTINCT FROM x."previousDue"
            OR (x."datesOnly" AND x."dueDate" IS NOT DISTINCT FROM x."fromDueDate")`;
    if (chainMismatches > 0) problems.push(`${slug} has ${chainMismatches} transition rows whose category or due date before is not their item's previous row`);
    return problems;
}
