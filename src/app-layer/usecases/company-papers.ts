/**
 * The company papers list (Inflect Business P38): what a company with employees
 * keeps about its workplace, its personal data and its yearly checks, as
 * recurring tasks with evidence.
 *
 * ═══ THERE IS NO RECORD TYPE HERE ═══
 *
 * A paper is the starter list's (`lib/company-papers/catalogue.ts`), a round of
 * it is an ordinary Task, and its proof is the Evidence on that task. So the
 * task page, its reminders, the calendar and the evidence register all work on
 * it as they are. This file sets the list up, reads it, records that a paper
 * does not apply, and archives it. It reads nothing of CRM or ERP, and neither
 * reads it.
 *
 * ═══ A FINISHED TASK PROVES NOTHING ═══
 *
 * The read says what happened: when a paper was last done, how much evidence
 * was attached, whether its date has passed, whether its owner is still here.
 * Nothing it returns says the law is met, and a round finished with no evidence
 * is named as such. A reader without `evidence.view` gets `null` for the
 * number of files, never zero.
 *
 * The compliance product's page: an organization that holds only CRM or ERP
 * has no evidence, so the gates refuse it there, and this asks again.
 */
import { env } from '@/env';
import { bumpEntityCacheVersion } from '@/lib/cache/list-cache';
import { COMPANY_PAPERS, COMPANY_PAPERS_REVIEW, COMPANY_PAPERS_VERSION, type CompanyPaperKey, type PaperGroup } from '@/lib/company-papers/catalogue';
import {
    daysAfter,
    dueAtOf,
    dueDayOf,
    monthsAfter,
    paperStateOf,
    parsePaperKey,
    readPaperNote,
    type PaperNote,
    type PaperStanding,
    type PaperState,
} from '@/lib/company-papers/standing';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { ConflictError, badRequest, notFound } from '@/lib/errors/types';
import { readWorkspaceLocale, workspaceTranslator } from '@/lib/i18n/workspace-text';
import { sanitizePlainText } from '@/lib/security/sanitize';
import { assertReachesPages } from '@/lib/server/module-policy-surface.server';
import { TERMINAL_TASK_STATUSES } from '../domain/task-status';
import { logEvent } from '../events/audit';
import { notifyPapersHandedOver } from '../notifications/company-papers';
import { dayKeyInTz } from '../notifications/task-due';
import { canReadEvidence } from '../policies/evidence.policies';
import { assertCanAssignTasks, assertCanCreateTask, assertCanReadTasks, assertCanWriteTasks } from '../policies/task.policies';
import type { SetCompanyPaperStandingInput, StartCompanyPapersInput } from '../schemas/company-papers.schemas';
import type { RequestContext } from '../types';
import {
    lastPaperRoundsInTx,
    lockCompanyPapersInTx,
    openPaperRoundInTx,
    openPaperTasksWhere,
    paperKeepersInTx,
    paperTasksWhere,
    paperToday,
    type KeeperProblem,
} from './company-papers-tasks';
import { bulkSetTaskStatus } from './task';
import { REVIEWER_ELIGIBILITY_SELECT, memberCanSignOffTasks } from './task-reviewer-eligibility';

/** The page, and the evidence it stands on, belong to the compliance product. */
const assertHoldsCompanyPapers = (ctx: RequestContext) => assertReachesPages(ctx, ['/company-papers', '/evidence']);

/** Rounds read for the list: far more than a dozen papers make in a decade. More is said, never cut in silence. */
const ROUNDS_CAP = 1000;
/** How often taking the list down starts again when it changes underneath. */
const ARCHIVE_ATTEMPTS = 3;
/** A paper's next date is at most this many months away: a later one is a paper taken off the list. */
export const MAX_MONTHS_AHEAD = 24;

export interface PaperRoundView {
    taskId: string;
    key: string | null;
    round: number;
    status: string;
    dueOn: string | null;
    /** The day it was finished; null while open, and for a cancelled round. */
    doneOn: string | null;
    /** Pieces of evidence on it; null for a reader who may not read evidence. */
    evidence: number | null;
}

