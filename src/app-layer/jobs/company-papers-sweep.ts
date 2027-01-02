/**
 * The daily look at every company papers list (Inflect Business P38).
 *
 * 1. A paper with nobody to look after it gets the workspace's longest-standing
 *    Owner. Ending a membership already moves that person's papers in the same
 *    transaction (`handOverLeaversPapersInTx`); this finds what reached nobody
 *    another way: an assignment cleared by hand, an account erased, a
 *    membership that ended before this existed.
 * 2. A paper past its day rings its owner and the workspace's Owners: the day
 *    after, a week after, then every 30 days, until it is done. The task
 *    engine's own reminders stop on the day itself.
 * 3. A paper of a running list with no open task, or with no date, would never
 *    be late. The Owners are told which number of papers nothing watches.
 *
 * It closes, cancels and judges nothing.
 *
 *   - tenantId provided → that workspace alone.
 *   - tenantId omitted  → every live workspace.
 */
import type { PrismaClient } from '@prisma/client';

import { runWithAuditContext } from '@/lib/audit-context';
import { bumpEntityCacheVersion } from '@/lib/cache/list-cache';
import { COMPANY_PAPER_KEYS } from '@/lib/company-papers/catalogue';
import { PAPER_KEY_PREFIX, daysBetween, dueDayOf, overdueStep, parsePaperKey } from '@/lib/company-papers/standing';
import type { PrismaTx } from '@/lib/db-context';
import { logger } from '@/lib/observability/logger';
import { CONFINED_ROLES } from '@/lib/roles';
import { buildSystemContext } from '../context-system';
import { TERMINAL_TASK_STATUSES } from '../domain/task-status';
import { notifyPaperOverdue, notifyPapersNotWatched } from '../notifications/company-papers';
import { dayKeyInTz } from '../notifications/task-due';
import { handOverPapersInTx } from '../usecases/company-papers-tasks';
import { REVIEWER_ELIGIBILITY_SELECT, memberCanSignOffTasks } from '../usecases/task-reviewer-eligibility';

export interface CompanyPapersSweepOptions {
    tenantId?: string;
    /** Test seam. */
    now?: Date;
    /** IANA zone the calendar days are counted in. */
    tz?: string;
}

export interface CompanyPapersSweepResult {
    /** Open papers read. */
    scanned: number;
    /** Papers given to an Owner because nobody here looked after them. */
    handedOver: number;
    overdue: number;
    /** Overdue bells written; a repeat on the same step writes none. */
    notified: number;
    /** Workspaces that failed; the others went on. */
    failed: number;
}

/** Workspaces read at a time. */
const TENANT_PAGE = 200;
/** Open papers read in one workspace: one a paper, and rarely a reopened one. */
const PAPERS_PER_TENANT = 200;
/** Owners told of an overdue paper, those longest in the workspace first. */
const OWNERS_TOLD = 20;

const openPapers = {
    deletedAt: null,
    createKey: { startsWith: PAPER_KEY_PREFIX },
    status: { notIn: [...TERMINAL_TASK_STATUSES] },
};

export async function runCompanyPapersSweep(db: PrismaClient, options: CompanyPapersSweepOptions = {}): Promise<CompanyPapersSweepResult> {
    const today = dayKeyInTz(options.now ?? new Date(), options.tz ?? 'UTC');
    const result: CompanyPapersSweepResult = { scanned: 0, handedOver: 0, overdue: 0, notified: 0, failed: 0 };

    let after: string | undefined;
    for (;;) {
        const tenants = await readWorkspaces(db, options.tenantId, after);
        for (const tenant of tenants) {
            try {
                await sweepWorkspace(db, tenant, today, result);
            } catch (err) {
                result.failed++;
                logger.error('company papers sweep failed for a workspace', {
                    component: 'company-papers-sweep',
                    tenantId: tenant.id,
                    error: err instanceof Error ? err.name : 'unknown',
                });
            }
        }
        if (tenants.length < TENANT_PAGE) break;
        after = tenants[tenants.length - 1].id;
    }
    logger.info('company papers sweep finished', { component: 'company-papers-sweep', ...result });
    // One workspace never holds back the rest, and a failed one is never a clean run.
    if (result.failed > 0) throw new Error(`company papers sweep failed for ${result.failed} workspace(s)`);
    return result;
}

