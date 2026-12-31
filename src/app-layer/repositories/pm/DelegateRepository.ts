/**
 * Agent sessions on PM work items and their entries (Islestone module 6.3a;
 * Islestone's ADR 0003, sections 5 to 7). Every query names the workspace on
 * top of row-level security, and every write records the item's `delegate`
 * part notice, so an open page hears an agent as it works.
 *
 * A session is claimed, never read and then written: each move names the live
 * statuses in its `where`, so of two that race one changes a row and the other
 * is told that it changed none. The database holds the rest (one live session
 * per item, an ended one frozen, entries written once).
 *
 * A session whose agent runs here (6.3c) waits on one run at a time, by the id
 * the module gave its request (`runRequestId`). Every move about a run names
 * that id in its `where` too, so a start, a refusal or a result that comes late
 * or twice changes nothing.
 *
 * Lock order: the item's row first, then its session, because the item's
 * trigger ends the session in that order. Nothing here takes the item's row
 * while it holds a session's. PostgreSQL would: a second change of a session in
 * one transaction has its foreign key checked again, which waits for whoever holds
 * the item for a write and may wait for the session. So a transaction that changes
 * a session more than once holds the item's key first (`holdItem`).
 */
import type { DelegateEntryKind, DelegateInvocation, DelegateSessionStatus, Prisma } from '@prisma/client';

import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import type { ModuleRunRefusal } from '@/lib/modules/agent-run-types';
import { DELEGATE_LIMITS, LIVE_DELEGATE_STATUSES, type DelegateEndReason, type LiveDelegateStatus } from '@/lib/pm/delegate/types';
import { recordNotice } from '@/lib/pm/live/collector';

import { itemPartNotices } from './work-item-notices';

const sessionSelect = {
    id: true,
    workItemId: true,
    agentId: true,
    status: true,
    invocation: true,
    startedByUserId: true,
    startedByRuleId: true,
    createdAt: true,
    pickedUpAt: true,
    lastSignAt: true,
    lastSeq: true,
    endedAt: true,
    endReason: true,
    endedByUserId: true,
    runsHere: true,
    runRequestId: true,
    runGivenSeq: true,
    startRefusal: true,
} satisfies Prisma.DelegateSessionSelect;

export type DelegateSessionRow = Prisma.DelegateSessionGetPayload<{ select: typeof sessionSelect }>;

const entrySelect = { id: true, sessionId: true, seq: true, kind: true, authorUserId: true, entryText: true, proposalId: true, commentId: true, createdAt: true } satisfies Prisma.DelegateEntrySelect;

export type DelegateEntryRow = Prisma.DelegateEntryGetPayload<{ select: typeof entrySelect }>;

/** Live, for a write that claims a session. A read of many says `endedAt: null`, which is the same and which the partial index `DelegateSession_live_agent` serves. */
const LIVE = { in: [...LIVE_DELEGATE_STATUSES] as DelegateSessionStatus[] };

/** At most this many of one person's live sessions a removal reads. */
const STARTED_BY_TAKE = 2_000;

/** How a session ends. */
export interface DelegateEnding {
    status: 'COMPLETE' | 'ERROR' | 'STALE';
    endReason: DelegateEndReason;
    /** The person, for `ENDED_BY_PERSON` alone. */
    endedByUserId?: string;
    /** Why its run did not start, for `NOT_STARTED` alone (6.3c). The session waits on no run then. */
    startRefusal?: Exclude<ModuleRunRefusal, 'BUSY'>;
}

/** What names one session's row and the item whose page hears of it. */
type SessionRef = Pick<DelegateSessionRow, 'id' | 'workItemId'>;

export class DelegateRepository {
    /** Hold the key of a session's item, before the session is changed more than once in this transaction (the lock order above). */
    static async holdItem(db: PrismaTx, ctx: RequestContext, sessionId: string): Promise<void> {
        await db.$queryRaw`
            SELECT w."id" FROM "pm"."WorkItem" w
              JOIN "pm"."DelegateSession" s ON s."workItemId" = w."id" AND s."tenantId" = w."tenantId"
             WHERE s."id" = ${sessionId} AND s."tenantId" = ${ctx.tenantId}
               FOR KEY SHARE OF w`;
    }

