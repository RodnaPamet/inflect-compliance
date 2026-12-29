/**
 * Whoever cannot see a project is named in it nowhere as somebody work waits for
 * (Islestone module 8.4d; Islestone's roadmap 8.4, same licensor).
 *
 * A project that becomes private, somebody taken out of one, a guest whose access ended
 * (8.4g), an item moved into another project: people lose sight of records that name them. What they see is settled in the act
 * itself, since every read asks who is in the project; what is left is work that
 * waits for people who will never see it. {@link takeOutsidersOffItems} takes them
 * off: as assignee, in who an item waits on, in the person fields, as reviewer, as
 * watcher and as the person an agent answers to. It uses the functions of a member's
 * removal (`member-removal.ts`), so a review left without its last reviewer stays
 * open and flagged here as there, and nothing is ever completed for want of a person.
 *
 * It is one function for every way in: a move calls it in its own transaction
 * (`project-crossing.ts`); an item opened again or restored calls it, because a closed
 * or a deleted one keeps its people; and the job `pm-access-cleanup` calls it page by
 * page for a whole project.
 *
 * THE JOB KEEPS NO STATE OF ITS OWN. The act marks the project
 * (`ProjectAccessRepository.askCleanup`) in its own transaction and queues the job
 * after the commit. The job asks who is named in the project and does not see it,
 * whoever they are and however they lost it, and takes them off 25 items at a time.
 * The mark goes last and only if it is still the one the run began with. So a run
 * that stops anywhere is run again and finds what is left, one that nobody queued is
 * found by the quarter hour's sweep, and somebody put in while it runs keeps what
 * they hold from then on.
 *
 * A WRITE THAT WAS UNDER WAY as the project was closed (somebody assigned, a closed item
 * opened again) may have read it open and commit after the job has passed. So a run soon
 * after the act leaves the mark, and the next quarter hour goes through the project once
 * more: {@link SETTLED_AFTER_MS} is longer than any transaction of the module may live, an
 * import's too (`tests/unit/pm/access-cleanup-outlives-writes.test.ts`).
 *
 * It tells the workspace's rules, webhooks and watchers nothing, as a member's removal
 * tells them nothing: nobody decided anything about the work.
 */
import { logEvent } from '@/app-layer/events/audit';
import { isOpenProject, peopleWhoSee, sightOf, seesProject } from '@/app-layer/policies/pm/project-visibility';
import { ChecklistRecordRepository } from '@/app-layer/repositories/pm/ChecklistRecordRepository';
import { DelegateRepository } from '@/app-layer/repositories/pm/DelegateRepository';
import { IntakeRepository } from '@/app-layer/repositories/pm/IntakeRepository';
import { PageWatcherRepository } from '@/app-layer/repositories/pm/PageWatcherRepository';
import { PmMemberRepository } from '@/app-layer/repositories/pm/PmMemberRepository';
import { ProjectAccessRepository } from '@/app-layer/repositories/pm/ProjectAccessRepository';
import { ProjectHoldingsRepository, type ItemHolding } from '@/app-layer/repositories/pm/ProjectHoldingsRepository';
import { StatusReportRepository } from '@/app-layer/repositories/pm/StatusReportRepository';
import { WorkItemWatcherRepository } from '@/app-layer/repositories/pm/WorkItemCollabRepository';
import { WorkItemMemberRepository } from '@/app-layer/repositories/pm/WorkItemMemberRepository';
import { lockedSubset, type LockedWorkItemIds } from '@/app-layer/repositories/pm/work-item-locks';
import { WorkItemRepository } from '@/app-layer/repositories/pm/WorkItemRepository';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { logger } from '@/lib/observability/logger';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';
import { deferAfterCommit, publishAccessNotices } from '@/lib/pm/live/collector';
import type { HeldAs } from '@/lib/pm/projects/access';
import { recordPmAccessCleanup } from '@/lib/pm/projects/metrics';

import { finishBellsOfProject } from './bell-projects';
import { tellSignOffsWithoutSigner } from './bells';
import { syncCalendars } from './calendar-sync-enqueue';
import { withdrawReviewersWhoLostSight } from './work-item-review-engine';

