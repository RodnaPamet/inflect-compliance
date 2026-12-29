/**
 * The automation engine (Islestone modules A35b to A35d and A36a; Islestone's
 * `automation/engine.ts`, sub-phase 5.1a, same licensor; its ADR 0019 and
 * owner decisions 612, 617, 619, 621 to 623 and 626).
 *
 * Three entry points, each a job's body:
 *
 *   - `handleAutomationEvent`: one recorded event, first to the workspace's
 *     webhooks that listen to it (A37c), then against its rules; one a rule's
 *     own date or schedule made (A36a) against that rule alone;
 *   - `runChainedRule`: a rule's Next rule after a success, or its Otherwise
 *     rule after its conditions failed, on the same event;
 *   - `runExecutionByHand`: a rule a person ran, whose execution their request
 *     has written.
 *
 * The first two reach `runRule`, which writes one `PmAutomationExecution` per rule and
 * event, keyed so that handling an event again runs nothing twice, and
 * records every refusal as a row with a code:
 *
 *   1. deeper than 5, counted through Next rules and through the events an
 *      execution's own writes cause (`DEPTH_LIMIT`), or the same rule on the
 *      same entity again in one cascade (`REVISIT`);
 *   2. the rule's or the workspace's executions this hour (`LIMIT_REACHED`);
 *   3. the rule's project archived or deleted (`PROJECT_ARCHIVED`, on hold);
 *   4. the item gone, a rule of the whole workspace on a private project's record
 *      (`OUT_OF_SCOPE`, 8.4b), or its conditions not met (`CONDITIONS_NOT_MET`,
 *      then the Otherwise rule);
 *   5. the action, with its own keys alone (`automation-context.ts`). One that hands
 *      an item to an agent has a smaller limit an hour of its own (`AGENT_LIMIT_REACHED`);
 *   6. ten failures in a row put the rule on hold (`REPEATED_FAILURES`), and
 *      something it names being gone does at once (`SETTING_GONE`).
 *
 * A hold, and an hour's first refusal by a limit, are told to those who manage
 * rules, after the commit (`bells.ts`).
 *
 * A refused action is a FAILED row and is not tried again (its decision 623).
 * The engine's own failures (the database) are thrown to the job: the event
 * stays in the outbox, and the next attempt goes on with the rules that have
 * no row yet.
 */
import type { AutomationExecutionCause, AutomationRuleHold, Prisma } from '@prisma/client';

import { logEvent } from '@/app-layer/events/audit';
import { isOpenProject } from '@/app-layer/policies/pm/project-visibility';
import { AutomationEventRepository, type ClaimedAutomationEvent } from '@/app-layer/repositories/pm/AutomationEventRepository';
import { AutomationExecutionRepository, AutomationUsageRepository, type ExecutionInsert } from '@/app-layer/repositories/pm/AutomationExecutionRepository';
import { AutomationRuleRepository, type EngineRule } from '@/app-layer/repositories/pm/AutomationRuleRepository';
import { ProjectRepository } from '@/app-layer/repositories/pm/ProjectRepository';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { AppError } from '@/lib/errors/types';
import { logger } from '@/lib/observability/logger';
import { parseActionConfig, type AutomationActionConfig } from '@/lib/pm/automation/action-config';
import { actionKeysFor, AUTOMATION_READ_KEYS, conditionKeysFor } from '@/lib/pm/automation/action-keys';
import { AUTOMATION_EVENTS, isRuleScopedAutomationEvent, type AutomationEventName } from '@/lib/pm/automation/events';
import { matchesFilter } from '@/lib/pm/automation/filters';
import { recordAutomationExecution } from '@/lib/pm/automation/metrics';
import { RECURRING_TRIGGER } from '@/lib/pm/automation/schedule';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';

import { hourOf, runRuleAction, needsItem, readItemSnapshot, refused, type ActionResult } from './automation-actions';
import { conditionsOf, itemMeetsConditions } from './automation-conditions';
import { automationContext, automationEngineContext } from './automation-context';
import { enqueueChainedRule, type ChainBranch } from './automation-enqueue';
import { ringLimitReached, ringRuleHeld } from './bells';
import { pmGate } from './policy';
import { queueWebhookDeliveriesForEvent, type WebhookSourceEvent } from './webhook-delivery';