    /** The item's live session, or null. */
    static async liveOfItem(db: PrismaTx, ctx: RequestContext, workItemId: string): Promise<DelegateSessionRow | null> {
        return db.delegateSession.findFirst({ where: { tenantId: ctx.tenantId, workItemId, status: LIVE }, select: sessionSelect });
    }

    /** Whether anybody but this person has written to the agent in the session (6.3e2). */
    static async othersWrote(db: PrismaTx, ctx: RequestContext, sessionId: string, userId: string): Promise<boolean> {
        const others = [{ authorUserId: null }, { authorUserId: { not: userId } }];
        return (await db.delegateEntry.findFirst({ where: { tenantId: ctx.tenantId, sessionId, kind: 'PROMPT', OR: others }, select: { id: true } })) !== null;
    }

    /** Where the live session of each of these items stands (a page of a list, 6.3b); an item without one is absent. */
    static async liveStatusOfItems(db: PrismaTx, ctx: RequestContext, workItemIds: readonly string[]): Promise<Map<string, LiveDelegateStatus>> {
        const rows = await db.delegateSession.findMany({
            where: { tenantId: ctx.tenantId, workItemId: { in: [...workItemIds] }, status: LIVE },
            // One live session per item, by the partial unique index.
            take: workItemIds.length,
            select: { workItemId: true, status: true },
        });
        return new Map(rows.map((r) => [r.workItemId, r.status as LiveDelegateStatus]));
    }

    /** One session, live or ended. */
    static async byId(db: PrismaTx, ctx: RequestContext, id: string): Promise<DelegateSessionRow | null> {
        return db.delegateSession.findFirst({ where: { id, tenantId: ctx.tenantId }, select: sessionSelect });
    }

    /** The item's sessions, newest first. */
    static async listOfItem(db: PrismaTx, ctx: RequestContext, workItemId: string, take: number): Promise<DelegateSessionRow[]> {
        return db.delegateSession.findMany({
            where: { tenantId: ctx.tenantId, workItemId },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            take,
            select: sessionSelect,
        });
    }

    /** One of the sessions the agent works from elsewhere, live or ended. One that runs here is no key's to read or write (6.3c). */
    static async ofAgent(db: PrismaTx, ctx: RequestContext, agentId: string, id: string): Promise<DelegateSessionRow | null> {
        return db.delegateSession.findFirst({ where: { id, tenantId: ctx.tenantId, agentId, runsHere: false }, select: sessionSelect });
    }

    /** What the agent holds now to work on from elsewhere, the longest held first. */
    static async liveOfAgent(db: PrismaTx, ctx: RequestContext, agentId: string, take: number): Promise<DelegateSessionRow[]> {
        return db.delegateSession.findMany({
            where: { tenantId: ctx.tenantId, agentId, endedAt: null, runsHere: false },
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            take,
            select: sessionSelect,
        });
    }

    /** A page of the workspace's live sessions, by id, for the job. */
    static async livePage(db: PrismaTx, ctx: RequestContext, page: { afterId: string | null; take: number }): Promise<DelegateSessionRow[]> {
        return db.delegateSession.findMany({
            where: { tenantId: ctx.tenantId, endedAt: null, ...(page.afterId ? { id: { gt: page.afterId } } : {}) },
            orderBy: { id: 'asc' },
            take: page.take,
            select: sessionSelect,
        });
    }

