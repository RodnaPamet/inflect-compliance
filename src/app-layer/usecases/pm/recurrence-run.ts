/**
 * The PM module's repeats, made by the nightly job (Islestone module A7d;
 * Islestone's `usecases/recurrence-run.ts`, sub-phase 2.5d, same licensor;
 * its owner decisions 68 to 70), without the goal and the estimate, which
 * arrive with their areas; whom a copy waits on since A10a, and the copy's
 * field set since A10b.
 *
 * For each running rule whose next occurrence is due within its lead days:
 *
 *   1. Re-resolve the rule's owner (`resolveMemberContext`). No longer an
 *      active member: the rule goes on hold (`OWNER_NOT_ACTIVE`). No
 *      `pm_work_items.create`, or the item's project out of their sight: on
 *      hold (`OWNER_NOT_PERMITTED`). Never a fallback to the system user.
 *      Where a seat is all they lack (8.1d), nothing is written: the rule
 *      waits, each night asks again, and the first one after they have a seat
 *      makes the copy. Their seat may be back tomorrow, and a hold would then
 *      stand until somebody came by and resumed it. The item's page says that
 *      it waits (`RecurrenceData.ownerWithoutSeat`).
 *   2. As the owner, in ONE transaction inside the workspace's graph queue
 *      (the copy may bring sub-items, which are parent links): read the
 *      source (deleted: on hold `SOURCE_DELETED`; archived project:
 *      `PROJECT_ARCHIVED`; archived type: `SOURCE_TYPE_ARCHIVED`, #6903),
 *      plan the run (`planDue`: only the latest due occurrence, the others
 *      counted), claim the stamped date (a conditional update: a second or
 *      concurrent run changes nothing; the occurrence unique is the
 *      backstop), and make the copy through the request's own create
 *      (`createWorkItemInTx`), projected by `templateToCreateInput`, the one
 *      projection from a source to a new item.
 *
 * A copy its type's field set refuses (a required field the source leaves
 * empty) puts the rule on hold (`FIELD_SET_UNMET`; the claim rolled back with
 * the copy, so a resume makes that occurrence). A value of a field the type
 * hides is left out of the copy and named.
 *
 * A hold is written as the workspace system user, naming the owner and the
 * reason; a departed person is never named as the actor.
 */
import type { RecurrenceHold } from '@prisma/client';

import { resolveMemberContext } from '@/app-layer/context-system';
import { addDays, dayKey, daysBetween } from '@/app-layer/domain/pm/cycle';
import { numberOf, planDue, RECURRENCE_LIMITS } from '@/app-layer/domain/pm/recurrence';
import { templateToCreateInput, type TemplateItemSource } from '@/app-layer/domain/pm/work-item-template';
import { isClosedCategory } from '@/app-layer/domain/pm/workflow-state';
import { logEvent } from '@/app-layer/events/audit';
import { mayReadGoals } from '@/app-layer/policies/pm/goal';
import { visibleProjects } from '@/app-layer/policies/pm/project-visibility';
import { mayCreateWorkItem } from '@/app-layer/policies/pm/work-item';
import { FirmRepository } from '@/app-layer/repositories/pm/FirmRepository';
import { GoalRepository } from '@/app-layer/repositories/pm/GoalRepository';
import { PmMemberRepository } from '@/app-layer/repositories/pm/PmMemberRepository';
import { RecurrenceRepository, type RecurrenceRow } from '@/app-layer/repositories/pm/RecurrenceRepository';
import { TeamRepository } from '@/app-layer/repositories/pm/TeamRepository';
import { WorkItemRepository } from '@/app-layer/repositories/pm/WorkItemRepository';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { logger } from '@/lib/observability/logger';
import { todayClock } from '@/lib/pm/clock';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';
import { TEMPLATE_LIMITS } from '@/lib/pm/work-items/templates';

import { cycleTimeZone, dayIn } from './cycle';
import { itemTextFromStored } from './item-text';
import { isFieldSetRefusal } from './field-set';
import { ruleOf } from './recurrence';
import { againWithoutWhoLeft, createWorkItemInTx, type CreatedWorkItemDto } from './work-item';
import { inWorkItemGraphQueue } from './work-item-graph-queue';
import { toWorkItemDto } from './work-item-shared';
import { peopleNamedBy, templateUseContextInTx } from './work-item-template';