/** The deepest execution that runs: 0 is what a person's or a job's own change starts. */
export const AUTOMATION_MAX_DEPTH = 5;
/** The rules one event is matched against, and how many of the matching ones run; the rest are recorded `LIMIT_REACHED`. */
export const AUTOMATION_FANOUT_READ = 500;
export const AUTOMATION_FANOUT_RUN = 100;
/** Failures in a row that put a rule on hold. */
export const AUTOMATION_HOLD_AFTER_FAILURES = 10;
/** How long one attempt holds an event, how often handling is begun at most, and how old an event may be to act on it. */
const LEASE_MS = 15 * 60_000;
export const AUTOMATION_EVENT_ATTEMPTS = 10;
export const AUTOMATION_EVENT_MAX_AGE_MS = 24 * 3_600_000;

/** How one rule's execution ended; `duplicate`: this event ran it before. */
export type RunOutcome = { kind: 'duplicate' } | { kind: 'recorded'; executionId: string; status: 'SUCCEEDED' | 'FAILED' | 'SKIPPED' | 'TIMED_OUT' | 'CANCELLED'; reason: string | null };

/** The event as the ledger keeps it, so a Next rule, and a run by hand, go by the same one. */
export interface RunEvent {
    event: string;
    entityType: string;
    entityId: string;
    projectId: string | null;
    actorUserId: string | null;
    actorType: string;
    /** When the change happened. */
    at: string;
    data: Record<string, unknown>;
}

export interface Lineage {
    depth: number;
    rootExecutionId: string | null;
    sourceExecutionId: string | null;
    triggeredBy: AutomationExecutionCause;
    /** Whoever ran it by hand. */
    triggeredByUserId?: string;
    idempotencyKey: string;
}

type Ended = ActionResult & { ruleHold?: AutomationRuleHold };

const recordOf = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {});

function eventOfRow(row: ClaimedAutomationEvent): RunEvent {
    const { event, entityType, entityId, projectId, actorUserId, actorType } = row;
    const data = recordOf(row.dataJson);
    // A recurring rule's time is the one it was to fire at, however late its sweep came.
    const at = event === RECURRING_TRIGGER && typeof data.scheduledFor === 'string' ? data.scheduledFor : row.createdAt.toISOString();
    return { event, entityType, entityId, projectId, actorUserId, actorType, at, data };
}

/** What a rule matched against this event is run by. */
const causeOf = (event: string): AutomationExecutionCause => (event === RECURRING_TRIGGER ? 'RECURRING' : isRuleScopedAutomationEvent(event) ? 'SCHEDULE' : 'EVENT');

/** The event an execution's row keeps. */
export const runEventOf = (payload: unknown): RunEvent => {
    const stored = recordOf(payload);
    return { ...(stored as unknown as RunEvent), data: recordOf(stored.data) };
};

/** The event as a webhook hears it: one an execution's own write caused is an automation's, not a job's. */
function webhookEventOf(row: ClaimedAutomationEvent): WebhookSourceEvent {
    const { event, entityType, entityId, projectId, stableKey, actorUserId } = row;
    return { event, entityType, entityId, projectId, stableKey, actorUserId, actorType: row.sourceExecutionId ? 'AUTOMATION' : row.actorType, data: recordOf(row.dataJson), occurredAt: row.createdAt };
}

/** The work item an event is about, if any. */
function itemIdOf(event: RunEvent): string | null {
    const item = Object.hasOwn(AUTOMATION_EVENTS, event.event) ? AUTOMATION_EVENTS[event.event as AutomationEventName].item : 'none';
    if (item === 'entity') return event.entityId;
    const named = item === 'workItemId' ? event.data.workItemId : null;
    return typeof named === 'string' ? named : null;
}

/** What the handling of one event came to. */
export type EventHandling = { outcome: 'handled'; matched: number; runs: RunOutcome[] } | { outcome: 'gone' } | { outcome: 'given_up'; reason: string };