/** The next page of live workspaces with an open paper. */
function readWorkspaces(db: PrismaClient, tenantId: string | undefined, after: string | undefined) {
    return db.tenant.findMany({
        where: { deletedAt: null, ...(tenantId ? { id: tenantId } : {}), tasks: { some: { ...openPapers, sourceModule: null } } },
        select: { id: true, slug: true },
        orderBy: { id: 'asc' },
        take: TENANT_PAGE,
        ...(after ? { cursor: { id: after }, skip: 1 } : {}),
    });
}

async function sweepWorkspace(db: PrismaClient, tenant: { id: string; slug: string }, today: string, result: CompanyPapersSweepResult): Promise<void> {
    const ctx = buildSystemContext({ tenantId: tenant.id, tenantSlug: tenant.slug, job: 'company-papers-sweep' });
    const read = () =>
        db.task.findMany({
            // A company paper is never a module's task, and this reads through the owning client.
            where: { tenantId: tenant.id, sourceModule: null, ...openPapers },
            select: { id: true, key: true, title: true, createKey: true, dueAt: true, assigneeUserId: true },
            orderBy: { id: 'asc' },
            take: PAPERS_PER_TENANT,
        });
    let papers = (await read()).filter((p) => parsePaperKey(p.createKey) !== null);
    result.scanned += papers.length;

    const keepers = [...new Set(papers.flatMap((p) => (p.assigneeUserId ? [p.assigneeUserId] : [])))];
    const roster = await db.tenantMembership.findMany({
        where: {
            tenantId: tenant.id,
            status: 'ACTIVE',
            role: { notIn: [...CONFINED_ROLES] },
            OR: [{ userId: { in: keepers } }, { role: 'OWNER' }],
        },
        select: { userId: true, ...REVIEWER_ELIGIBILITY_SELECT },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take: keepers.length + 500,
    });
    const members = roster.filter(memberCanSignOffTasks);
    const here = new Set(members.map((m) => m.userId));
    const lost = papers.filter((p) => !p.assigneeUserId || !here.has(p.assigneeUserId));
    if (lost.length > 0) {
        const moved = await runWithAuditContext({ tenantId: tenant.id, requestId: ctx.requestId, source: 'job' }, () =>
            db.$transaction((tx) => handOverPapersInTx(tx as PrismaTx, ctx, lost, 'NO_OWNER')),
        );
        result.handedOver += moved;
        if (moved > 0) {
            await bumpEntityCacheVersion(ctx, 'task');
            papers = (await read()).filter((p) => parsePaperKey(p.createKey) !== null);
        }
    }

    const owners = members.filter((m) => m.role === 'OWNER').slice(0, OWNERS_TOLD).map((m) => m.userId);
    const watched = new Set(papers.flatMap((p) => (p.dueAt ? [parsePaperKey(p.createKey)!.paper] : [])));
    const unwatched = COMPANY_PAPER_KEYS.filter((key) => !watched.has(key));
    // None open at all is a list somebody took down, which is theirs to do.
    if (papers.length > 0 && unwatched.length > 0) {
        result.notified += await runWithAuditContext({ tenantId: tenant.id, requestId: ctx.requestId, source: 'job' }, () =>
            notifyPapersNotWatched(db, { tenantId: tenant.id, tenantSlug: tenant.slug, papers: unwatched, today }, owners),
        );
    }
    for (const paper of papers) {
        if (!paper.dueAt) continue;
        const dueDay = dueDayOf(paper.dueAt);
        const step = overdueStep(daysBetween(dueDay, today));
        if (step === null) continue;
        result.overdue++;
        const told = new Set([...(paper.assigneeUserId && here.has(paper.assigneeUserId) ? [paper.assigneeUserId] : []), ...owners]);
        result.notified += await runWithAuditContext({ tenantId: tenant.id, requestId: ctx.requestId, source: 'job' }, () =>
            notifyPaperOverdue(
                db,
                { tenantId: tenant.id, tenantSlug: tenant.slug, taskId: paper.id, title: paper.title, key: paper.key, dueDay, step },
                [...told],
            ),
        );
    }
}