const JOB = 'pm-access-cleanup';
/** Items one transaction of the job takes people off: each is written up to three times and audited once. */
const ITEMS_PER_PAGE = 25;
/** Items one read of the job finds. It goes through the whole project, so it is asked once for many pages. */
const ITEMS_PER_READ = 1_000;
/** People whose bells one pass goes through. */
const PEOPLE_PER_PASS = 50;
/** Page watchers one transaction takes off. */
const WATCHERS_PER_PAGE = 1_000;
/** Projects one run of the sweep tidies; the next quarter hour takes the rest. */
const PROJECTS_PER_SWEEP = 50;
/** How long after the act a run may be the last: longer than any transaction that began before it. */
export const SETTLED_AFTER_MS = 180_000;
/** People one publish of `access` notices names. */
const NOTICES_PER_PUBLISH = 1_000;

/**
 * Whether the project shuts out anybody who has a role in the module: it is private, or
 * the workspace has guests (8.4g), who see an open project no more than a private one
 * unless they are in it.
 */
async function shutsOutSomebody(db: PrismaTx, tenantId: string, projectId: string): Promise<boolean> {
    return !(await isOpenProject(db, tenantId, projectId)) || ProjectAccessRepository.anyGuest(db, tenantId);
}

/**
 * Of these people, those who do not see the project. Of a private one, somebody who is no
 * member any more is among them; an open one shuts out its workspace's guests alone.
 */
export async function outsidersAmong(db: PrismaTx, ctx: RequestContext, projectId: string, userIds: readonly string[]): Promise<Set<string>> {
    const open = await isOpenProject(db, ctx.tenantId, projectId);
    const viewers = (await PmMemberRepository.viewersAmong(db, ctx, userIds)).filter((v) => !open || v.role === 'GUEST');
    const see = await peopleWhoSee(db, ctx.tenantId, projectId, viewers);
    return new Set(viewers.flatMap((v) => (see.has(v.userId) ? [] : [v.userId])));
}

/**
 * Take off these items, which stand in the project and whose rows the caller holds,
 * everybody who does not see it. One audit entry an item, of ids alone. Answers what
 * was taken off whom. A project that shuts out nobody is asked nothing more.
 */
export async function takeOutsidersOffItems(db: PrismaTx, ctx: RequestContext, projectId: string, itemIds: LockedWorkItemIds, now: Date = new Date()): Promise<ItemHolding[]> {
    if (itemIds.length === 0 || !(await shutsOutSomebody(db, ctx.tenantId, projectId))) return [];
    const held = await ProjectHoldingsRepository.heldOn(db, ctx, itemIds);
    const outsiders = await outsidersAmong(db, ctx, projectId, held.map((h) => h.userId));
    const taken = held.filter((h) => outsiders.has(h.userId));
    if (taken.length === 0) return [];
    const who = [...outsiders];
    const itemsAs = (as: HeldAs) => lockedSubset(itemIds, [...new Set(taken.flatMap((h) => (h.as === as ? [h.workItemId] : [])))]);
    const each = async (as: HeldAs, take: (items: LockedWorkItemIds) => Promise<unknown>) => {
        const items = itemsAs(as);
        if (items.length > 0) await take(items);
    };
    // The agent's session before the assignee: a trigger would end it with the assignee and a reason that is not this one.
    await each('DELEGATE', (items) => DelegateRepository.endStartedBy(db, ctx, who, now, items));
    await each('ASSIGNEE', (items) => WorkItemMemberRepository.unassignAll(db, ctx.tenantId, who, items));
    await each('WAITING_ON', (items) => WorkItemMemberRepository.clearWaitingOnAll(db, ctx.tenantId, who, items));
    await each('PERSON_FIELD', (items) => WorkItemMemberRepository.clearPersonValues(db, ctx.tenantId, who, items));
    // After the assignee, so a step it settles reads the item as it now is.
    await each('REVIEWER', (items) => withdrawReviewersWhoLostSight(db, ctx, who, items, now));
    await each('WATCHER', (items) => WorkItemWatcherRepository.removeMany(db, ctx, items, who));
    for (const itemId of new Set(taken.map((h) => h.workItemId))) {
        // guardrail-allow: n+1 — one audit entry an item, of a page of the job or of a moved subtree.
        await logEvent(db, ctx, {
            action: 'WORK_ITEM_PEOPLE_TAKEN_OFF',
            entityType: 'WorkItem',
            entityId: itemId,
            details: 'Took people off a work item whose project they cannot see',
            detailsJson: { category: 'entity_lifecycle', entityName: 'WorkItem', operation: 'updated', changedFields: [...new Set(taken.flatMap((h) => (h.workItemId === itemId ? [FIELD_OF[h.as] ?? h.as] : [])))], summary: 'access_lost' },
            // The people, by id only (#5950).
            metadata: { projectId, reason: 'access_lost', taken: taken.flatMap((h) => (h.workItemId === itemId ? [{ as: h.as, userId: h.userId }] : [])) },
        });
    }
    syncCalendars(db, ctx, { userIds: who });
    return taken;
}

