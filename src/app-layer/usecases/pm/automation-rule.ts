/**
 * Automation rules and the hourly limits, as people make and change them
 * (Islestone module A35d; Islestone's `usecases/automation-rule.ts`, sub-phases
 * 5.1a and 5.1b, same licensor; its owner decisions 612, 616, 617, 619, 622 and
 * 623).
 *
 * A signed-in person with `pm_automations.manage` alone writes one. Every save,
 * a first one and a change alike, checks the whole rule again:
 *
 *   - a trigger of the catalogue, a filter over that event's own fields, and
 *     conditions or an action on an item only where the event has one;
 *   - the action's settings against its one schema, their text sanitised, then
 *     stored encrypted;
 *   - that the person holds every key the rule will act with and every key its
 *     conditions read by (`ACTION_KEY_MISSING`, audited), so a rule never does
 *     for its maker what they could not do themselves;
 *   - that no chain of Next and Otherwise rules leads back to it, under the
 *     workspace's rule lock (`RULE_WOULD_CYCLE`).
 *
 * A change names the version read (428 without, 409 on a stale one). A change
 * that only stops a rule is not checked, so a rule can always be stopped.
 * Turning one on takes it off hold and starts its count of failures again. Archive is
 * the delete. An audit entry carries ids, the trigger and the action's kind,
 * never the settings.
 */
import { Prisma } from '@prisma/client';