export interface CompanyPaperView {
    paper: CompanyPaperKey;
    group: PaperGroup;
    state: PaperState;
    standing: PaperStanding;
    reason: string | null;
    belowPeople: number | null;
    open: { taskId: string; key: string | null; status: string; dueOn: string | null } | null;
    /** Who looks after the open round, and why they no longer can, when they cannot. */
    owner: { userId: string; name: string; problem: KeeperProblem | null } | null;
    /** The round finished last, whatever its evidence. */
    last: PaperRoundView | null;
    /** Newest first. */
    rounds: PaperRoundView[];
}

export interface CompanyPapersView {
    version: string;
    review: typeof COMPANY_PAPERS_REVIEW;
    today: string;
    /** Whether any paper has an open task. */
    running: boolean;
    /** Whether the list was ever set up: with nothing running, its history is still shown. */
    known: boolean;
    papers: CompanyPaperView[];
    summary: {
        overdue: number;
        dueSoon: number;
        /** Open with nobody, or with somebody who left or cannot finish it. */
        withoutOwner: number;
        /** Nothing open, or no date, so nothing will ever say it is late. */
        notWatched: number;
        /** Last finished with nothing attached; null for a reader who may not read evidence. */
        doneWithoutEvidence: number | null;
    };
    /** Older rounds were left out of the history. */
    truncated: boolean;
    can: { start: boolean; change: boolean };
}

/** Sorts a round with no date after every dated one. */
const NEVER = Number.MAX_SAFE_INTEGER;

const isOpen = (status: string) => !(TERMINAL_TASK_STATUSES as readonly string[]).includes(status);
const isDone = (status: string) => status === 'RESOLVED' || status === 'CLOSED';
const may = (check: () => void): boolean => {
    try {
        check();
        return true;
    } catch {
        return false;
    }
};

/** How many pieces of evidence each of these tasks carries: uploaded to it, or linked to it. */
async function evidenceByTask(db: PrismaTx, tenantId: string, taskIds: string[]): Promise<Map<string, number>> {
    const links = await db.taskLink.findMany({
        where: { tenantId, taskId: { in: taskIds }, entityType: 'EVIDENCE' },
        select: { taskId: true, entityId: true },
        take: 10 * ROUNDS_CAP,
    });
    const rows = await db.evidence.findMany({
        where: { tenantId, deletedAt: null, OR: [{ taskId: { in: taskIds } }, { id: { in: links.map((l) => l.entityId) } }] },
        select: { id: true, taskId: true },
        take: 10 * ROUNDS_CAP,
    });
    const here = new Set(rows.map((r) => r.id));
    const byTask = new Map<string, Set<string>>();
    const add = (taskId: string, evidenceId: string) => byTask.set(taskId, (byTask.get(taskId) ?? new Set()).add(evidenceId));
    for (const row of rows) if (row.taskId) add(row.taskId, row.id);
    for (const link of links) if (here.has(link.entityId)) add(link.taskId, link.entityId);
    return new Map([...byTask].map(([taskId, ids]) => [taskId, ids.size]));
}