    /** A new session, waiting for its agent. The item already names the agent (the insert is refused otherwise). */
    static async start(db: PrismaTx, ctx: RequestContext, input: { workItemId: string; agentId: string; invocation: DelegateInvocation; startedByUserId: string; startedByRuleId: string | null; runsHere: boolean }): Promise<DelegateSessionRow> {
        const row = await db.delegateSession.create({
            data: { tenantId: ctx.tenantId, ...input },
            select: sessionSelect,
        });
        recordNotice(db, ctx.tenantId, ...itemPartNotices('delegate', [input.workItemId]));
        return row;
    }

    /**
     * The agent's sign of life: a session handed over is picked up by it, one
     * that works or waits goes on. False when the session has ended.
     */
    static async sign(db: PrismaTx, ctx: RequestContext, session: SessionRef, now: Date): Promise<boolean> {
        const picked = await db.delegateSession.updateMany({
            where: { id: session.id, tenantId: ctx.tenantId, status: 'PENDING' },
            data: { status: 'ACTIVE', pickedUpAt: now, lastSignAt: now },
        });
        if (picked.count === 1) {
            recordNotice(db, ctx.tenantId, ...itemPartNotices('delegate', [session.workItemId]));
            return true;
        }
        const seen = await db.delegateSession.updateMany({
            where: { id: session.id, tenantId: ctx.tenantId, status: { in: ['ACTIVE', 'AWAITING_INPUT'] } },
            data: { lastSignAt: now },
        });
        return seen.count === 1;
    }

    /**
     * Add an entry to a live session, moving it to `status` when one is given.
     * Null when the session has ended, so nothing was written. The number is
     * taken by the same update that holds the row, so entries never share one.
     */
    static async addEntry(
        db: PrismaTx,
        ctx: RequestContext,
        session: SessionRef,
        entry: { kind: DelegateEntryKind; text: string; authorUserId?: string; proposalId?: string; commentId?: string },
        status?: 'ACTIVE' | 'AWAITING_INPUT',
    ): Promise<DelegateEntryRow | null> {
        const taken = await db.delegateSession.updateManyAndReturn({
            where: { id: session.id, tenantId: ctx.tenantId, status: LIVE },
            data: { lastSeq: { increment: 1 }, ...(status ? { status } : {}) },
            select: { lastSeq: true },
        });
        if (taken.length !== 1) return null;
        const row = await db.delegateEntry.create({
            data: {
                tenantId: ctx.tenantId,
                sessionId: session.id,
                seq: taken[0].lastSeq,
                kind: entry.kind,
                entryText: entry.text,
                authorUserId: entry.authorUserId ?? null,
                proposalId: entry.proposalId ?? null,
                commentId: entry.commentId ?? null,
            },
            select: entrySelect,
        });
        recordNotice(db, ctx.tenantId, ...itemPartNotices('delegate', [session.workItemId]));
        return row;
    }

    /** What a run proposed (6.3c), an ACTION each, in order. Nothing is written when the session has ended. */
    static async addActions(db: PrismaTx, ctx: RequestContext, session: SessionRef, actions: ReadonlyArray<{ text: string; proposalId: string }>): Promise<void> {
        if (actions.length === 0) return;
        const [taken] = await db.delegateSession.updateManyAndReturn({
            where: { id: session.id, tenantId: ctx.tenantId, status: LIVE },
            data: { lastSeq: { increment: actions.length } },
            select: { lastSeq: true },
        });
        if (!taken) return;
        const before = taken.lastSeq - actions.length;
        await db.delegateEntry.createMany({
            data: actions.map(({ text, proposalId }, i) => ({ tenantId: ctx.tenantId, sessionId: session.id, seq: before + i + 1, kind: 'ACTION' as const, entryText: text, proposalId })),
        });
        recordNotice(db, ctx.tenantId, ...itemPartNotices('delegate', [session.workItemId]));
    }

