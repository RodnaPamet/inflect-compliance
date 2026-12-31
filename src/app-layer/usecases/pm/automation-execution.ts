/**
 * The run ledger as people read it, and what they do with a run (Islestone
 * module A35d; Islestone's `usecases/automation-execution.ts`, sub-phases 5.1a
 * and 5.1b, same licensor; its owner decision 623).
 *
 *   - whoever reads automations reads the executions of the rules and about the
 *     projects they see (8.4b): ids, codes and counts, and the refusing usecase's
 *     own sentence;
 *   - who manages them cancels one that has not ended. A running action is not
 *     interrupted: what it wrote stays, and its result is not recorded;
 *   - "Run again" takes an earlier execution's event, "Run now" a work item, for
 *     one rule that is on. The new execution names the person, is written here
 *     and run by a job; the rule's project, conditions, limits and keys apply as
 *     to any other. "Run now" sets the trigger's filter aside: it is about the
 *     event, and there is none;
 *   - "Test" answers what a rule would do and writes nothing. The filter is
 *     judged on an earlier event, the conditions on an item, read as the person
 *     asking, never as the rule.
 */
import { randomUUID } from 'crypto';

import { logEvent } from '@/app-layer/events/audit';
import { withoutUnseen } from '@/app-layer/domain/pm/unseen-projects';
import { formatKey } from '@/app-layer/domain/pm/work-item-key';
import { assertCanManageAutomations, assertCanReadAutomations } from '@/app-layer/policies/pm/automation';
import { isOpenProject, unseenProjects, visibleProjects } from '@/app-layer/policies/pm/project-visibility';
import { AutomationExecutionRepository, EXECUTION_ORDER, type LoggedExecution } from '@/app-layer/repositories/pm/AutomationExecutionRepository';
import { AutomationRuleRepository, type RuleRow } from '@/app-layer/repositories/pm/AutomationRuleRepository';
import { WorkItemRepository } from '@/app-layer/repositories/pm/WorkItemRepository';
import type { AutomationExecutionListQuery, DryRunAutomationRuleInput, RetriggerAutomationRuleInput } from '@/app-layer/schemas/pm/automation.schemas';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { AUTOMATION_EVENTS, isKnownAutomationEvent } from '@/lib/pm/automation/events';
import { matchesFilter } from '@/lib/pm/automation/filters';
import type { AutomationDryRunData, AutomationDryRunReason, AutomationExecutionData, AutomationExecutionPage } from '@/lib/pm/automation/types';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';
import { computeKeysetPage, decodeCursor, InvalidCursorError } from '@/lib/pm/pagination';

import { conditionsOf, itemMeetsConditions } from './automation-conditions';
import { executionRowOf, runEventOf, type RunEvent } from './automation-engine';
import { enqueueExecutionByHand } from './automation-enqueue';
import { holdsPmKey } from './policy';

const PAGE = 50;

/** One execution as this reader sees it: a project they do not see is not named, not even as the one an item was moved from. */
function toExecutionData(row: LoggedExecution, unseen: ReadonlySet<string>): AutomationExecutionData {
    const { rule, outcomeJson, payloadJson, startedAt, finishedAt, createdAt, ...rest } = row;
    return {
        ...rest,
        ruleName: rule.name,
        outcome: withoutUnseen(outcomeJson, unseen),
        payload: withoutUnseen(payloadJson, unseen),
        startedAt: startedAt?.toISOString() ?? null,
        finishedAt: finishedAt?.toISOString() ?? null,
        createdAt: createdAt.toISOString(),
    };
}

/** The executions of the workspace, of one rule or of one cascade, the newest first. */
export async function listAutomationExecutions(ctx: RequestContext, query: AutomationExecutionListQuery = {}): Promise<AutomationExecutionPage> {
    await assertCanReadAutomations(ctx, query.ruleId);
    const { limit = PAGE, cursor, ...filters } = query;
    let after;
    try {
        after = cursor === undefined ? undefined : decodeCursor(cursor, EXECUTION_ORDER);
    } catch (err) {
        if (err instanceof InvalidCursorError) throw badRequest('Invalid cursor');
        throw err;
    }
    return runInPmReadContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        const { items, pageInfo } = computeKeysetPage(await AutomationExecutionRepository.page(db, ctx, v, filters, after, limit + 1), limit, EXECUTION_ORDER);
        const unseen = await unseenProjects(ctx, db, v);
        return { items: items.map((row) => toExecutionData(row, unseen)), pageInfo: { hasNextPage: pageInfo.hasNextPage, nextCursor: pageInfo.nextCursor ?? null } };
    });
}