export interface RecurrenceRunResult {
    rules: number;
    created: number;
    held: number;
    raced: number;
    /** Due, and left for a later night: the owner has no seat now. */
    waiting: number;
    skippedOccurrences: number;
    failed: number;
}

type RuleOutcome = { kind: 'created'; item: CreatedWorkItemDto; skipped: number } | { kind: 'hold'; reason: RecurrenceHold } | { kind: 'waits' } | { kind: 'none' };

/** A copy and its sub-items (up to 50) are made in the claim's transaction. */
const OCCURRENCE_TX_TIMEOUT_MS = 20_000;

async function holdRule(sys: RequestContext, rule: RecurrenceRow, reason: RecurrenceHold): Promise<boolean> {
    return runInPmContext(sys, async (db) => {
        if ((await RecurrenceRepository.hold(db, sys, rule.id, rule.nextOccurrenceOn, reason, new Date())) === 0) return false;
        await logEvent(db, sys, {
            action: 'RECURRENCE_HELD',
            entityType: 'WorkItemRecurrence',
            entityId: rule.id,
            details: `Put a repeat on hold: ${reason}`,
            detailsJson: { category: 'entity_lifecycle', entityName: 'WorkItemRecurrence', operation: 'updated', summary: 'RECURRENCE_HELD' },
            metadata: { sourceWorkItemId: rule.sourceWorkItemId, reason, ownerUserId: rule.ownerUserId },
        });
        return true;
    });
}

/** Whether a new item of the team starts in a closed state (the team's default). */
async function startsClosed(db: PrismaTx, ctx: RequestContext, teamId: string): Promise<boolean> {
    const state = await TeamRepository.defaultState(db, ctx, teamId);
    return state !== null && isClosedCategory(state.category);
}

/**
 * The source's own goal as the copy's owner finds it now (A16b; Islestone's
 * decision 211): live, archived, unreadable to them, or (absent) deleted.
 * `templateToCreateInput` skips any but a live one, named.
 */
async function goalStatesFor(db: PrismaTx, owner: RequestContext, goalId: string | null): Promise<ReadonlyMap<string, 'live' | 'archived' | 'unreadable'>> {
    if (!goalId) return new Map();
    if (!mayReadGoals(owner)) return new Map([[goalId, 'unreadable']]);
    const [goal] = await GoalRepository.getManyLite(db, owner, [goalId]);
    if (!goal || goal.deletedAt) return new Map();
    return new Map([[goalId, goal.archivedAt ? 'archived' : 'live']]);
}