    /**
     * Name a proposal in its live session as it is queued (H7): an ACTION. Nothing
     * is written when the session has ended, waits on another run by now or holds as
     * many entries as it may. For an agent that works from elsewhere it is a sign of
     * life, but not the picking up of what was handed to it, which asks again whether
     * its starter may still hand it over. A run's own signs are the job's.
     *
     * It changes the session once, so its transaction does not hold the item first
     * (the lock order above): of the two updates only one finds the row, since a
     * session that is picked up never waits for that again.
     */
    static async nameProposal(db: PrismaTx, ctx: RequestContext, session: SessionRef & Pick<DelegateSessionRow, 'runsHere' | 'runRequestId'>, named: { proposalId: string; text: string }, now: Date): Promise<void> {
        const take = (status: Prisma.DelegateSessionWhereInput['status'], signs: { lastSignAt?: Date }) =>
            db.delegateSession.updateManyAndReturn({
                where: { id: session.id, tenantId: ctx.tenantId, status, runRequestId: session.runRequestId, lastSeq: { lt: DELEGATE_LIMITS.entries } },
                data: { lastSeq: { increment: 1 }, ...signs },
                select: { lastSeq: true },
            });
        const [handed] = await take('PENDING', {});
        const taken = handed ?? (await take({ in: ['ACTIVE', 'AWAITING_INPUT'] }, session.runsHere ? {} : { lastSignAt: now }))[0];
        if (!taken) return;
        await db.delegateEntry.create({
            data: { tenantId: ctx.tenantId, sessionId: session.id, seq: taken.lastSeq, kind: 'ACTION', entryText: named.text, proposalId: named.proposalId },
            select: { id: true },
        });
        recordNotice(db, ctx.tenantId, ...itemPartNotices('delegate', [session.workItemId]));
    }

    /** Of these proposals, those an entry of the session names, each with the number of the first. Two that write take turns where each holds the session's row before it asks. */
    static async namedIn(db: PrismaTx, ctx: RequestContext, sessionId: string, proposalIds: readonly string[]): Promise<ReadonlyMap<string, number>> {
        if (proposalIds.length === 0) return new Map();
        const rows = await db.delegateEntry.findMany({
            where: { tenantId: ctx.tenantId, sessionId, proposalId: { in: [...proposalIds] } },
            orderBy: { seq: 'desc' },
            // One session's entries, and no more of them than it may hold beside its answer.
            take: DELEGATE_LIMITS.entries,
            select: { proposalId: true, seq: true },
        });
        return new Map(rows.flatMap(({ proposalId, seq }) => (proposalId ? [[proposalId, seq] as const] : [])));
    }

    /** An action of the session that says just this, from its entry `fromSeq` on and among its last ones; null where none does. */
    static async actionSaying(db: PrismaTx, ctx: RequestContext, sessionId: string, text: string, fromSeq: number): Promise<{ seq: number } | null> {
        const rows = await db.delegateEntry.findMany({
            where: { tenantId: ctx.tenantId, sessionId, seq: { gte: fromSeq }, kind: 'ACTION' },
            orderBy: { seq: 'desc' },
            take: DELEGATE_LIMITS.entriesShown,
            // Encrypted, so it is compared here.
            select: { seq: true, entryText: true },
        });
        return rows.find((e) => e.entryText === text) ?? null;
    }

    /** The session a proposal was named in first, on the partial index `DelegateEntry_proposal`; null where none names it. */
    static async sessionNaming(db: PrismaTx, ctx: RequestContext, proposalId: string): Promise<string | null> {
        const row = await db.delegateEntry.findFirst({ where: { tenantId: ctx.tenantId, proposalId }, orderBy: [{ createdAt: 'asc' }, { seq: 'asc' }], select: { sessionId: true } });
        return row?.sessionId ?? null;
    }

    /** A person's word to the agent. It answers a question the session waits on, so the session works again. */
    static async addPrompt(db: PrismaTx, ctx: RequestContext, session: SessionRef, prompt: { text: string; authorUserId: string; commentId?: string }): Promise<DelegateEntryRow | null> {
        const row = await this.addEntry(db, ctx, session, { kind: 'PROMPT', ...prompt });
        // The entry's update holds the session's row, so no question slips in between.
        if (row) await db.delegateSession.updateMany({ where: { id: session.id, tenantId: ctx.tenantId, status: 'AWAITING_INPUT' }, data: { status: 'ACTIVE' } });
        return row;
    }