/** The item's own fields among the ways to be named on one, as the audit log names them. */
const FIELD_OF: Partial<Record<HeldAs, string>> = { ASSIGNEE: 'assigneeId', WAITING_ON: 'waitingOnUserId', PERSON_FIELD: 'customFields', WATCHER: 'watchers', REVIEWER: 'reviewers', DELEGATE: 'delegate' };

/** Of the watchers of these pages, take off those who do not see the project the pages stand in (a moved or restored tree). How many. */
export async function takeOutsidersOffPages(db: PrismaTx, ctx: RequestContext, projectId: string | null, pageIds: readonly string[]): Promise<number> {
    if (projectId === null || pageIds.length === 0 || !(await shutsOutSomebody(db, ctx.tenantId, projectId))) return 0;
    const watching = await ProjectHoldingsRepository.watchersOfPages(db, ctx, pageIds);
    const outsiders = await outsidersAmong(db, ctx, projectId, watching.map((w) => w.userId));
    return outsiders.size === 0 ? 0 : PageWatcherRepository.removeMany(db, ctx, { pageIds }, [...outsiders]);
}

// ─── After an act ───────────────────────────────────────────────────────────

/** One job an act: an id with no colon, which the queue refuses. */
const cleanupJobId = (projectId: string, at: Date): string => `${JOB}-${projectId}-${at.getTime()}`;

/**
 * Somebody loses sight of the project in this transaction: mark it for the job, and
 * queue the job once the transaction has committed. A queue that does not answer
 * undoes nothing: the quarter hour's sweep reads the mark.
 */
export async function askAccessCleanup(db: PrismaTx, ctx: Pick<RequestContext, 'tenantId'>, projectId: string, now: Date = new Date()): Promise<void> {
    await ProjectAccessRepository.askCleanup(db, ctx, projectId, now);
    deferAfterCommit(db, ctx.tenantId, async () => {
        try {
            const { enqueue } = await import('@/app-layer/jobs/queue');
            await enqueue(JOB, { tenantId: ctx.tenantId, projectId }, { jobId: cleanupJobId(projectId, now) });
        } catch (err) {
            logger.warn('the clean-up of a project could not be queued; the next quarter hour finds it', { component: JOB, err: err instanceof Error ? err : new Error(String(err)) });
        }
    });
}

/** A project comes back from Recently deleted, or something was moved into one: where it shuts out somebody, whoever lost it meanwhile is still named in it. */
export async function askCleanupIfClosed(db: PrismaTx, ctx: Pick<RequestContext, 'tenantId'>, projectId: string): Promise<void> {
    if (await shutsOutSomebody(db, ctx.tenantId, projectId)) await askAccessCleanup(db, ctx, projectId);
}

/** Once this transaction has committed, tell these people's open pages and live connections to ask again what they may see. */
export function tellSightChanged(db: PrismaTx, ctx: Pick<RequestContext, 'tenantId'>, userIds: readonly string[]): void {
    if (userIds.length === 0) return;
    deferAfterCommit(db, ctx.tenantId, async () => {
        for (let at = 0; at < userIds.length; at += NOTICES_PER_PUBLISH) await publishAccessNotices(ctx.tenantId, userIds.slice(at, at + NOTICES_PER_PUBLISH));
    });
}

/**
 * These people's role in the module changed, or was taken: an Owner who is one no
 * more loses every private project they were not put in. The projects they no longer
 * see are marked and tidied like any other (`pmAccessChangeHook`). Nothing is read
 * of a workspace with no private project but that it has none.
 */
