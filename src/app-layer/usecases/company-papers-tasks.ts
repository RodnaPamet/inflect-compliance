/**
 * The rounds of a company paper, as ordinary tasks (Inflect Business P38): the
 * writes other parts of the product make for the list, each in the caller's own
 * transaction.
 *
 *   openPaperRoundInTx          one round of one paper, once
 *   openNextPaperRoundInTx      finishing a round opens the next one, in the
 *                               transaction that finished it
 *   handOverLeaversPapersInTx   ending a membership moves that person's papers
 *                               to an Owner, in the transaction that ends it
 *   handOverPapersInTx          the same write for the daily sweep, which also
 *                               finds a paper left with nobody
 *
 * There is no record type here: a round is a `Task` whose `createKey` names the
 * paper (`lib/company-papers/standing.ts`). No check of who may: the caller has
 * asked, or is the product acting on what somebody did.
 */
import type { Prisma } from '@prisma/client';

import { env } from '@/env';
import { getAuditContext, runWithAuditContext } from '@/lib/audit-context';
import { bumpEntityCacheVersion } from '@/lib/cache/list-cache';
import { COMPANY_PAPERS_VERSION, companyPaper, type CompanyPaperKey } from '@/lib/company-papers/catalogue';
import {
    PAPER_KEY_PREFIX,
    dueAtOf,
    monthsAfter,
    paperCreateKey,
    parsePaperKey,
    readPaperNote,
    type PaperNote,
} from '@/lib/company-papers/standing';
import { escapeLike } from '@/lib/db/like-text';
import type { PrismaTx } from '@/lib/db-context';
import { CONFINED_ROLES } from '@/lib/roles';
import { withDeleted } from '@/lib/soft-delete';
import { buildSystemContext } from '../context-system';
import { TERMINAL_TASK_STATUSES } from '../domain/task-status';
import { logEvent } from '../events/audit';
import { notifyPapersHandedOver } from '../notifications/company-papers';
import { dayKeyInTz } from '../notifications/task-due';
import { TaskRepository } from '../repositories/TaskRepository';
import type { RequestContext } from '../types';
import { REVIEWER_ELIGIBILITY_SELECT, memberCanSignOffTasks } from './task-reviewer-eligibility';

/** Every task of the list in one workspace. `sourceModule: null` is what each of them is. */
export const paperTasksWhere = (tenantId: string) =>
    ({ tenantId, sourceModule: null, createKey: { startsWith: PAPER_KEY_PREFIX } }) satisfies Prisma.TaskWhereInput;

/** Those still to be done. */
export const openPaperTasksWhere = (tenantId: string) =>
    ({ ...paperTasksWhere(tenantId), deletedAt: null, status: { notIn: [...TERMINAL_TASK_STATUSES] } }) satisfies Prisma.TaskWhereInput;

/** Today where the product counts working days. */
export const paperToday = (now: Date = new Date()): string => dayKeyInTz(now, env.NOTIFICATIONS_TZ);

/** One setter-up, finisher or archiver of the list at a time in a workspace. */
export async function lockCompanyPapersInTx(db: PrismaTx, tenantId: string): Promise<void> {
    await db.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', `company-papers:${tenantId}`);
}

/** The last round of each paper, deleted ones included: their keys stay taken. */
export async function lastPaperRoundsInTx(db: PrismaTx, tenantId: string): Promise<Map<CompanyPaperKey, number>> {
    // Newest first: a few hundred rows in a decade, and a cut would drop only rounds long past.
    const rows = await db.task.findMany(
        withDeleted({ where: paperTasksWhere(tenantId), select: { createKey: true }, orderBy: [{ createdAt: 'desc' as const }, { id: 'desc' as const }], take: 5000 }),
    );
    const last = new Map<CompanyPaperKey, number>();
    for (const row of rows) {
        const key = parsePaperKey(row.createKey);
        if (key) last.set(key.paper, Math.max(last.get(key.paper) ?? 0, key.round));
    }
    return last;
}

/**
 * Who a paper goes to when nobody in particular is asked for: the Owner who has
 * been in the workspace longest. Every workspace has an active one.
 */
export async function paperStandInInTx(db: PrismaTx, tenantId: string): Promise<string | null> {
    const owner = await db.tenantMembership.findFirst({
        where: { tenantId, status: 'ACTIVE', role: 'OWNER' },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: { userId: true },
    });
    return owner?.userId ?? null;
}