    /**
     * End a live session. False when it had ended already. `only` ends it just
     * while it stands so: the agent has given no sign since, or (6.3c) it still
     * waits on that run.
     */
    static async end(
        db: PrismaTx,
        ctx: RequestContext,
        session: SessionRef,
        ending: DelegateEnding,
        now: Date,
        only: { status?: DelegateSessionStatus; lastSignAt?: Date | null; runRequestId?: string } = {},
    ): Promise<boolean> {
        const ended = await db.delegateSession.updateMany({
            where: {
                id: session.id,
                tenantId: ctx.tenantId,
                status: only.status ?? LIVE,
                ...(only.lastSignAt !== undefined ? { lastSignAt: only.lastSignAt } : {}),
                ...(only.runRequestId !== undefined ? { runRequestId: only.runRequestId } : {}),
            },
            data: {
                status: ending.status,
                endReason: ending.endReason,
                endedAt: now,
                endedByUserId: ending.endedByUserId ?? null,
                ...(ending.startRefusal ? { startRefusal: ending.startRefusal, runRequestId: null } : {}),
            },
        });
        if (ended.count > 0) recordNotice(db, ctx.tenantId, ...itemPartNotices('delegate', [session.workItemId]));
        return ended.count > 0;
    }

    /** The items with a live session that `userId` started: a member's removal holds them before it ends those. */
    static async itemsStartedBy(db: PrismaTx, ctx: RequestContext, userId: string): Promise<string[]> {
        const rows = await db.delegateSession.findMany({ where: { tenantId: ctx.tenantId, startedByUserId: userId, endedAt: null }, take: STARTED_BY_TAKE, select: { workItemId: true } });
        return rows.map((r) => r.workItemId);
    }

    /** End every live session a person started (they are leaving the workspace), or that several started on these items (they no longer see them, 8.4d). */
    static async endStartedBy(db: PrismaTx, ctx: RequestContext, who: string | readonly string[], now: Date, workItemIds?: readonly string[]): Promise<number> {
        const ended = await db.delegateSession.updateManyAndReturn({
            where: { tenantId: ctx.tenantId, startedByUserId: typeof who === 'string' ? who : { in: [...who] }, status: LIVE, ...(workItemIds ? { workItemId: { in: [...workItemIds] } } : {}) },
            data: { status: 'ERROR', endReason: 'STARTER_NOT_AUTHORISED', endedAt: now },
            select: { workItemId: true },
        });
        if (ended.length > 0) recordNotice(db, ctx.tenantId, ...itemPartNotices('delegate', ended.map((s) => s.workItemId)));
        return ended.length;
    }

    // ─── The runs of a session whose agent runs here (6.3c) ───────────────

    /**
     * Make the session wait on a new run, given its entries up to `givenSeq`.
     * False while it waits on one already; a run refused because the house was
     * full is none, so what a person writes meanwhile goes into a new one.
     */
    static async askRun(db: PrismaTx, ctx: RequestContext, session: SessionRef, run: { requestId: string; givenSeq: number }): Promise<boolean> {
        const asked = await db.delegateSession.updateMany({
            where: { id: session.id, tenantId: ctx.tenantId, runsHere: true, status: LIVE, OR: [{ runRequestId: null }, { startRefusal: 'BUSY' }] },
            data: { runRequestId: run.requestId, runGivenSeq: run.givenSeq, startRefusal: null },
        });
        return asked.count === 1;
    }

    /**
     * The live session that waits on this run, about to be started; null when it
     * waits on it no longer. An earlier refusal is cleared by the same write, so
     * a person who writes from here on finds a run under way and starts no second.
     */
    static async takeRun(db: PrismaTx, ctx: RequestContext, sessionId: string, requestId: string): Promise<DelegateSessionRow | null> {
        const [row] = await db.delegateSession.updateManyAndReturn({
            where: { id: sessionId, tenantId: ctx.tenantId, runRequestId: requestId, status: LIVE },
            data: { startRefusal: null },
            select: sessionSelect,
        });
        return row ?? null;
    }