export async function askCleanupAfterRoleChange(ctx: RequestContext, userIds: readonly string[], now: Date = new Date()): Promise<number> {
    const lost = await runInPmReadContext(ctx, async (db) => {
        const { privateIds } = await ProjectAccessRepository.accessOf(db, ctx.tenantId, []);
        if (privateIds.length === 0) return [];
        const sight = await sightOf(db, ctx.tenantId, await PmMemberRepository.viewersAmong(db, ctx, userIds), privateIds);
        return privateIds.filter((id) => [...sight.values()].some((v) => !seesProject(v, id)));
    });
    if (lost.length === 0) return 0;
    return runInPmContext(ctx, async (db) => ProjectAccessRepository.askCleanups(db, ctx, lost, now));
}

// ─── The job ────────────────────────────────────────────────────────────────

export interface AccessCleanupOutcome {
    /** Projects gone through to the end. */
    projects: number;
    /** Projects that are due again: one that failed, that somebody lost while the run was at it, or whose act is less than three minutes old. */
    left: number;
    items: number;
    bells: number;
}

/** The clean-ups that are due in one workspace, or of one project (`pm-access-cleanup`). `ctx` is the workspace's system user's. */
export async function cleanUpAfterLostSight(ctx: RequestContext, only: { projectId?: string } = {}, now: Date = new Date()): Promise<AccessCleanupOutcome> {
    const due = await runInPmReadContext(ctx, (db) => ProjectAccessRepository.cleanupsAsked(db, ctx, PROJECTS_PER_SWEEP, only.projectId));
    const outcome: AccessCleanupOutcome = { projects: 0, left: 0, items: 0, bells: 0 };
    let failed: unknown;
    for (const project of due) {
        try {
            const { items, bells, done } = await cleanUpProject(ctx, project, now);
            outcome.items += items;
            outcome.bells += bells;
            outcome[done ? 'projects' : 'left'] += 1;
        } catch (err) {
            // One project's failure is no other's; its mark stands, and the job says it failed.
            failed ??= err;
            outcome.left += 1;
        }
    }
    recordPmAccessCleanup('project', outcome.projects);
    recordPmAccessCleanup('left', outcome.left);
    recordPmAccessCleanup('item', outcome.items);
    if (failed) throw failed;
    return outcome;
}

async function cleanUpProject(ctx: RequestContext, project: { id: string; askedAt: Date }, now: Date): Promise<{ items: number; bells: number; done: boolean }> {
    const outsiders = await runInPmReadContext(ctx, async (db) => {
        // Opened again since, in a workspace with no guest: everybody sees it, and nobody is taken off anything.
        if (!(await shutsOutSomebody(db, ctx.tenantId, project.id))) return null;
        return {
            named: [...(await outsidersAmong(db, ctx, project.id, await ProjectHoldingsRepository.namedOnItemsOf(db, ctx, project.id)))],
            all: await everyOutsider(db, ctx, project.id),
        };
    });
    let items = 0;
    let bells = 0;
    if (outsiders) {
        items = outsiders.named.length > 0 ? await cleanUpItems(ctx, project.id, outsiders.named, now) : 0;
        await cleanUpTheRest(ctx, project.id);
        for (let at = 0; at < outsiders.all.length; at += PEOPLE_PER_PASS) bells += await finishBellsOfProject(ctx, project.id, outsiders.all.slice(at, at + PEOPLE_PER_PASS), now);
    }
    if (now.getTime() - project.askedAt.getTime() < SETTLED_AFTER_MS) return { items, bells, done: false };
    return { items, bells, done: await runInPmContext(ctx, (db) => ProjectAccessRepository.cleanupDone(db, ctx, project)) };
}

/** Everybody with a role in the module who does not see the project, also without a seat or deactivated (8.1d): whose bells may still speak of it. */
async function everyOutsider(db: PrismaTx, ctx: RequestContext, projectId: string): Promise<string[]> {
    const away = (await PmMemberRepository.listNamed(db, ctx)).flatMap((m) => (m.away ? [m.id] : []));
    const everybody = [
        ...(await PmMemberRepository.roster(db, ctx, null)).map(({ user, role }) => ({ userId: user.id, role })),
        ...(await PmMemberRepository.viewersAmong(db, ctx, away)),
        ...(await PmMemberRepository.guests(db, ctx)),
    ];
    const see = await peopleWhoSee(db, ctx.tenantId, projectId, everybody);
    return everybody.flatMap((v) => (see.has(v.userId) ? [] : [v.userId]));
}