/** The whole list, each paper once, in the list's order. */
export async function getCompanyPapers(ctx: RequestContext, now: Date = new Date()): Promise<CompanyPapersView> {
    assertCanReadTasks(ctx);
    await assertHoldsCompanyPapers(ctx);
    const readsEvidence = canReadEvidence(ctx);
    const today = paperToday(now);

    const { tasks, keepers, counts } = await runInTenantContext(ctx, async (db) => {
        const tasks = await db.task.findMany({
            where: { ...paperTasksWhere(ctx.tenantId), deletedAt: null },
            select: {
                id: true,
                key: true,
                createKey: true,
                status: true,
                dueAt: true,
                completedAt: true,
                metadataJson: true,
                assigneeUserId: true,
                assignee: { select: { name: true, email: true } },
            },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            take: ROUNDS_CAP + 1,
        });
        const owners = [...new Set(tasks.filter((t) => isOpen(t.status)).flatMap((t) => (t.assigneeUserId ? [t.assigneeUserId] : [])))];
        return {
            tasks,
            keepers: await paperKeepersInTx(db, ctx.tenantId, owners),
            counts: readsEvidence ? await evidenceByTask(db, ctx.tenantId, tasks.map((t) => t.id)) : null,
        };
    });
    const truncated = tasks.length > ROUNDS_CAP;

    const papers = COMPANY_PAPERS.map(({ key: paper, group }): CompanyPaperView => {
        const own = tasks.slice(0, ROUNDS_CAP).flatMap((task) => {
            const key = parsePaperKey(task.createKey);
            return key?.paper === paper ? [{ task, round: key.round }] : [];
        });
        const rounds = own
            .map(({ task, round }): PaperRoundView => ({
                taskId: task.id,
                key: task.key,
                round,
                status: task.status,
                dueOn: task.dueAt ? dueDayOf(task.dueAt) : null,
                doneOn: isDone(task.status) && task.completedAt ? dayKeyInTz(task.completedAt, env.NOTIFICATIONS_TZ) : null,
                evidence: counts ? (counts.get(task.id) ?? 0) : null,
            }))
            .sort((a, b) => b.round - a.round);
        // Somebody may have reopened an old round beside the newer one: the one due first is the one to do.
        const open = own
            .filter(({ task }) => isOpen(task.status))
            .sort((a, b) => (a.task.dueAt?.getTime() ?? NEVER) - (b.task.dueAt?.getTime() ?? NEVER))[0]?.task;
        const note: PaperNote | null = open ? readPaperNote(open.metadataJson) : null;
        const dueOn = open?.dueAt ? dueDayOf(open.dueAt) : null;
        return {
            paper,
            group,
            state: paperStateOf(open && note ? { dueDay: dueOn, standing: note.standing } : null, today),
            standing: note?.standing ?? 'APPLIES',
            reason: note?.reason ?? null,
            belowPeople: note?.belowPeople ?? null,
            open: open ? { taskId: open.id, key: open.key, status: open.status, dueOn } : null,
            owner: open?.assigneeUserId
                ? {
                      userId: open.assigneeUserId,
                      name: open.assignee?.name || open.assignee?.email || '',
                      problem: keepers.get(open.assigneeUserId) ?? null,
                  }
                : null,
            last: rounds.filter((r) => isDone(r.status)).sort((a, b) => (b.doneOn ?? '').localeCompare(a.doneOn ?? '') || b.round - a.round)[0] ?? null,
            rounds,
        };
    });

    const running = papers.some((p) => p.open !== null);
    const count = (of: (p: CompanyPaperView) => boolean) => papers.filter(of).length;
    return {
        version: COMPANY_PAPERS_VERSION,
        review: COMPANY_PAPERS_REVIEW,
        today,
        running,
        known: papers.some((p) => p.rounds.length > 0),
        papers,
        summary: {
            overdue: count((p) => p.state === 'OVERDUE'),
            dueSoon: count((p) => p.state === 'DUE_SOON'),
            withoutOwner: count((p) => p.open !== null && (!p.owner || p.owner.problem !== null)),
            notWatched: running ? count((p) => p.state === 'NO_TASK' || p.state === 'NO_DATE') : 0,
            doneWithoutEvidence: readsEvidence ? count((p) => p.last !== null && p.last.evidence === 0) : null,
        },
        truncated,
        can: {
            start: may(() => assertCanCreateTask(ctx)) && may(() => assertCanAssignTasks(ctx)),
            change: may(() => assertCanWriteTasks(ctx)),
        },
    };
}

/**
 * Open a task for every paper of the list that has none, in one act: each with
 * this owner, a first due date and its source in the text. Run again, it opens
 * only what is missing, so a second click, or a paper added to the list later,
 * doubles nothing.
 */