/**
 * Handle one recorded event. The webhooks that listen to it come first, so a
 * rule that cannot be run never costs them the event, and each has one delivery
 * however often the event is handled. Then the rules, matched by their trigger
 * filter (a mismatch writes nothing), the first 100 run and the rest recorded.
 * Then the event is deleted. One held by another worker, or handled already, is
 * `gone`. An event nobody handled for a day, counted from its time when it
 * waited for one, is given up: acting on it then would surprise people.
 *
 * What a rule's own date or schedule made (A36a) is nobody else's: no webhook
 * hears it, and it runs that rule while it is still On and on that trigger.
 */
export async function handleAutomationEvent(tenantId: string, eventId: string, now: () => Date = () => new Date()): Promise<EventHandling> {
    const engine = await automationEngineContext(tenantId);
    await pmGate(engine);
    const begun = now();
    const row = await runInPmContext(engine, (db) => AutomationEventRepository.claim(db, engine, eventId, begun, new Date(begun.getTime() + LEASE_MS)));
    if (!row) return { outcome: 'gone' };
    const reason = begun.getTime() - (row.dueAt ?? row.createdAt).getTime() > AUTOMATION_EVENT_MAX_AGE_MS ? 'EVENT_TOO_OLD' : row.attempts > AUTOMATION_EVENT_ATTEMPTS ? 'HANDLING_FAILED' : null;
    if (reason) {
        await runInPmContext(engine, (db) => AutomationEventRepository.release(db, engine, eventId, { at: begun, reason }));
        logger.error('an automation event was given up', { component: 'pm-automation', eventId, event: row.event, reason });
        return { outcome: 'given_up', reason };
    }
    try {
        if (!row.targetRuleId) await queueWebhookDeliveriesForEvent(engine, webhookEventOf(row), begun, { again: row.attempts > 1 });
        const { matched, runs } = await runListeningRules(engine, row, now);
        await runInPmContext(engine, (db) => AutomationEventRepository.handled(db, engine, eventId));
        return { outcome: 'handled', matched, runs };
    } catch (err) {
        await runInPmContext(engine, (db) => AutomationEventRepository.release(db, engine, eventId, null)).catch(() => undefined);
        throw err;
    }
}

async function runListeningRules(engine: RequestContext, row: ClaimedAutomationEvent, now: () => Date): Promise<{ matched: number; runs: RunOutcome[] }> {
    const event = eventOfRow(row);
    const { projectId } = event;
    const listening = await runInPmReadContext(engine, async (db) =>
        AutomationRuleRepository.listForEvent(db, engine, event.event, { projectId, heardByAll: await isOpenProject(db, engine.tenantId, projectId) }, AUTOMATION_FANOUT_READ + 1, row.targetRuleId));
    if (listening.length > AUTOMATION_FANOUT_READ) logger.warn('an automation event has more rules than are read', { component: 'pm-automation', event: event.event, read: AUTOMATION_FANOUT_READ });
    const matching = listening.slice(0, AUTOMATION_FANOUT_READ).filter((rule) => matchesFilter(event.data, rule.triggerFilterJson));
    const runs: RunOutcome[] = [];
    for (const [index, rule] of matching.entries()) {
        const lineage: Lineage = {
            depth: row.depth,
            rootExecutionId: row.rootExecutionId,
            sourceExecutionId: row.sourceExecutionId,
            triggeredBy: causeOf(row.event),
            idempotencyKey: `${rule.id}:${row.stableKey}`,
        };
        // guardrail-allow: n+1 — one rule at a time, at most 100 run and 400 more recorded: each its own row, limits and action.
        runs.push(index < AUTOMATION_FANOUT_RUN ? await runRule(engine, rule, event, lineage, now) : await recordSkip(engine, rule, event, lineage, 'LIMIT_REACHED', now()));
    }
    return { matched: matching.length, runs };
}