export async function getAutomationExecution(ctx: RequestContext, id: string): Promise<AutomationExecutionData> {
    await assertCanReadAutomations(ctx, id);
    return runInPmReadContext(ctx, (db) => executionAsRead(db, ctx, id));
}

async function executionAsRead(db: PrismaTx, ctx: RequestContext, id: string): Promise<AutomationExecutionData> {
    return toExecutionData(await loggedExecution(db, ctx, id), await unseenProjects(ctx, db, await visibleProjects(ctx, db)));
}

async function loggedExecution(db: PrismaTx, ctx: RequestContext, id: string, ruleId?: string): Promise<LoggedExecution> {
    const row = await AutomationExecutionRepository.logged(db, ctx, await visibleProjects(ctx, db), id);
    if (!row || (ruleId !== undefined && row.ruleId !== ruleId)) throw notFound('Automation execution not found');
    return row;
}

export async function cancelAutomationExecution(ctx: RequestContext, id: string, now: Date = new Date()): Promise<AutomationExecutionData> {
    await assertCanManageAutomations(ctx, id);
    return runInPmContext(ctx, async (db) => {
        const before = await loggedExecution(db, ctx, id);
        if (!(await AutomationExecutionRepository.cancel(db, ctx, id, now))) throw new ConflictError('The execution has ended.', { reason: 'EXECUTION_FINISHED', status: before.status });
        await logEvent(db, ctx, {
            action: 'AUTOMATION_EXECUTION_CANCELLED',
            entityType: 'PmAutomationExecution',
            entityId: id,
            details: 'An automation execution was cancelled',
            detailsJson: { category: 'status_change', entityName: 'PmAutomationExecution', fromStatus: before.status, toStatus: 'CANCELLED' },
            metadata: { ruleId: before.ruleId },
        });
        return executionAsRead(db, ctx, id);
    });
}

async function liveRule(db: PrismaTx, ctx: RequestContext, ruleId: string): Promise<RuleRow> {
    const rule = await AutomationRuleRepository.visibleRow(db, ctx, await visibleProjects(ctx, db), ruleId);
    if (!rule || rule.deletedAt) throw notFound('Automation rule not found');
    return rule;
}

/** Is the rule's trigger about a work item itself, so that a person may name one? */
const runsOnItem = (triggerEvent: string) => isKnownAutomationEvent(triggerEvent) && AUTOMATION_EVENTS[triggerEvent].entityType === 'WorkItem';

/** Does the rule hear this event now: its trigger, its project and its filter? */
const hears = (rule: RuleRow, event: RunEvent) => rule.triggerEvent === event.event && (!rule.projectId || rule.projectId === event.projectId) && matchesFilter(event.data, rule.triggerFilterJson);

/** A rule of the whole workspace does not run on a private project's records (8.4b): its other readers may not see them. */
const reaches = async (db: PrismaTx, ctx: RequestContext, rule: RuleRow, projectId: string | null) => rule.projectId !== null || (await isOpenProject(db, ctx.tenantId, projectId));

/** The event "Run again" repeats: the rule must still hear it. */
async function eventAgain(db: PrismaTx, ctx: RequestContext, rule: RuleRow, executionId: string): Promise<RunEvent> {
    const event = runEventOf((await loggedExecution(db, ctx, executionId, rule.id)).payloadJson);
    if (!hears(rule, event) || !(await reaches(db, ctx, rule, event.projectId))) throw new ConflictError('The rule has changed and no longer listens to that event.', { reason: 'EVENT_NOT_HEARD' });
    return event;
}

/** The event "Run now" makes of a work item the person reads. */
async function eventOfItem(db: PrismaTx, ctx: RequestContext, rule: RuleRow, workItemId: string, now: Date): Promise<RunEvent> {
    if (!runsOnItem(rule.triggerEvent)) throw badRequest("This rule's trigger is not about a work item, so it cannot be run on one.", { reason: 'RUN_NOW_NEEDS_ITEM_TRIGGER' });
    const item = holdsPmKey(ctx, 'pm_work_items', 'view') ? await WorkItemRepository.findVisible(db, ctx, await visibleProjects(ctx, db), workItemId) : null;
    if (!item) throw notFound('Work item not found');
    if (rule.projectId && rule.projectId !== item.projectId) throw badRequest('The rule belongs to another project.', { reason: 'OUT_OF_SCOPE' });
    if (!(await reaches(db, ctx, rule, item.projectId))) throw badRequest('A rule of the whole workspace does not run in a private project. Make a rule of that project.', { reason: 'OUT_OF_SCOPE' });
    const { projectId, teamId, version } = item;
    return { event: rule.triggerEvent, entityType: 'WorkItem', entityId: item.id, projectId, actorUserId: ctx.userId, actorType: 'USER', at: now.toISOString(), data: { projectId, teamId, version } };
}