    /** Its run started: the session is picked up by its first, and every one is a sign of life. False when it waits on this run no longer. */
    static async runStarted(db: PrismaTx, ctx: RequestContext, session: SessionRef, requestId: string, now: Date): Promise<boolean> {
        const of = { id: session.id, tenantId: ctx.tenantId, runRequestId: requestId };
        const first = await db.delegateSession.updateMany({ where: { ...of, status: 'PENDING' }, data: { status: 'ACTIVE', pickedUpAt: now, lastSignAt: now } });
        const next = first.count === 1 ? first : await db.delegateSession.updateMany({ where: { ...of, status: 'ACTIVE' }, data: { lastSignAt: now } });
        if (next.count === 1) recordNotice(db, ctx.tenantId, ...itemPartNotices('delegate', [session.workItemId]));
        return next.count === 1;
    }

    /** The house was full: the session goes on waiting, and says so, until the job asks again. */
    static async runBusy(db: PrismaTx, ctx: RequestContext, session: SessionRef, requestId: string): Promise<void> {
        const waits = await db.delegateSession.updateMany({ where: { id: session.id, tenantId: ctx.tenantId, runRequestId: requestId, status: LIVE }, data: { startRefusal: 'BUSY' } });
        if (waits.count === 1) recordNotice(db, ctx.tenantId, ...itemPartNotices('delegate', [session.workItemId]));
    }

    /** Take the end of a session's run, once: the live session that waited on it and waits on none now, or null. Its row is held from here on. */
    static async runEnded(db: PrismaTx, ctx: RequestContext, sessionId: string, requestId: string): Promise<DelegateSessionRow | null> {
        const [row] = await db.delegateSession.updateManyAndReturn({
            where: { id: sessionId, tenantId: ctx.tenantId, runRequestId: requestId, status: LIVE },
            data: { runRequestId: null, startRefusal: null },
            select: sessionSelect,
        });
        if (!row) return null;
        recordNotice(db, ctx.tenantId, ...itemPartNotices('delegate', [row.workItemId]));
        return row;
    }

    /** Ended sessions whose run has not been told to stop (the partial index `DelegateSession_run_to_stop`), or the one named. */
    static async runsToStop(db: PrismaTx, ctx: RequestContext, page: { sessionId?: string; take: number }): Promise<Array<{ id: string; runRequestId: string }>> {
        const rows = await db.delegateSession.findMany({
            where: { tenantId: ctx.tenantId, endedAt: { not: null }, runRequestId: { not: null }, ...(page.sessionId ? { id: page.sessionId } : {}) },
            orderBy: { id: 'asc' },
            take: page.take,
            select: { id: true, runRequestId: true },
        });
        return rows.flatMap(({ id, runRequestId }) => (runRequestId ? [{ id, runRequestId }] : []));
    }

    /** These ended sessions' runs are stopped or over, so the sessions keep their requests no longer: the one change an ended session takes. */
    static async letGoOfRuns(db: PrismaTx, ctx: RequestContext, runs: ReadonlyArray<{ id: string; runRequestId: string }>): Promise<void> {
        await db.delegateSession.updateMany({
            where: { tenantId: ctx.tenantId, id: { in: runs.map((r) => r.id) }, runRequestId: { in: runs.map((r) => r.runRequestId) }, endedAt: { not: null } },
            data: { runRequestId: null },
        });
    }