/** A rule's Next or Otherwise rule, on the event of the execution it follows. `null`: it is off, on hold or gone, or that execution is. */
export async function runChainedRule(input: { tenantId: string; ruleId: string; sourceExecutionId: string; branch: ChainBranch }, now: () => Date = () => new Date()): Promise<RunOutcome | null> {
    const engine = await automationEngineContext(input.tenantId);
    await pmGate(engine);
    const { source, rule } = await runInPmReadContext(engine, async (db) => ({
        source: await AutomationExecutionRepository.getById(db, engine, input.sourceExecutionId),
        rule: await AutomationRuleRepository.getById(db, engine, input.ruleId),
    }));
    if (!source || !rule || rule.status !== 'ENABLED' || rule.heldAt) return null;
    const event = runEventOf(source.payloadJson);
    const lineage: Lineage = {
        depth: source.depth + 1,
        rootExecutionId: source.rootExecutionId ?? source.id,
        sourceExecutionId: source.id,
        triggeredBy: 'NEXT_RULE',
        idempotencyKey: `${source.id}:${input.branch}`,
    };
    // A project's rule never runs on another project's event.
    if (rule.projectId && rule.projectId !== event.projectId) return recordSkip(engine, rule, event, lineage, 'OUT_OF_SCOPE', now());
    return runRule(engine, rule, event, lineage, now);
}

/**
 * Run an execution a person asked for ("Run again", "Run now"; A35d): their
 * request has written it PENDING with its event. It is refused by the hour's
 * limits, and by its rule being off, on hold or archived by now, as any other;
 * one that was cancelled, or that another worker began, is `duplicate`.
 */
export async function runExecutionByHand(input: { tenantId: string; executionId: string }, now: () => Date = () => new Date()): Promise<RunOutcome> {
    const engine = await automationEngineContext(input.tenantId);
    await pmGate(engine);
    const { asked, rule } = await runInPmReadContext(engine, async (db) => {
        const execution = await AutomationExecutionRepository.getById(db, engine, input.executionId);
        return { asked: execution, rule: execution && (await AutomationRuleRepository.getById(db, engine, execution.ruleId)) };
    });
    if (!asked || !rule || asked.status !== 'PENDING') return { kind: 'duplicate' };
    const lineage: Lineage = { depth: 0, rootExecutionId: null, sourceExecutionId: null, triggeredBy: 'MANUAL', idempotencyKey: asked.id };
    const refusal = await runInPmContext(engine, async (db) => {
        if (rule.status === 'ENABLED' && !rule.heldAt) return begin(db, engine, rule, asked.id, now());
        return (await AutomationExecutionRepository.endPending(db, engine, asked.id, 'SKIPPED', 'RULE_NOT_ON', now())) ? 'RULE_NOT_ON' : 'TAKEN';
    });
    if (refusal) return skipped(refusal === 'TAKEN' ? null : asked.id, refusal, lineage);
    return settle(engine, rule, lineage, asked.id, await act(engine, rule, runEventOf(asked.payloadJson), lineage, asked.id), now());
}

/** The ledger's row of one rule for one event. */
export function executionRowOf(rule: Pick<EngineRule, 'id' | 'version'>, event: RunEvent, lineage: Lineage): ExecutionInsert {
    return {
        ruleId: rule.id,
        ruleVersion: rule.version,
        triggerEvent: event.event,
        entityType: event.entityType,
        entityId: event.entityId,
        idempotencyKey: lineage.idempotencyKey,
        rootExecutionId: lineage.rootExecutionId,
        sourceExecutionId: lineage.sourceExecutionId,
        depth: Math.min(lineage.depth, AUTOMATION_MAX_DEPTH + 1),
        triggeredBy: lineage.triggeredBy,
        triggeredByUserId: lineage.triggeredByUserId ?? null,
        payloadJson: event as unknown as Prisma.InputJsonObject,
    };
}

function skipped(executionId: string | null, reason: string, lineage: Lineage): RunOutcome {
    if (!executionId) return { kind: 'duplicate' };
    recordAutomationExecution({ status: 'SKIPPED', reason, cause: lineage.triggeredBy });
    return { kind: 'recorded', executionId, status: 'SKIPPED', reason };
}

async function recordSkip(engine: RequestContext, rule: EngineRule, event: RunEvent, lineage: Lineage, reason: string, at: Date): Promise<RunOutcome> {
    const id = await runInPmContext(engine, (db) => AutomationExecutionRepository.insertOnce(db, engine, executionRowOf(rule, event, lineage), at, reason));
    return skipped(id, reason, lineage);
}