/** "Run again" and "Run now": a new execution of this one rule, naming the person. */
export async function runAutomationRuleByHand(ctx: RequestContext, ruleId: string, input: RetriggerAutomationRuleInput, now: Date = new Date()): Promise<{ executionId: string }> {
    await assertCanManageAutomations(ctx, ruleId);
    const executionId = await runInPmContext(ctx, async (db) => {
        const rule = await liveRule(db, ctx, ruleId);
        if (rule.status !== 'ENABLED' || rule.heldAt) throw new ConflictError('Turn the rule on before running it.', { reason: 'RULE_NOT_ON' });
        const event = 'executionId' in input ? await eventAgain(db, ctx, rule, input.executionId) : await eventOfItem(db, ctx, rule, input.workItemId, now);
        const lineage = { depth: 0, rootExecutionId: null, sourceExecutionId: null, triggeredBy: 'MANUAL' as const, triggeredByUserId: ctx.userId, idempotencyKey: `${ruleId}:by-hand:${randomUUID()}` };
        const id = await AutomationExecutionRepository.insertOnce(db, ctx, executionRowOf(rule, event, lineage), now);
        if (!id) throw new ConflictError('The rule is being run already.');
        await logEvent(db, ctx, {
            action: 'AUTOMATION_RULE_RETRIGGERED',
            entityType: 'PmAutomationRule',
            entityId: ruleId,
            details: 'An automation rule was run by hand',
            detailsJson: { category: 'custom', event: 'automation_rule_run_by_hand' },
            metadata: { executionId: id, ...input },
        });
        return id;
    });
    await enqueueExecutionByHand(ctx.tenantId, executionId);
    return { executionId };
}

/** "Test": what the rule would do, writing nothing. */
export async function dryRunAutomationRule(ctx: RequestContext, ruleId: string, input: DryRunAutomationRuleInput = {}): Promise<AutomationDryRunData> {
    await assertCanReadAutomations(ctx, ruleId);
    const { rule, sample, event, item, reached } = await runInPmReadContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        const found = await liveRule(db, ctx, ruleId);
        const named = input.executionId !== undefined ? await loggedExecution(db, ctx, input.executionId, ruleId) : null;
        const execution = named ?? (input.workItemId === undefined ? ((await AutomationExecutionRepository.page(db, ctx, v, { ruleId }, undefined, 1))[0] ?? null) : null);
        const sampled = execution && runEventOf(execution.payloadJson);
        const itemId = input.workItemId ?? (sampled && runsOnItem(sampled.event) ? sampled.entityId : null);
        const row = itemId && holdsPmKey(ctx, 'pm_work_items', 'view') ? await WorkItemRepository.findVisible(db, ctx, v, itemId) : null;
        if (input.workItemId !== undefined && !row) throw notFound('Work item not found');
        return { rule: found, sample: execution, event: sampled, item: row, reached: row === null || (await reaches(db, ctx, found, row.projectId)) };
    });
    const matches = event && hears(rule, event);
    const conditions = conditionsOf(rule.conditionJson);
    const outOfScope = !reached || (item !== null && rule.projectId !== null && rule.projectId !== item.projectId);
    const met = item && conditions && !outOfScope ? await itemMeetsConditions(ctx, item.id, conditions) : null;
    const against: ReadonlyArray<[AutomationDryRunReason, boolean]> = [
        ['HELD', rule.heldAt !== null],
        ['OFF', rule.status !== 'ENABLED'],
        ['OUT_OF_SCOPE', outOfScope],
        ['FILTER_NOT_MATCHED', matches === false],
        ['ITEM_NOT_FOUND', conditions !== null && !item],
        ['CONDITIONS_NOT_MET', met === false],
    ];
    const reason = against.find(([, holds]) => holds)?.[0] ?? null;
    return {
        trigger: { sample: sample ? 'execution' : 'none', executionId: sample?.id ?? null, matches },
        item: item && { id: item.id, key: formatKey(item.project.keyPrefix, item.number), title: item.title },
        conditions: met === null ? null : { met },
        outOfScope,
        wouldAct: reason === null,
        reason,
    };
}