export async function startCompanyPapers(ctx: RequestContext, input: StartCompanyPapersInput): Promise<{ opened: CompanyPaperKey[] }> {
    assertCanCreateTask(ctx);
    assertCanAssignTasks(ctx);
    await assertHoldsCompanyPapers(ctx);
    const wanted = input.papers ? new Set<string>(input.papers) : null;
    const today = paperToday();

    const opened = await runInTenantContext(ctx, async (db) => {
        const owner = await db.tenantMembership.findFirst({
            where: { tenantId: ctx.tenantId, userId: input.ownerUserId, status: 'ACTIVE' },
            select: REVIEWER_ELIGIBILITY_SELECT,
        });
        if (!owner || !memberCanSignOffTasks(owner)) {
            throw badRequest('Choose an active member whose role can edit tasks. Anybody else could not finish a paper.', {
                reason: 'COMPANY_PAPERS_OWNER_CANNOT_FINISH',
            });
        }
        await lockCompanyPapersInTx(db, ctx.tenantId);
        const open = await db.task.findMany({ where: openPaperTasksWhere(ctx.tenantId), select: { createKey: true }, take: ROUNDS_CAP });
        const running = new Set(open.flatMap((t) => parsePaperKey(t.createKey)?.paper ?? []));
        const last = await lastPaperRoundsInTx(db, ctx.tenantId);
        const t = await workspaceTranslator(await readWorkspaceLocale(db, ctx.tenantId), 'companyPapers');

        const made: CompanyPaperKey[] = [];
        for (const paper of COMPANY_PAPERS) {
            if (running.has(paper.key) || (wanted && !wanted.has(paper.key))) continue;
            const fromPeople = 'fromPeople' in paper ? paper.fromPeople : null;
            const excused = fromPeople !== null && input.people < fromPeople;
            const id = await openPaperRoundInTx(db, ctx, {
                paper: paper.key,
                round: (last.get(paper.key) ?? 0) + 1,
                title: t(`papers.${paper.key}.title`),
                description: [
                    t(`papers.${paper.key}.what`),
                    `${t('task.evidence')} ${t(`papers.${paper.key}.evidence`)}`,
                    `${t('task.source')} ${paper.sources.map((s) => s.act).join('; ')}`,
                    t('task.notProof'),
                ].join('\n\n'),
                dueDay: excused ? monthsAfter(today, 12) : daysAfter(today, paper.firstDueDays),
                ownerUserId: input.ownerUserId,
                note: {
                    version: COMPANY_PAPERS_VERSION,
                    standing: excused ? 'NOT_APPLICABLE' : 'APPLIES',
                    reason: null,
                    belowPeople: excused ? fromPeople : null,
                },
            });
            if (id) made.push(paper.key);
        }
        if (made.length === 0) return made;
        await logEvent(db, ctx, {
            action: 'COMPANY_PAPERS_STARTED',
            entityType: 'Tenant',
            entityId: ctx.tenantId,
            details: `Opened ${made.length} company papers`,
            detailsJson: {
                category: 'custom',
                event: 'company_papers_started',
                version: COMPANY_PAPERS_VERSION,
                papers: made,
                people: input.people,
                targetUserId: input.ownerUserId,
            },
        });
        if (input.ownerUserId !== ctx.userId) {
            await notifyPapersHandedOver(db, { tenantId: ctx.tenantId, userId: input.ownerUserId, count: made.length, requestId: ctx.requestId });
        }
        return made;
    });
    if (opened.length > 0) await bumpEntityCacheVersion(ctx, 'task');
    return { opened };
}

/**
 * Record that a paper does not apply to this company, with the reason and the
 * day to ask again, or that it does after all. Its task stays open either way:
 * a paper nobody looks at again would be one nobody notices when it starts to
 * apply.
 */