/** Count a pending execution against the hour and begin it. `LIMIT_REACHED`: there was no room. `TAKEN`: something else began or ended it. */
async function begin(db: PrismaTx, engine: RequestContext, rule: EngineRule, id: string, at: Date): Promise<'LIMIT_REACHED' | 'TAKEN' | null> {
    const hourStart = hourOf(at);
    const refusedBy = await AutomationUsageRepository.count(db, engine, 'executions', rule.id, hourStart, await AutomationUsageRepository.limits(db, engine));
    if (!refusedBy) return (await AutomationExecutionRepository.claim(db, engine, id, at)) ? null : 'TAKEN';
    await AutomationExecutionRepository.endPending(db, engine, id, 'SKIPPED', 'LIMIT_REACHED', at);
    if (await AutomationUsageRepository.claimLimitBell(db, engine, 'executions', refusedBy, rule.id, hourStart, at)) ringLimitReached(db, engine, refusedBy === 'rule' ? rule : null, hourStart);
    return 'LIMIT_REACHED';
}

/** Run one rule for one event: refuse, or claim and act, then settle. */
async function runRule(engine: RequestContext, rule: EngineRule, event: RunEvent, lineage: Lineage, now: () => Date): Promise<RunOutcome> {
    const at = now();
    if (lineage.depth > AUTOMATION_MAX_DEPTH) return recordSkip(engine, rule, event, lineage, 'DEPTH_LIMIT', at);
    const row = executionRowOf(rule, event, lineage);
    const start = await runInPmContext(engine, async (db) => {
        const root = lineage.rootExecutionId;
        if (root) {
            await AutomationExecutionRepository.lockRevisit(db, engine, rule.id, event.entityId, root);
            if (await AutomationExecutionRepository.ranUnderRoot(db, engine, rule.id, event.entityId, root)) {
                return { id: await AutomationExecutionRepository.insertOnce(db, engine, row, at, 'REVISIT'), refusal: 'REVISIT' };
            }
        }
        const id = await AutomationExecutionRepository.insertOnce(db, engine, row, at);
        // The row is this transaction's own, so nothing else can have begun it.
        return { id, refusal: id && (await begin(db, engine, rule, id, at)) };
    });
    if (start.refusal) return skipped(start.id, start.refusal, lineage);
    if (!start.id) return { kind: 'duplicate' };
    return settle(engine, rule, lineage, start.id, await act(engine, rule, event, lineage, start.id), now());
}

/** Everything between the claim and the end. A usecase's refusal is a result; only the engine's own failure throws, and then the row says so. */
async function act(engine: RequestContext, rule: EngineRule, event: RunEvent, lineage: Lineage, executionId: string): Promise<Ended> {
    try {
        if (rule.projectId) {
            const project = await runInPmReadContext(engine, (db) => ProjectRepository.getAny(db, engine, rule.projectId!));
            if (!project || project.deletedAt || project.archivedAt) return { status: 'SKIPPED', code: 'PROJECT_ARCHIVED', ruleHold: 'PROJECT_ARCHIVED' };
        }
        const action = actionOf(rule);
        if (!action) return { status: 'FAILED', code: 'CONFIG_INVALID' };
        // The save refuses this too: a project's rule makes items in its own project only.
        if (rule.projectId && action.actionType === 'CREATE_WORK_ITEM' && action.config.projectId !== rule.projectId) return { status: 'FAILED', code: 'OUT_OF_SCOPE' };
        const conditions = conditionsOf(rule.conditionJson);
        const keys = [...AUTOMATION_READ_KEYS, ...actionKeysFor(action), ...conditionKeysFor(conditions)];
        const ctx = await automationContext(engine, keys, { ruleId: rule.id, executionId, rootExecutionId: lineage.rootExecutionId ?? executionId, depth: lineage.depth });

        const itemId = itemIdOf(event);
        const item = itemId ? await readItemSnapshot(ctx, itemId) : null;
        // Matching left these out already; a Next rule, a run by hand or a wait may come after the project closed, or the item moved.
        const about = item?.projectId ?? event.projectId;
        if (!rule.projectId && about && !(await runInPmReadContext(engine, (db) => isOpenProject(db, engine.tenantId, about)))) return { status: 'SKIPPED', code: 'OUT_OF_SCOPE' };
        if (needsItem(action) || conditions) {
            if (!item) return { status: 'SKIPPED', code: itemId ? 'ITEM_GONE' : 'NO_ITEM' };
            if (item.archived && needsItem(action)) return { status: 'SKIPPED', code: 'PROJECT_ARCHIVED' };
            if (conditions && !(await itemMeetsConditions(ctx, item.id, conditions))) return { status: 'SKIPPED', code: 'CONDITIONS_NOT_MET' };
        }
        const result = await runRuleAction(
            ctx,
            { ruleId: rule.id, ruleName: rule.name, ruleProjectId: rule.projectId, executionId, action, asksAsUserId: rule.asksAsUserId, event: { ...event, at: new Date(event.at) } },
            item,
        );
        return result.status === 'FAILED' && result.hold ? { ...result, ruleHold: result.hold } : result;
    } catch (err) {
        // A condition that names something gone, or that the list refuses.
        const result = refused(err);
        if (!(err instanceof AppError)) logger.error('an automation execution failed', { component: 'pm-automation', ruleId: rule.id, executionId, err: err instanceof Error ? err : new Error(String(err)) });
        return result.hold ? { ...result, ruleHold: result.hold } : result;
    }
}