async function cleanUpItems(ctx: RequestContext, projectId: string, outsiders: readonly string[], now: Date): Promise<number> {
    let taken = 0;
    for (let after: string | null = null; ; ) {
        const from: string | null = after;
        // guardrail-allow: n+1 — one bounded read of ids for many pages.
        const found: string[] = await runInPmReadContext(ctx, (db) => ProjectHoldingsRepository.itemsHeldBy(db, ctx, projectId, outsiders, { after: from }, ITEMS_PER_READ));
        for (let at = 0; at < found.length; at += ITEMS_PER_PAGE) {
            // guardrail-allow: n+1 — one bounded page of items a transaction, its people in one read.
            taken += await runInPmContext(ctx, async (db) => {
                // The project's row first, so that who sees it, and what stands in it, stays so until the page is written.
                await ProjectAccessRepository.holdForMove(db, ctx, [projectId]);
                // One that moved away since the read is another project's now, and keeps its people.
                const here = await ProjectHoldingsRepository.itemsHeldBy(db, ctx, projectId, outsiders, { among: found.slice(at, at + ITEMS_PER_PAGE) }, ITEMS_PER_PAGE);
                const off = await takeOutsidersOffItems(db, ctx, projectId, await WorkItemRepository.lockForWrite(db, ctx, here), now);
                return new Set(off.map((h) => h.workItemId)).size;
            });
        }
        if (found.length < ITEMS_PER_READ) return taken;
        after = found.at(-1)!;
    }
}

/** What people hold in a project beside its items: checklists to sign off, status reports to write, templates, its intake and its pages. */
async function cleanUpTheRest(ctx: RequestContext, projectId: string): Promise<void> {
    const pages = await runInPmReadContext(ctx, async (db) => {
        const held = await ProjectHoldingsRepository.heldBesideItems(db, ctx, projectId);
        const outsiders = await outsidersAmong(db, ctx, projectId, held.map((h) => h.userId));
        return held.flatMap((h) => (h.as === 'PAGE_WATCHER' && outsiders.has(h.userId) ? [h.userId] : []));
    });
    while (pages.length > 0) {
        // guardrail-allow: n+1 — one bounded page of watchers a transaction.
        const gone = await runInPmContext(ctx, async (db) => {
            await ProjectAccessRepository.holdForMove(db, ctx, [projectId]);
            return PageWatcherRepository.removeMany(db, ctx, { projectId }, [...(await outsidersAmong(db, ctx, projectId, pages))], WATCHERS_PER_PAGE);
        });
        if (gone < WATCHERS_PER_PAGE) break;
    }
    const unsigned = await runInPmContext(ctx, async (db) => {
        await ProjectAccessRepository.holdForMove(db, ctx, [projectId]);
        const held = await ProjectHoldingsRepository.heldBesideItems(db, ctx, projectId);
        const outsiders = await outsidersAmong(db, ctx, projectId, held.map((h) => h.userId));
        const theirs = held.filter((h) => outsiders.has(h.userId) && h.as !== 'PAGE_WATCHER');
        if (theirs.length === 0) return 0;
        const who = [...new Set(theirs.map((h) => h.userId))];
        // In the order a member's removal holds them (`member-removal.ts`), its sign-offs last.
        const reports = (await StatusReportRepository.clearOwner(db, ctx, who, projectId)).length;
        const templates = await WorkItemMemberRepository.clearTemplateAssignee(db, ctx.tenantId, who, projectId);
        const signers = (await ChecklistRecordRepository.clearSignerOf(db, ctx, who, projectId)).length;
        const intake = await IntakeRepository.removeNotifyMembers(db, ctx, projectId, who);
        await logEvent(db, ctx, {
            action: 'PROJECT_PEOPLE_TAKEN_OFF',
            entityType: 'Project',
            entityId: projectId,
            details: 'Took people who cannot see the project off its checklists, status reports, item templates and intake',
            detailsJson: { category: 'entity_lifecycle', entityName: 'Project', operation: 'updated', summary: 'access_lost' },
            // The people, by id only (#5950).
            metadata: { reason: 'access_lost', userIds: who, signers, reports, templates, intake },
        });
        return signers;
    });
    // As after a member's removal: whoever may name another signer hears it, once a sign-off.
    if (unsigned > 0) await runInPmContext(ctx, async (db) => void (await tellSignOffsWithoutSigner(db, ctx)));
}