export async function setCompanyPaperStanding(ctx: RequestContext, paper: CompanyPaperKey, input: SetCompanyPaperStandingInput): Promise<void> {
    assertCanWriteTasks(ctx);
    await assertHoldsCompanyPapers(ctx);
    const today = paperToday();
    if (input.dueOn <= today || input.dueOn > monthsAfter(today, MAX_MONTHS_AHEAD)) {
        throw badRequest('Choose a day after today and at most two years away.', { reason: 'COMPANY_PAPER_DAY_OUT_OF_RANGE' });
    }
    const reason = input.standing === 'NOT_APPLICABLE' ? sanitizePlainText(input.reason).trim() : null;
    if (reason === '') throw badRequest('Say why the paper does not apply.', { reason: 'COMPANY_PAPER_REASON_REQUIRED' });

    await runInTenantContext(ctx, async (db) => {
        // The task's own row, and not the list's lock: finishing a round holds
        // the row first and asks for that lock second.
        await db.$executeRaw`SELECT 1 FROM "Task" WHERE "id" = ${input.taskId} AND "tenantId" = ${ctx.tenantId} FOR UPDATE`;
        const task = await db.task.findFirst({
            where: { ...openPaperTasksWhere(ctx.tenantId), id: input.taskId },
            select: { id: true, createKey: true, metadataJson: true, dueAt: true },
        });
        if (!task || parsePaperKey(task.createKey)?.paper !== paper) {
            // Finished, cancelled or never this paper's: the page shows an older list.
            const known = await db.task.findFirst({ where: { ...paperTasksWhere(ctx.tenantId), id: input.taskId }, select: { id: true } });
            if (!known) throw notFound('Company paper not found');
            throw new ConflictError('This paper has changed since the page was opened. Open the list again.', { reason: 'COMPANY_PAPER_CHANGED' });
        }
        const before = readPaperNote(task.metadataJson);
        const kept = task.metadataJson !== null && typeof task.metadataJson === 'object' && !Array.isArray(task.metadataJson) ? task.metadataJson : {};
        const note: PaperNote = { version: before.version || COMPANY_PAPERS_VERSION, standing: input.standing, reason, belowPeople: null };
        await db.task.update({
            where: { id: task.id },
            data: { dueAt: dueAtOf(input.dueOn), metadataJson: { ...kept, companyPaper: { ...note } } },
        });
        await logEvent(db, ctx, {
            action: 'COMPANY_PAPER_STANDING_CHANGED',
            entityType: 'Task',
            entityId: task.id,
            details: input.standing === 'APPLIES' ? 'The paper applies to the company' : 'The paper does not apply to the company',
            detailsJson: {
                category: 'custom',
                event: 'company_paper_standing_changed',
                paper,
                from: before.standing,
                to: input.standing,
                dueFrom: task.dueAt ? dueDayOf(task.dueAt) : null,
                dueTo: input.dueOn,
            },
        });
    });
    await bumpEntityCacheVersion(ctx, 'task');
}

/**
 * Take the list down: every open round is cancelled, with a reason the task
 * shows. Finished rounds and every piece of evidence stay where they are, and
 * the list can be set up again.
 */
export async function archiveCompanyPapers(ctx: RequestContext): Promise<{ cancelled: number }> {
    assertCanWriteTasks(ctx);
    await assertHoldsCompanyPapers(ctx);
    const resolution = await runInTenantContext(ctx, async (db) =>
        (await workspaceTranslator(await readWorkspaceLocale(db, ctx.tenantId), 'companyPapers'))('task.archived'),
    );
    const readOpen = async () =>
        (await runInTenantContext(ctx, (db) => db.task.findMany({ where: openPaperTasksWhere(ctx.tenantId), select: { id: true }, take: ROUNDS_CAP }))).map((row) => row.id);

    // Somebody may finish a paper, or open one, while the list comes down: a
    // round that is over refuses the whole batch, and a new one is not in it.
    // So it is read again until nothing is open.
    const cancelled = new Set<string>();
    for (let attempt = 1; ; attempt++) {
        const ids = await readOpen();
        if (ids.length === 0) break;
        try {
            await bulkSetTaskStatus(ctx, ids, 'CANCELED', resolution);
            for (const id of ids) cancelled.add(id);
        } catch (err) {
            if (attempt >= ARCHIVE_ATTEMPTS) throw err;
            continue;
        }
        if (attempt >= ARCHIVE_ATTEMPTS) break;
    }
    if (cancelled.size === 0) return { cancelled: 0 };
    await runInTenantContext(ctx, (db) =>
        logEvent(db, ctx, {
            action: 'COMPANY_PAPERS_ARCHIVED',
            entityType: 'Tenant',
            entityId: ctx.tenantId,
            details: `Archived the company papers list (${cancelled.size} open)`,
            detailsJson: { category: 'custom', event: 'company_papers_archived', cancelled: cancelled.size },
        }),
    );
    return { cancelled: cancelled.size };
}