function actionOf(rule: EngineRule): AutomationActionConfig | null {
    try {
        return parseActionConfig(rule.actionType, JSON.parse(rule.actionConfigJson));
    } catch {
        return null;
    }
}

async function settle(engine: RequestContext, rule: EngineRule, lineage: Lineage, executionId: string, result: Ended, at: Date): Promise<RunOutcome> {
    const reason = result.status === 'SUCCEEDED' ? null : result.code;
    const endedAs = await runInPmContext(engine, async (db): Promise<'CANCELLED' | 'TIMED_OUT' | null> => {
        const end = {
            status: result.status,
            failureReason: reason,
            failureDetail: result.status === 'FAILED' ? (result.detail ?? null) : null,
            ...(result.status !== 'FAILED' && result.outcome ? { outcomeJson: result.outcome as Prisma.InputJsonObject } : {}),
        };
        // The watchdog or a person ended it meanwhile: that record stands, and nothing follows it.
        if (!(await AutomationExecutionRepository.settle(db, engine, executionId, end, at))) return (await AutomationExecutionRepository.getById(db, engine, executionId))?.status === 'CANCELLED' ? 'CANCELLED' : 'TIMED_OUT';
        let hold = result.ruleHold ?? null;
        if (result.status !== 'SKIPPED') {
            const failures = await AutomationRuleRepository.recordOutcome(db, engine, rule.id, result.status === 'FAILED', at);
            if (failures >= AUTOMATION_HOLD_AFTER_FAILURES) hold ??= 'REPEATED_FAILURES';
        }
        if (hold && (await AutomationRuleRepository.hold(db, engine, rule, hold, at))) {
            await logEvent(db, engine, {
                action: 'AUTOMATION_RULE_HELD',
                entityType: 'PmAutomationRule',
                entityId: rule.id,
                details: 'An automation rule was put on hold',
                detailsJson: { category: 'status_change', entityName: 'PmAutomationRule', fromStatus: 'ENABLED', toStatus: 'held', reason: hold },
                metadata: { holdReason: hold, executionId },
            });
            ringRuleHeld(db, engine, rule, hold, reason);
        }
        return null;
    });
    if (endedAs) return { kind: 'recorded', executionId, status: endedAs, reason: endedAs };
    recordAutomationExecution({ status: result.status, reason, cause: lineage.triggeredBy });
    if (result.status === 'SUCCEEDED' && rule.nextRuleId) await enqueueChainedRule(engine.tenantId, rule.nextRuleId, executionId, 'next', rule.nextRuleDelayMinutes);
    if (reason === 'CONDITIONS_NOT_MET' && rule.elseRuleId) await enqueueChainedRule(engine.tenantId, rule.elseRuleId, executionId, 'otherwise', rule.nextRuleDelayMinutes);
    return { kind: 'recorded', executionId, status: result.status, reason };
}