import { logEvent } from '@/app-layer/events/audit';
import { assertCanManageAutomations, assertCanReadAutomations } from '@/app-layer/policies/pm/automation';
import { visibleProjects } from '@/app-layer/policies/pm/project-visibility';
import { AUTOMATION_DEFAULT_LIMITS, AutomationUsageRepository } from '@/app-layer/repositories/pm/AutomationExecutionRepository';
import { AutomationRuleRepository, type RuleRow } from '@/app-layer/repositories/pm/AutomationRuleRepository';
import { ProjectRepository } from '@/app-layer/repositories/pm/ProjectRepository';
import type { AutomationRuleListQuery, AutomationSettingsInput, CreateAutomationRuleInput, UpdateAutomationRuleInput } from '@/app-layer/schemas/pm/automation.schemas';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { AppError, badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { ITEM_ACTION_TYPES, parseActionConfig, type AutomationActionConfig } from '@/lib/pm/automation/action-config';
import { actionKeysFor, AUTOMATION_READ_KEYS, conditionKeysFor } from '@/lib/pm/automation/action-keys';
import { AUTOMATION_EVENT_FIELDS } from '@/lib/pm/automation/event-fields';
import { eventHasItem, isKnownAutomationEvent, isReservedAutomationEvent } from '@/lib/pm/automation/events';
import { fieldsOfFilter, isFilterGroup } from '@/lib/pm/automation/filters';
import type { AutomationRuleData, AutomationRuleList, AutomationSettingsData } from '@/lib/pm/automation/types';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';
import { sanitizePlainText } from '@/lib/security/sanitize';

import { conditionsOf, type RuleConditions } from './automation-conditions';
import { holdsPmKey, refusePm, type PmKey } from './policy';

/** The rules one read lists; a workspace with more is told so. */
const AUTOMATION_RULES_LISTED = 500;

const plain = (text: string | null | undefined): string | null => (text ? sanitizePlainText(text).trim() || null : null);

function storedConfig(row: RuleRow): unknown {
    try {
        return JSON.parse(row.actionConfigJson) as unknown;
    } catch {
        return null;
    }
}

export function toRuleData(row: RuleRow): AutomationRuleData {
    const { heldAt, holdReason, triggerFilterJson, conditionJson, actionConfigJson: _stored, deletedAt: _deleted, ...rest } = row;
    return {
        ...rest,
        held: heldAt && holdReason ? { at: heldAt.toISOString(), reason: holdReason } : null,
        triggerFilter: triggerFilterJson,
        conditions: conditionsOf(conditionJson),
        actionConfig: storedConfig(row),
        lastExecutedAt: row.lastExecutedAt?.toISOString() ?? null,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
    };
}

// ─── What a rule must pass ────────────────────────────────────────────────

/** The rule as it would be stored. */
interface PlannedRule {
    projectId: string | null;
    triggerEvent: string;
    triggerFilter: unknown;
    conditions: RuleConditions | null;
    action: AutomationActionConfig;
    nextRuleId: string | null;
    elseRuleId: string | null;
}

/** The action's settings checked against its schema, their text sanitised. */
export function checkedAction(actionType: string, raw: unknown): AutomationActionConfig {
    const invalid = () => badRequest("The action's settings are not valid for it.", { reason: 'ACTION_CONFIG_INVALID', actionType });
    const text = (value: string) => {
        const clean = plain(value);
        if (!clean) throw invalid();
        return clean;
    };
    const action = parseActionConfig(actionType, raw);
    if (!action) throw invalid();
    switch (action.actionType) {
        case 'NOTIFY':
            return { ...action, config: { ...action.config, words: text(action.config.words) } };
        case 'ADD_COMMENT':
            return { ...action, config: { body: text(action.config.body) } };
        case 'CREATE_WORK_ITEM':
            return action.config.title === undefined ? action : { ...action, config: { ...action.config, title: text(action.config.title) } };
        default:
            return action;
    }
}

/** The trigger, its filter, and what may only be asked of an event about an item. */
export function checkTrigger(rule: PlannedRule): void {
    const { triggerEvent, triggerFilter, action } = rule;
    if (isReservedAutomationEvent(triggerEvent)) throw badRequest('This trigger is not available yet.', { reason: 'TRIGGER_RESERVED', triggerEvent });
    if (!isKnownAutomationEvent(triggerEvent)) throw badRequest('Unknown trigger.', { reason: 'TRIGGER_UNKNOWN', triggerEvent });
    if (triggerFilter !== null && triggerFilter !== undefined) {
        if (!isFilterGroup(triggerFilter)) throw badRequest("The trigger's filter is not valid.", { reason: 'FILTER_INVALID' });
        const known = AUTOMATION_EVENT_FIELDS[triggerEvent];
        const unknown = fieldsOfFilter(triggerFilter).filter((f) => !known.includes(f));
        if (unknown.length > 0) throw badRequest("The trigger's filter names a field the event does not carry.", { reason: 'FILTER_FIELD_UNKNOWN', fields: unknown });
    }
    // A cycle is its team's: a project's rule would never hear one.
    if (triggerEvent === 'CYCLE_COMPLETED' && rule.projectId) throw badRequest("Only a workspace rule hears a cycle's end.", { reason: 'TRIGGER_WORKSPACE_ONLY' });
    if (eventHasItem(triggerEvent)) return;
    if (rule.conditions) throw badRequest('Conditions test a work item, and this trigger has none.', { reason: 'CONDITIONS_NEED_ITEM' });
    if (ITEM_ACTION_TYPES.has(action.actionType)) throw badRequest('This action changes a work item, and this trigger has none.', { reason: 'ACTION_NEEDS_ITEM' });
    if (action.actionType === 'NOTIFY' && action.config.roles.length > 0) {
        throw badRequest("Only a trigger about a work item can notify the item's people.", { reason: 'ACTION_NEEDS_ITEM' });
    }
}

/** Do `from`'s new edges to `targets` lead back to `from` over the workspace's chains? */
export function chainWouldCycle(edges: ReadonlyArray<{ id: string; nextRuleId: string | null; elseRuleId: string | null }>, from: string | null, targets: readonly string[]): boolean {
    const followers = new Map(edges.map((e) => [e.id, [e.nextRuleId, e.elseRuleId].filter((id) => id !== null)]));
    const seen = new Set<string>();
    const walk = [...targets];
    for (let id = walk.pop(); id !== undefined; id = walk.pop()) {
        if (id === from) return true;
        if (seen.has(id)) continue;
        seen.add(id);
        walk.push(...(followers.get(id) ?? []));
    }
    return false;
}

async function checkChain(db: PrismaTx, ctx: RequestContext, ruleId: string | null, rule: PlannedRule): Promise<void> {
    const targets = [...new Set([rule.nextRuleId, rule.elseRuleId].filter((id) => id !== null))];
    if (targets.length === 0) return;
    const found = new Map((await AutomationRuleRepository.liveByIds(db, ctx, targets)).map((r) => [r.id, r]));
    for (const id of targets) {
        const target = found.get(id);
        if (!target) throw notFound('Next or Otherwise rule not found');
        if (target.projectId && target.projectId !== rule.projectId) {
            throw badRequest("A Next or Otherwise rule is the workspace's, or of this rule's own project.", { reason: 'OUT_OF_SCOPE' });
        }
    }
    if (chainWouldCycle(await AutomationRuleRepository.chainEdges(db, ctx), ruleId, targets)) {
        throw new ConflictError('This Next or Otherwise rule leads back to this rule.', { reason: 'RULE_WOULD_CYCLE' });
    }
}

/** A project the person reads that is not archived. */
async function checkProject(db: PrismaTx, ctx: RequestContext, projectId: string): Promise<void> {
    const [project] = await ProjectRepository.visibleByIds(db, ctx, await visibleProjects(ctx, db), [projectId]);
    if (!project) throw notFound('Project not found');
    if (project.archivedAt) throw new ConflictError('The project is archived.', { reason: 'PROJECT_ARCHIVED' });
}

/** Every check a whole rule passes, a new one and a changed one alike, under the workspace's rule lock. */
async function checkRule(db: PrismaTx, ctx: RequestContext, ruleId: string | null, rule: PlannedRule): Promise<void> {
    checkTrigger(rule);
    const keys = [...AUTOMATION_READ_KEYS, ...actionKeysFor(rule.action), ...conditionKeysFor(rule.conditions)];
    if (keys.some((key) => !holdsPmKey(ctx, ...(key as PmKey)))) {
        await refusePm(ctx, 'PmAutomationRule', ruleId ?? '-', 'ACTION_KEY_MISSING', 'The rule would do something you are not allowed to do yourself.');
    }
    if (rule.projectId) await checkProject(db, ctx, rule.projectId);
    if (rule.action.actionType === 'CREATE_WORK_ITEM' && rule.action.config.projectId !== rule.projectId) {
        if (rule.projectId) throw badRequest("A project's rule makes work items in its own project.", { reason: 'OUT_OF_SCOPE' });
        await checkProject(db, ctx, rule.action.config.projectId);
    }
    await checkChain(db, ctx, ruleId, rule);
}

const jsonOrNull = (value: unknown) => (value === null || value === undefined ? Prisma.DbNull : (value as Prisma.InputJsonValue));

/** The columns a checked rule is stored in. */
const columnsOf = (rule: PlannedRule) => ({
    triggerEvent: rule.triggerEvent,
    triggerFilterJson: jsonOrNull(rule.triggerFilter),
    conditionJson: jsonOrNull(rule.conditions),
    actionType: rule.action.actionType,
    actionConfigJson: JSON.stringify(rule.action.config),
    nextRuleId: rule.nextRuleId,
    elseRuleId: rule.elseRuleId,
});

// ─── Rules ────────────────────────────────────────────────────────────────

/** The workspace's rules, the newest first; archived ones only when asked for. */
export async function listAutomationRules(ctx: RequestContext, query: AutomationRuleListQuery = {}): Promise<AutomationRuleList> {
    await assertCanReadAutomations(ctx);
    const { held, ...filters } = query;
    return runInPmReadContext(ctx, async (db) => {
        const rows = await AutomationRuleRepository.list(db, ctx, { ...filters, ...(held === undefined ? {} : { held: held === 'true' }) }, AUTOMATION_RULES_LISTED + 1);
        return { rules: rows.slice(0, AUTOMATION_RULES_LISTED).map(toRuleData), truncated: rows.length > AUTOMATION_RULES_LISTED };
    });
}

export async function getAutomationRule(ctx: RequestContext, id: string): Promise<AutomationRuleData> {
    await assertCanReadAutomations(ctx, id);
    return runInPmReadContext(ctx, async (db) => {
        const row = await AutomationRuleRepository.getRow(db, ctx, id);
        if (!row) throw notFound('Automation rule not found');
        return toRuleData(row);
    });
}

export async function createAutomationRule(ctx: RequestContext, input: CreateAutomationRuleInput): Promise<AutomationRuleData> {
    await assertCanManageAutomations(ctx);
    const name = plain(input.name);
    if (!name) throw badRequest('A rule needs a name.', { field: 'name' });
    const rule: PlannedRule = {
        projectId: input.projectId ?? null,
        triggerEvent: input.triggerEvent,
        triggerFilter: input.triggerFilter ?? null,
        conditions: conditionsOf(input.conditions),
        action: checkedAction(input.actionType, input.actionConfig),
        nextRuleId: input.nextRuleId ?? null,
        elseRuleId: input.elseRuleId ?? null,
    };
    return runInPmContext(ctx, async (db) => {
        await AutomationRuleRepository.lockWorkspaceRules(db, ctx);
        await checkRule(db, ctx, null, rule);
        const row = await AutomationRuleRepository.create(db, ctx, {
            ...columnsOf(rule),
            name,
            description: plain(input.description),
            projectId: rule.projectId,
            status: input.status ?? 'DRAFT',
            nextRuleDelayMinutes: input.nextRuleDelayMinutes ?? 0,
            timeoutMinutes: input.timeoutMinutes ?? null,
            priority: input.priority ?? 0,
        });
        await logEvent(db, ctx, {
            action: 'AUTOMATION_RULE_CREATED',
            entityType: 'PmAutomationRule',
            entityId: row.id,
            details: 'An automation rule was made',
            detailsJson: { category: 'entity_lifecycle', entityName: 'PmAutomationRule', operation: 'created' },
            metadata: { projectId: row.projectId, triggerEvent: row.triggerEvent, actionType: row.actionType, status: row.status },
        });
        return toRuleData(row);
    });
}

const stale = (row: RuleRow) => new ConflictError('The rule changed since you read it.', { reason: 'VERSION_CONFLICT', version: row.version, rule: toRuleData(row) });

/** The rule's row under its lock, for a change of the version the person read. */
async function ruleToChange(db: PrismaTx, ctx: RequestContext, id: string, expectedVersion: number | undefined): Promise<RuleRow> {
    if (expectedVersion === undefined) throw new AppError("Send the rule's version in an If-Match header.", 'PRECONDITION_REQUIRED', 428);
    await AutomationRuleRepository.lockWorkspaceRules(db, ctx);
    await AutomationRuleRepository.lockForWrite(db, ctx, id);
    const row = await AutomationRuleRepository.getRow(db, ctx, id);
    if (!row) throw notFound('Automation rule not found');
    if (row.deletedAt) throw new ConflictError('The rule is archived.', { reason: 'RULE_ARCHIVED' });
    if (row.version !== expectedVersion) throw stale(row);
    return row;
}

/** What a change names of a field, or what is stored of it. */
const keeping =
    (input: UpdateAutomationRuleInput) =>
    <K extends keyof UpdateAutomationRuleInput, V>(key: K, stored: V) =>
        input[key] === undefined ? stored : (input[key] as Exclude<UpdateAutomationRuleInput[K], undefined>);

/** The whole rule a change makes, every check passed. */
async function checkedChange(db: PrismaTx, ctx: RequestContext, before: RuleRow, input: UpdateAutomationRuleInput): Promise<PlannedRule> {
    const kept = keeping(input);
    const rule: PlannedRule = {
        projectId: before.projectId,
        triggerEvent: kept('triggerEvent', before.triggerEvent),
        triggerFilter: kept('triggerFilter', before.triggerFilterJson),
        conditions: conditionsOf(kept('conditions', before.conditionJson)),
        action: checkedAction(kept('actionType', before.actionType), kept('actionConfig', storedConfig(before))),
        nextRuleId: kept('nextRuleId', before.nextRuleId),
        elseRuleId: kept('elseRuleId', before.elseRuleId),
    };
    await checkRule(db, ctx, before.id, rule);
    return rule;
}

export async function updateAutomationRule(ctx: RequestContext, id: string, input: UpdateAutomationRuleInput, expectedVersion: number | undefined): Promise<AutomationRuleData> {
    await assertCanManageAutomations(ctx, id);
    return runInPmContext(ctx, async (db) => {
        const before = await ruleToChange(db, ctx, id, expectedVersion);
        const kept = keeping(input);
        const changedFields = Object.keys(input).filter((key) => input[key as keyof UpdateAutomationRuleInput] !== undefined);
        // Only stopping a rule asks nothing of it: it can be stopped whatever has gone since, by whoever manages rules.
        const onlyStops = changedFields.every((field) => field === 'status') && input.status !== 'ENABLED';
        const columns = onlyStops ? {} : columnsOf(await checkedChange(db, ctx, before, input));
        const status = kept('status', before.status);
        const turnedOn = input.status === 'ENABLED' && (before.status !== 'ENABLED' || before.heldAt !== null);
        const after = await AutomationRuleRepository.updateVersioned(db, ctx, id, before.version, {
            ...columns,
            name: plain(input.name) ?? before.name,
            description: input.description === undefined ? before.description : plain(input.description),
            status,
            nextRuleDelayMinutes: kept('nextRuleDelayMinutes', before.nextRuleDelayMinutes),
            timeoutMinutes: kept('timeoutMinutes', before.timeoutMinutes),
            priority: kept('priority', before.priority),
            ...(turnedOn ? { heldAt: null, holdReason: null, consecutiveFailures: 0 } : {}),
        });
        if (!after) throw stale(before);
        await logEvent(db, ctx, {
            action: 'AUTOMATION_RULE_UPDATED',
            entityType: 'PmAutomationRule',
            entityId: id,
            details: 'An automation rule was changed',
            detailsJson: { category: 'entity_lifecycle', entityName: 'PmAutomationRule', operation: 'updated', changedFields },
            metadata: { changedFields, version: after.version },
        });
        if (turnedOn || status !== before.status) {
            const on = status === 'ENABLED';
            await logEvent(db, ctx, {
                action: on ? 'AUTOMATION_RULE_TURNED_ON' : 'AUTOMATION_RULE_TURNED_OFF',
                entityType: 'PmAutomationRule',
                entityId: id,
                details: on ? 'An automation rule was turned on' : 'An automation rule was turned off',
                detailsJson: { category: 'status_change', entityName: 'PmAutomationRule', fromStatus: before.heldAt ? 'held' : before.status, toStatus: status },
                metadata: { ...(turnedOn && before.heldAt ? { tookOffHold: before.holdReason } : {}) },
            });
        }
        return toRuleData(after);
    });
}

/** Archive a rule: it runs no more, nothing follows it, and its executions keep their window. */
export async function archiveAutomationRule(ctx: RequestContext, id: string, expectedVersion: number | undefined, now: Date = new Date()): Promise<{ archived: true }> {
    await assertCanManageAutomations(ctx, id);
    return runInPmContext(ctx, async (db) => {
        const before = await ruleToChange(db, ctx, id, expectedVersion);
        if (!(await AutomationRuleRepository.updateVersioned(db, ctx, id, before.version, { status: 'ARCHIVED', deletedAt: now }))) throw stale(before);
        await logEvent(db, ctx, {
            action: 'AUTOMATION_RULE_ARCHIVED',
            entityType: 'PmAutomationRule',
            entityId: id,
            details: 'An automation rule was archived',
            detailsJson: { category: 'entity_lifecycle', entityName: 'PmAutomationRule', operation: 'deleted' },
            metadata: { fromStatus: before.status },
        });
        return { archived: true as const };
    });
}

// ─── The hourly limits (its decision 622) ─────────────────────────────────

const settingsData = (row: { workspaceHourlyLimit: number; ruleHourlyLimit: number; version: number } | null): AutomationSettingsData => ({
    workspaceHourlyLimit: row?.workspaceHourlyLimit ?? AUTOMATION_DEFAULT_LIMITS.workspaceHourlyLimit,
    ruleHourlyLimit: row?.ruleHourlyLimit ?? AUTOMATION_DEFAULT_LIMITS.ruleHourlyLimit,
    maxWorkspaceHourlyLimit: AUTOMATION_DEFAULT_LIMITS.workspaceHourlyLimit,
    maxRuleHourlyLimit: AUTOMATION_DEFAULT_LIMITS.ruleHourlyLimit,
    version: row?.version ?? 0,
});

export async function getAutomationSettings(ctx: RequestContext): Promise<AutomationSettingsData> {
    await assertCanReadAutomations(ctx);
    return runInPmReadContext(ctx, async (db) => settingsData(await AutomationUsageRepository.settings(db, ctx)));
}

/** Lower the limits, or raise them again up to the module's own; never past those. */
export async function setAutomationSettings(ctx: RequestContext, input: AutomationSettingsInput, expectedVersion: number | undefined): Promise<AutomationSettingsData> {
    await assertCanManageAutomations(ctx);
    if (input.ruleHourlyLimit > input.workspaceHourlyLimit) throw badRequest("A rule's limit cannot be above the workspace's.", { reason: 'LIMITS_INVALID' });
    return runInPmContext(ctx, async (db) => {
        await AutomationRuleRepository.lockWorkspaceRules(db, ctx);
        const before = settingsData(await AutomationUsageRepository.settings(db, ctx));
        // Limits nobody has set have no version to name.
        if (before.version > 0 && expectedVersion === undefined) throw new AppError("Send the limits' version in an If-Match header.", 'PRECONDITION_REQUIRED', 428);
        if (before.version !== (expectedVersion ?? 0)) throw new ConflictError('The limits changed since you read them.', { reason: 'VERSION_CONFLICT', version: before.version });
        const after = settingsData(await AutomationUsageRepository.saveSettings(db, ctx, input));
        await logEvent(db, ctx, {
            action: 'AUTOMATION_SETTINGS_SET',
            entityType: 'TenantAutomationSettings',
            entityId: ctx.tenantId,
            details: "The hourly limits of automation rules were set",
            detailsJson: { category: 'entity_lifecycle', entityName: 'TenantAutomationSettings', operation: 'updated', changedFields: ['workspaceHourlyLimit', 'ruleHourlyLimit'] },
            metadata: { ...input, from: { workspaceHourlyLimit: before.workspaceHourlyLimit, ruleHourlyLimit: before.ruleHourlyLimit } },
        });
        return after;
    });
}