/** As the owner, in one transaction: check the source, plan, claim, and make the copy. */
async function makeOccurrenceInTx(db: PrismaTx, owner: RequestContext, rule: RecurrenceRow, today: Date): Promise<RuleOutcome> {
    const v = await visibleProjects(owner, db);
    const found = await WorkItemRepository.recurrenceSource(db, owner, v, rule.sourceWorkItemId);
    if (!found) return { kind: 'hold', reason: 'OWNER_NOT_PERMITTED' };
    if (found.deletedAt) return { kind: 'hold', reason: 'SOURCE_DELETED' };
    if (found.project.archivedAt) return { kind: 'hold', reason: 'PROJECT_ARCHIVED' };
    // The copy takes its source's type, and the create refuses an archived one.
    if (found.type.archivedAt) return { kind: 'hold', reason: 'SOURCE_TYPE_ARCHIVED' };

    const domainRule = ruleOf(rule);
    const stamped = rule.nextOccurrenceOn!;
    const number = numberOf(domainRule, stamped);
    if (number === null) return { kind: 'none' };
    const plan = planDue(domainRule, { on: stamped, number }, today, rule.leadDays);
    if (!plan) return { kind: 'none' };
    const claimed = await RecurrenceRepository.claim(db, owner, rule.id, stamped, {
        nextOccurrenceOn: plan.following?.on ?? null,
        ended: plan.following === null,
        at: new Date(),
    });
    if (claimed === 0) return { kind: 'none' };
    // Made already (before a hold and a resume): the claim moved the rule on; make nothing.
    if (await WorkItemRepository.occurrenceExists(db, owner, rule.id, plan.make.on)) return { kind: 'none' };

    // The source as it is now, projected like a template (decision 69).
    const sourceRow = (await WorkItemRepository.getById(db, owner, v, found.id))!;
    const source = toWorkItemDto(sourceRow);
    const subRows = await WorkItemRepository.listSubItems(db, owner, v, found.id, { limit: TEMPLATE_LIMITS.subItems });
    const outside = await WorkItemRepository.outsideAmong(db, owner, subRows.map((s) => s.id));
    const itemSource: TemplateItemSource = {
        templateId: null,
        title: source.title,
        // The source's document: a repeat copies it; its mention nodes are recorded nowhere.
        description: itemTextFromStored(sourceRow.description, sourceRow.descriptionJson),
        typeId: source.typeId,
        priority: source.priority,
        labelIds: source.labelIds,
        assigneeId: source.assigneeId,
        dueInDays: null,
        // The estimate (A19a; Islestone's decision 258): the copy keeps the one the team counts now.
        estimatePoints: source.estimatePoints,
        estimateMinutes: source.estimateMinutes,
        milestoneId: source.milestoneId,
        goalId: source.goalId,
        customFields: source.customFields ?? {},
        subItems: subRows.slice(0, TEMPLATE_LIMITS.subItems).map((s) => ({ title: s.title, fromOutside: outside.has(s.id) })),
    };
    const occurrenceOn = dayKey(plan.make.on);
    const useContext = await templateUseContextInTx(db, owner, { id: found.projectId, teamId: found.teamId }, peopleNamedBy(itemSource));
    const projected = templateToCreateInput(itemSource, { dueDate: occurrenceOn }, { ...useContext, goalStates: await goalStatesFor(db, owner, source.goalId) });
    // A start date keeps its distance from the due date. A source whose start
    // is after its due date gives the copy no start, so the copy is never
    // refused as START_AFTER_DUE; it is named in `skipped`.
    const lead = source.startDate && source.dueDate ? daysBetween(new Date(`${source.startDate}T00:00:00Z`), new Date(`${source.dueDate}T00:00:00Z`)) : null;
    const startDate = lead !== null && lead >= 0 ? dayKey(addDays(plan.make.on, -lead)) : null;
    // The copy takes whom its source waits on (A10a; owner decision 106) while
    // that person is an active member and the copy starts open (a team's
    // default state may be a closed one, which waits on nobody); otherwise
    // nobody, named in `skipped`.
    const waiting = source.waitingOnUserId;
    const waitingActive = waiting ? (await PmMemberRepository.activeUserIds(db, owner, found.projectId, [waiting])).has(waiting) && !(await startsClosed(db, owner, found.teamId)) : false;
    // Or the firm (8.4h), while it is not retired.
    const firm = source.waitingOnFirm?.id;
    const firmOffered = firm ? (await FirmRepository.holdOffered(db, owner, firm)) !== null && !(await startsClosed(db, owner, found.teamId)) : false;
    const skipped = [...projected.skipped, ...(waiting && !waitingActive ? [`waitingOn:${waiting}`] : []), ...(firm && !firmOffered ? [`waitingOnFirm:${firm}`] : []), ...(lead !== null && lead < 0 ? ['startDate:afterDue'] : [])];
    const item = await createWorkItemInTx(
        db,
        owner,
        {
            projectId: found.projectId,
            typeId: projected.typeId ?? source.typeId,
            title: projected.title,
            description: projected.description,
            priority: projected.priority,
            labelIds: projected.labelIds,
            assigneeId: projected.assigneeId,
            dueDate: projected.dueDate,
            startDate,
            milestoneId: projected.milestoneId,
            goalId: projected.goalId,
            estimatePoints: projected.estimatePoints,
            estimateMinutes: projected.estimateMinutes,
            waitingOnUserId: waitingActive ? waiting : null,
            waitingOnFirmId: firmOffered ? firm : null,
            customFields: projected.customFields,
        },
        {
            projected: 'all',
            recurrence: { recurrenceId: rule.id, occurrenceOn },
            subItems: projected.subItems,
            fromOutside: found.fromOutside,
            metadata: {
                recurrenceId: rule.id,
                occurrenceOn,
                ...(skipped.length ? { skipped } : {}),
                ...(plan.skipped ? { skippedOccurrences: plan.skipped } : {}),
            },
        },
    );
    if (plan.following === null) {
        await logEvent(db, owner, {
            action: 'RECURRENCE_ENDED',
            entityType: 'WorkItemRecurrence',
            entityId: rule.id,
            details: `A repeat made its last occurrence (${occurrenceOn})`,
            detailsJson: { category: 'entity_lifecycle', entityName: 'WorkItemRecurrence', operation: 'updated', summary: 'RECURRENCE_ENDED' },
            metadata: { sourceWorkItemId: rule.sourceWorkItemId, occurrenceOn },
        });
    }
    return { kind: 'created', item, skipped: plan.skipped };
}

