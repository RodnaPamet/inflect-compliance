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
 * Lock order: the item's row first, then its session, because the item's
 * trigger ends the session in that order. Nothing here takes the item's row
 * while it holds a session's.
 */
import type { DelegateEntryKind, DelegateInvocation, DelegateSessionStatus, Prisma } from '@prisma/client';

import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { LIVE_DELEGATE_STATUSES, type DelegateEndReason, type LiveDelegateStatus } from '@/lib/pm/delegate/types';
import { recordNotice } from '@/lib/pm/live/collector';

import { itemPartNotices } from './work-item-notices';

const sessionSelect = {
    id: true,
    workItemId: true,
    agentId: true,
    status: true,
    startedByUserId: true,
    createdAt: true,
    pickedUpAt: true,
    lastSignAt: true,
    lastSeq: true,
    endedAt: true,
    endReason: true,
    endedByUserId: true,
} satisfies Prisma.DelegateSessionSelect;

export type DelegateSessionRow = Prisma.DelegateSessionGetPayload<{ select: typeof sessionSelect }>;

const entrySelect = { id: true, sessionId: true, seq: true, kind: true, authorUserId: true, entryText: true, proposalId: true, createdAt: true } satisfies Prisma.DelegateEntrySelect;

export type DelegateEntryRow = Prisma.DelegateEntryGetPayload<{ select: typeof entrySelect }>;

/** Live, for a write that claims a session. A read of many says `endedAt: null`, which is the same and which the partial index `DelegateSession_live_agent` serves. */
const LIVE = { in: [...LIVE_DELEGATE_STATUSES] as DelegateSessionStatus[] };

/** How a session ends. */
export interface DelegateEnding {
    status: 'COMPLETE' | 'ERROR' | 'STALE';
    endReason: DelegateEndReason;
    /** The person, for `ENDED_BY_PERSON` alone. */
    endedByUserId?: string;
}

export class DelegateRepository {
    /** The item's live session, or null. */
    static async liveOfItem(db: PrismaTx, ctx: RequestContext, workItemId: string): Promise<DelegateSessionRow | null> {
        return db.delegateSession.findFirst({ where: { tenantId: ctx.tenantId, workItemId, status: LIVE }, select: sessionSelect });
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

    /** The item's sessions, newest first. */
    static async listOfItem(db: PrismaTx, ctx: RequestContext, workItemId: string, take: number): Promise<DelegateSessionRow[]> {
        return db.delegateSession.findMany({
            where: { tenantId: ctx.tenantId, workItemId },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            take,
            select: sessionSelect,
        });
    }

    /** One of the agent's own sessions, live or ended. */
    static async ofAgent(db: PrismaTx, ctx: RequestContext, agentId: string, id: string): Promise<DelegateSessionRow | null> {
        return db.delegateSession.findFirst({ where: { id, tenantId: ctx.tenantId, agentId }, select: sessionSelect });
    }

    /** What the agent holds now, the longest held first. */
    static async liveOfAgent(db: PrismaTx, ctx: RequestContext, agentId: string, take: number): Promise<DelegateSessionRow[]> {
        return db.delegateSession.findMany({
            where: { tenantId: ctx.tenantId, agentId, endedAt: null },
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
    static async start(db: PrismaTx, ctx: RequestContext, input: { workItemId: string; agentId: string; invocation: DelegateInvocation }): Promise<DelegateSessionRow> {
        const row = await db.delegateSession.create({
            data: { tenantId: ctx.tenantId, workItemId: input.workItemId, agentId: input.agentId, invocation: input.invocation, startedByUserId: ctx.userId },
            select: sessionSelect,
        });
        recordNotice(db, ctx.tenantId, ...itemPartNotices('delegate', [input.workItemId]));
        return row;
    }

    /**
     * The agent's sign of life: a session handed over is picked up by it, one
     * that works or waits goes on. False when the session has ended.
     */
    static async sign(db: PrismaTx, ctx: RequestContext, session: Pick<DelegateSessionRow, 'id' | 'workItemId'>, now: Date): Promise<boolean> {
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
        session: Pick<DelegateSessionRow, 'id' | 'workItemId'>,
        entry: { kind: DelegateEntryKind; text: string; authorUserId?: string; proposalId?: string },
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
            },
            select: entrySelect,
        });
        recordNotice(db, ctx.tenantId, ...itemPartNotices('delegate', [session.workItemId]));
        return row;
    }

    /** A person's word to the agent. It answers a question the session waits on, so the session works again. */
    static async addPrompt(db: PrismaTx, ctx: RequestContext, session: Pick<DelegateSessionRow, 'id' | 'workItemId'>, prompt: { text: string; authorUserId: string }): Promise<DelegateEntryRow | null> {
        const row = await this.addEntry(db, ctx, session, { kind: 'PROMPT', ...prompt });
        // The entry's update holds the session's row, so no question slips in between.
        if (row) await db.delegateSession.updateMany({ where: { id: session.id, tenantId: ctx.tenantId, status: 'AWAITING_INPUT' }, data: { status: 'ACTIVE' } });
        return row;
    }

    /** End a live session. False when it had ended already. `silentSince` ends it only while the agent has given no sign since. */
    static async end(
        db: PrismaTx,
        ctx: RequestContext,
        session: Pick<DelegateSessionRow, 'id' | 'workItemId'>,
        ending: DelegateEnding,
        now: Date,
        only: { status?: DelegateSessionStatus; lastSignAt?: Date | null } = {},
    ): Promise<boolean> {
        const ended = await db.delegateSession.updateMany({
            where: { id: session.id, tenantId: ctx.tenantId, status: only.status ?? LIVE, ...(only.lastSignAt !== undefined ? { lastSignAt: only.lastSignAt } : {}) },
            data: { status: ending.status, endReason: ending.endReason, endedAt: now, endedByUserId: ending.endedByUserId ?? null },
        });
        if (ended.count > 0) recordNotice(db, ctx.tenantId, ...itemPartNotices('delegate', [session.workItemId]));
        return ended.count > 0;
    }

    /** End every live session a person started (they are leaving the workspace). */
    static async endStartedBy(db: PrismaTx, ctx: RequestContext, userId: string, now: Date): Promise<number> {
        const ended = await db.delegateSession.updateManyAndReturn({
            where: { tenantId: ctx.tenantId, startedByUserId: userId, status: LIVE },
            data: { status: 'ERROR', endReason: 'STARTER_NOT_AUTHORISED', endedAt: now },
            select: { workItemId: true },
        });
        if (ended.length > 0) recordNotice(db, ctx.tenantId, ...itemPartNotices('delegate', ended.map((s) => s.workItemId)));
        return ended.length;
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