/** Why somebody cannot look after a paper: they left, or their role cannot finish a task. */
export type KeeperProblem = 'LEFT' | 'CANNOT_FINISH';

/** Each of these people who can look after a paper (null), or why not. The same rule setting up the list asks. */
export async function paperKeepersInTx(db: PrismaTx, tenantId: string, userIds: readonly string[]): Promise<Map<string, KeeperProblem | null>> {
    if (userIds.length === 0) return new Map();
    const rows = await db.tenantMembership.findMany({
        where: { tenantId, userId: { in: [...userIds] }, status: 'ACTIVE', role: { notIn: [...CONFINED_ROLES] } },
        select: { userId: true, ...REVIEWER_ELIGIBILITY_SELECT },
        take: userIds.length,
    });
    const keepers = new Map<string, KeeperProblem | null>(userIds.map((id) => [id, 'LEFT']));
    for (const row of rows) keepers.set(row.userId, memberCanSignOffTasks(row) ? null : 'CANNOT_FINISH');
    return keepers;
}

export interface PaperRound {
    paper: CompanyPaperKey;
    round: number;
    title: string;
    description: string | null;
    dueDay: string;
    ownerUserId: string | null;
    note: PaperNote;
}

/** Open one round. Null when that round exists already, whoever made it. */
export async function openPaperRoundInTx(db: PrismaTx, ctx: RequestContext, round: PaperRound): Promise<string | null> {
    const key = await TaskRepository.mintKey(db, ctx);
    const createKey = paperCreateKey(round.paper, round.round);
    // ON CONFLICT DO NOTHING, so a round somebody else opened first costs a gap
    // in the task numbers and never an aborted transaction.
    const inserted = await db.task.createManyAndReturn({
        data: [{
            tenantId: ctx.tenantId,
            key,
            title: round.title,
            description: round.description,
            type: 'TASK',
            severity: 'MEDIUM',
            priority: 'P2',
            source: 'TEMPLATE',
            dueAt: dueAtOf(round.dueDay),
            assigneeUserId: round.ownerUserId,
            createdByUserId: ctx.userId,
            createKey,
            metadataJson: { companyPaper: { ...round.note } },
        }],
        skipDuplicates: true,
        select: { id: true },
    });
    const id = inserted[0]?.id;
    if (!id) return null;
    await logEvent(db, ctx, {
        action: 'TASK_CREATED',
        entityType: 'Task',
        entityId: id,
        details: `Created task ${key}`,
        detailsJson: {
            category: 'custom',
            event: 'company_paper_opened',
            paper: round.paper,
            round: round.round,
            dueOn: round.dueDay,
            standing: round.note.standing,
            ...(round.ownerUserId ? { targetUserId: round.ownerUserId } : {}),
        },
    });
    return id;
}

/** The fields of a finished task the next round is made from. */
export const FINISHED_PAPER_SELECT = {
    id: true,
    createKey: true,
    title: true,
    description: true,
    assigneeUserId: true,
    metadataJson: true,
} as const;

/**
 * A round was finished: open the next, due the paper's own period from today.
 * Nothing is opened while another round of the paper is still open (somebody
 * reopened an old one), and a cancelled round opens nothing, because this is
 * only called for a finished one.
 */
export async function openNextPaperRoundInTx(
    db: PrismaTx,
    ctx: RequestContext,
    finished: Prisma.TaskGetPayload<{ select: typeof FINISHED_PAPER_SELECT }>,
): Promise<'OPENED' | 'ALREADY_OPEN' | 'NOT_A_PAPER'> {
    const key = parsePaperKey(finished.createKey);
    const paper = key && companyPaper(key.paper);
    if (!key || !paper) return 'NOT_A_PAPER';
    await lockCompanyPapersInTx(db, ctx.tenantId);
    const open = await db.task.findFirst({
        where: {
            ...openPaperTasksWhere(ctx.tenantId),
            createKey: { startsWith: escapeLike(`${PAPER_KEY_PREFIX}${key.paper}:`) },
            id: { not: finished.id },
        },
        select: { id: true },
    });
    if (open) return 'ALREADY_OPEN';

    const keeper = finished.assigneeUserId;
    const stays = keeper !== null && (await paperKeepersInTx(db, ctx.tenantId, [keeper])).get(keeper) === null;
    const last = (await lastPaperRoundsInTx(db, ctx.tenantId)).get(key.paper) ?? key.round;
    const opened = await openPaperRoundInTx(db, ctx, {
        paper: key.paper,
        round: last + 1,
        title: finished.title,
        description: finished.description,
        dueDay: monthsAfter(paperToday(), paper.renewMonths),
        ownerUserId: stays ? keeper : await paperStandInInTx(db, ctx.tenantId),
        note: { ...readPaperNote(finished.metadataJson), version: COMPANY_PAPERS_VERSION },
    });
    return opened ? 'OPENED' : 'ALREADY_OPEN';
}