/** One rule, end to end: resolve the owner, then make the occurrence or hold the rule. */
export async function runRecurrenceRule(sys: RequestContext, rule: RecurrenceRow, today: Date): Promise<RuleOutcome> {
    const owner = await resolveMemberContext({ tenantId: sys.tenantId, userId: rule.ownerUserId, job: 'pm-work-item-recurrence', discriminator: rule.id });
    let outcome: RuleOutcome;
    if (!owner) outcome = { kind: 'hold', reason: 'OWNER_NOT_ACTIVE' };
    else if (!mayCreateWorkItem(owner)) {
        const waits = await runInPmReadContext(sys, async (db) => (await PmMemberRepository.lackOnlyASeat(db, sys, [rule.ownerUserId])).size > 0);
        outcome = waits ? { kind: 'waits' } : { kind: 'hold', reason: 'OWNER_NOT_PERMITTED' };
    }
    else {
        try {
            outcome = await againWithoutWhoLeft(() =>
                inWorkItemGraphQueue(owner.tenantId, () =>
                    runInPmContext(owner, (db) => makeOccurrenceInTx(db, owner, rule, today), { timeout: OCCURRENCE_TX_TIMEOUT_MS }),
                ),
            );
        } catch (err) {
            // A copy that would break its type's field set holds the repeat
            // with its reason (Islestone's decision 111) instead of failing
            // every night.
            if (!isFieldSetRefusal(err)) throw err;
            outcome = { kind: 'hold', reason: 'FIELD_SET_UNMET' };
        }
    }
    if (outcome.kind === 'hold') await holdRule(sys, rule, outcome.reason);
    return outcome;
}

/** Every due rule of one workspace; `sys` is its system user, which only reads and holds. */
export async function runWorkspaceRecurrences(sys: RequestContext, today: Date): Promise<RecurrenceRunResult> {
    const result: RecurrenceRunResult = { rules: 0, created: 0, held: 0, raced: 0, waiting: 0, skippedOccurrences: 0, failed: 0 };
    const horizon = addDays(today, RECURRENCE_LIMITS.leadDays.max);
    const rules = await runInPmReadContext(sys, (db) => RecurrenceRepository.due(db, sys, horizon));
    for (const rule of rules) {
        if (addDays(rule.nextOccurrenceOn!, -rule.leadDays).getTime() > today.getTime()) continue;
        result.rules += 1;
        let outcome: RuleOutcome;
        try {
            // guardrail-allow: n+1 — one transaction per rule, as its own owner, so one rule's failure leaves the others' copies committed.
            outcome = await runRecurrenceRule(sys, rule, today);
        } catch (err) {
            // The claim rolled back with the copy: the next run tries again.
            result.failed += 1;
            logger.error('pm: a repeat could not make its occurrence', {
                component: 'jobs',
                tenantId: sys.tenantId,
                recurrenceId: rule.id,
                error: err instanceof Error ? err.message : String(err),
            });
            continue;
        }
        if (outcome.kind === 'created') {
            result.created += 1;
            result.skippedOccurrences += outcome.skipped;
        } else if (outcome.kind === 'hold') result.held += 1;
        else if (outcome.kind === 'waits') result.waiting += 1;
        else result.raced += 1;
    }
    return result;
}

/** The nightly run for one workspace (`pm-work-item-recurrence`). "Today" is the date in `NOTIFICATIONS_TZ` at `now`. */
export async function repeatWorkspaceItems(ctx: RequestContext, now: Date = new Date()): Promise<RecurrenceRunResult> {
    const tz = cycleTimeZone();
    const result = await runWorkspaceRecurrences(ctx, dayIn(todayClock(tz, now), tz));
    logger.info('pm: repeats finished', { component: 'jobs', tenantId: ctx.tenantId, ...result });
    return result;
}