    /** What a run is given: the newest message a person wrote, and the last `take` entries, the newest first; none past what it was asked with. */
    static async writtenForRun(db: PrismaTx, ctx: RequestContext, session: Pick<DelegateSessionRow, 'id' | 'runGivenSeq'>, take: number): Promise<{ message: DelegateEntryRow | null; entries: DelegateEntryRow[] }> {
        const given = { tenantId: ctx.tenantId, sessionId: session.id, seq: { lte: session.runGivenSeq } };
        const entries = await db.delegateEntry.findMany({ where: given, orderBy: { seq: 'desc' }, take, select: entrySelect });
        const message = entries.find((e) => e.kind === 'PROMPT') ?? (await db.delegateEntry.findFirst({ where: { ...given, kind: 'PROMPT' }, orderBy: { seq: 'desc' }, select: entrySelect }));
        return { message, entries };
    }

    /** Whether a person wrote something the session's last run was not given. */
    static async personWroteSince(db: PrismaTx, ctx: RequestContext, session: Pick<DelegateSessionRow, 'id' | 'runGivenSeq'>): Promise<boolean> {
        const row = await db.delegateEntry.findFirst({ where: { tenantId: ctx.tenantId, sessionId: session.id, seq: { gt: session.runGivenSeq }, kind: 'PROMPT' }, select: { id: true } });
        return row !== null;
    }

    /** Of these comments, those that asked an agent, each with the agent and its session (6.3d): at most one entry a comment, by the partial unique index `DelegateEntry_comment_once`. */
    static async askedInComments(db: PrismaTx, ctx: RequestContext, commentIds: readonly string[]): Promise<Array<{ commentId: string; agentId: string; sessionId: string }>> {
        if (commentIds.length === 0) return [];
        const rows = await db.delegateEntry.findMany({
            where: { tenantId: ctx.tenantId, commentId: { in: [...commentIds] } },
            take: commentIds.length,
            select: { commentId: true, session: { select: { id: true, agentId: true } } },
        });
        return rows.flatMap(({ commentId, session }) => (commentId ? [{ commentId, agentId: session.agentId, sessionId: session.id }] : []));
    }

    /** The proposals these sessions' entries name, each with its session, the newest `take` of them in the order they were named (6.3e). */
    static async proposalsNamed(db: PrismaTx, ctx: RequestContext, sessionIds: readonly string[], take: number): Promise<Array<{ sessionId: string; proposalId: string }>> {
        if (sessionIds.length === 0) return [];
        const rows = await db.delegateEntry.findMany({
            where: { tenantId: ctx.tenantId, sessionId: { in: [...sessionIds] }, proposalId: { not: null } },
            orderBy: [{ createdAt: 'desc' }, { seq: 'desc' }],
            take,
            select: { sessionId: true, proposalId: true },
        });
        return rows.reverse().flatMap(({ sessionId, proposalId }) => (proposalId ? [{ sessionId, proposalId }] : []));
    }

    /** Somebody decided what an agent proposed (6.3e): an open page reads the item's sessions again. The decision itself is the Platform's row. */
    static proposalDecided(db: PrismaTx, ctx: RequestContext, workItemId: string): void {
        recordNotice(db, ctx.tenantId, ...itemPartNotices('delegate', [workItemId]));
    }

    /** The last `take` entries of each session, each session's in order. */
    static async entriesOf(db: PrismaTx, ctx: RequestContext, sessions: ReadonlyArray<Pick<DelegateSessionRow, 'id' | 'lastSeq'>>, take: number): Promise<Map<string, DelegateEntryRow[]>> {
        const withEntries = sessions.filter((s) => s.lastSeq > 0);
        const out = new Map<string, DelegateEntryRow[]>();
        if (withEntries.length === 0) return out;
        const rows = await db.delegateEntry.findMany({
            where: { tenantId: ctx.tenantId, OR: withEntries.map((s) => ({ sessionId: s.id, seq: { gt: s.lastSeq - take } })) },
            orderBy: [{ sessionId: 'asc' }, { seq: 'asc' }],
            take: withEntries.length * take,
            select: entrySelect,
        });
        for (const row of rows) out.set(row.sessionId, [...(out.get(row.sessionId) ?? []), row]);
        return out;
    }
}