/** Move these open papers of one workspace to its stand-in, and tell them once. Returns how many moved. */
export async function handOverPapersInTx(
    db: PrismaTx,
    ctx: RequestContext,
    tasks: ReadonlyArray<{ id: string; assigneeUserId: string | null }>,
    because: 'MEMBER_LEFT' | 'NO_OWNER',
): Promise<number> {
    if (tasks.length === 0) return 0;
    const to = await paperStandInInTx(db, ctx.tenantId);
    if (!to) return 0;
    let moved = 0;
    for (const task of tasks) {
        // Conditional on who held it, so a reassignment made meanwhile stands.
        const { count } = await db.task.updateMany({
            where: { ...openPaperTasksWhere(ctx.tenantId), id: task.id, assigneeUserId: task.assigneeUserId },
            data: { assigneeUserId: to },
        });
        if (count === 0) continue;
        moved++;
        await logEvent(db, ctx, {
            action: 'TASK_ASSIGNED',
            entityType: 'Task',
            entityId: task.id,
            details: `Assigned to ${to}`,
            detailsJson: {
                category: 'custom',
                event: 'company_paper_handed_over',
                because,
                fromUserId: task.assigneeUserId,
                targetUserId: to,
            },
        });
    }
    if (moved > 0) await notifyPapersHandedOver(db, { tenantId: ctx.tenantId, userId: to, count: moved, requestId: ctx.requestId });
    return moved;
}

/**
 * These people have left these workspaces: each open paper of theirs gets
 * somebody. Called once by `stopLeaverAccessInTx`, which every act that ends a
 * membership goes through, after it has decided who has no active membership.
 */
export async function handOverLeaversPapersInTx(
    db: PrismaTx,
    actor: Pick<RequestContext, 'userId' | 'requestId' | 'actorType'>,
    left: ReadonlyArray<{ tenantId: string; userId: string }>,
): Promise<void> {
    const gone = new Set(left.map((l) => `${l.tenantId}:${l.userId}`));
    const papers = await db.task.findMany({
        where: {
            sourceModule: null,
            deletedAt: null,
            createKey: { startsWith: PAPER_KEY_PREFIX },
            status: { notIn: [...TERMINAL_TASK_STATUSES] },
            tenantId: { in: [...new Set(left.map((l) => l.tenantId))] },
            assigneeUserId: { in: [...new Set(left.map((l) => l.userId))] },
        },
        select: { id: true, tenantId: true, assigneeUserId: true },
        // At most one open round a paper and workspace; the sweep finds what a cut leaves.
        orderBy: { id: 'asc' },
        take: 5000,
    });
    const lost = papers.filter((p) => gone.has(`${p.tenantId}:${p.assigneeUserId}`));
    for (const tenantId of new Set(lost.map((p) => p.tenantId))) {
        const held = lost.filter((p) => p.tenantId === tenantId);
        const handOver = async () => {
            const ctx: RequestContext = {
                ...buildSystemContext({ tenantId, job: 'membership-end', requestId: actor.requestId }),
                userId: actor.userId,
                actorType: actor.actorType,
            };
            await handOverPapersInTx(db, ctx, held, 'MEMBER_LEFT');
            // Before the caller commits, so a read in between may keep the old name for the cache's minute.
            await bumpEntityCacheVersion(ctx, 'task');
        };
        // An act of the organization has no workspace of its own: each write is this one's.
        if (getAuditContext()?.tenantId === tenantId) await handOver();
        else await runWithAuditContext({ tenantId, actorUserId: actor.userId, requestId: actor.requestId, source: 'system' }, handOver);
    }
}
