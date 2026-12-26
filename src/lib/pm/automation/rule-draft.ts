/**
 * The rule builder's draft (Islestone modules A35e, A36b, A36c, A38e and 6.3d;
 * Islestone's `lib/automation/rule-draft.ts`, sub-phases 5.1b, 5.1d and 5.4b, same
 * licensor):
 * what the form holds, read from a saved rule and turned back into the body the
 * routes take. Pure and client-safe; the server parses the body against its own
 * schemas, so nothing here is trusted.
 *
 * The trigger's filter is edited as one AND group of conditions (field,
 * operator, value). A saved filter the form cannot show that way (an OR group, a
 * nested one) is sent back as it is and shown as kept, never rewritten.
 */
import {
    ITEM_ACTION_TYPES,
    parseActionConfig,
    type AutomationActionConfig,
    type AutomationActionTypeName,
    type NotifyRole,
    type REVIEW_STEP_MODES,
    type WORK_ITEM_PRIORITIES,
} from './action-config';
import { actionKeysFor, AUTOMATION_READ_KEYS, conditionKeysFor, saveKeysFor, type AutomationKey } from './action-keys';
import { isKnownAutomationEvent, type AutomationEventName } from './events';
import { isFilterGroup, type FilterCondition, type FilterOperator } from './filters';
import { parseScheduleConfig, scheduleKindFor, type RecurringFrequency, type ScheduleConfig } from './schedule';
import { triggerHasItem } from './trigger-item';
import type { AutomationRuleData, SavableRuleStatus } from './types';

export type Priority = (typeof WORK_ITEM_PRIORITIES)[number];

/** What a rule's words, title or comment may hold for the event's item, handed to a message that shows them as they are typed. */
export const TEXT_PLACEHOLDERS = { key: '{key}', title: '{title}', state: '{state}' } as const;

export interface FilterRow {
    field: string;
    operator: FilterOperator;
    /** As typed; a list operator takes values separated by commas. */
    value: string;
}

export const SET_FIELD_NAMES = ['state', 'priority', 'startDate', 'dueDate', 'labels', 'cycle', 'milestone', 'goal', 'waitingOn', 'customField'] as const;
export type SetFieldName = (typeof SET_FIELD_NAMES)[number];

export interface DateDraft {
    mode: 'date' | 'offset' | 'clear';
    date: string;
    offsetDays: string;
}

/** A rule's own date or schedule, as the form holds it: the parts of the kinds not chosen keep what they were. */
export interface ScheduleDraft {
    when: 'before' | 'on' | 'after';
    /** Days before or after the date, as typed. */
    days: string;
    frequency: RecurringFrequency;
    time: string;
    /** 1 is Monday, 7 Sunday. */
    weekdays: number[];
    /** 1 to 28, or `LAST`. */
    dayOfMonth: string;
}

export interface RuleDraft {
    name: string;
    description: string;
    projectId: string | null;
    triggerEvent: AutomationEventName | '';
    filterRows: FilterRow[];
    /** A saved filter the form does not edit (an OR or a nested group), sent back unchanged. */
    filterKept: unknown;
    schedule: ScheduleDraft;
    conditions: Record<string, string[]>;
    actionType: AutomationActionTypeName;
    notify: { words: string; userIds: string[]; recipientListIds: string[]; roles: NotifyRole[]; chatChannelIds: string[] };
    /** The draft came from a template that posts to a Slack channel, so it asks for one (A38e). */
    channelWanted?: boolean;
    createItem: {
        projectId: string;
        templateId: string;
        typeId: string;
        title: string;
        stateId: string;
        priority: Priority | '';
        assigneeId: string;
        labelIds: string[];
        dueInDays: string;
        asSubItem: boolean;
    };
    setField: {
        field: SetFieldName;
        stateId: string;
        priority: Priority;
        date: DateDraft;
        add: string[];
        remove: string[];
        /** A cycle, milestone, goal or person; '' clears. */
        targetId: string;
        fieldId: string;
        /** A custom field's value, as the field's control holds it. */
        fieldValue: unknown;
    };
    assign: { kind: 'member' | 'creator' | 'nobody'; userId: string };
    comment: { body: string };
    reviewStep: { name: string; mode: (typeof REVIEW_STEP_MODES)[number]; dueInWorkingDays: string; memberIds: string[]; recipientListIds: string[] };
    webhook: { webhookId: string };
    handToAgent: { agentId: string; text: string };
    nextRuleId: string;
    elseRuleId: string;
    nextRuleDelayMinutes: string;
    timeoutMinutes: string;
    priority: string;
    status: SavableRuleStatus;
}

export function emptyDraft(): RuleDraft {
    return {
        name: '',
        description: '',
        projectId: null,
        triggerEvent: '',
        filterRows: [],
        filterKept: null,
        schedule: { when: 'before', days: '1', frequency: 'WEEKLY', time: '09:00', weekdays: [1], dayOfMonth: '1' },
        conditions: {},
        actionType: 'NOTIFY',
        notify: { words: '', userIds: [], recipientListIds: [], roles: [], chatChannelIds: [] },
        createItem: { projectId: '', templateId: '', typeId: '', title: '', stateId: '', priority: '', assigneeId: '', labelIds: [], dueInDays: '', asSubItem: false },
        setField: { field: 'state', stateId: '', priority: 'MEDIUM', date: { mode: 'offset', date: '', offsetDays: '0' }, add: [], remove: [], targetId: '', fieldId: '', fieldValue: null },
        assign: { kind: 'member', userId: '' },
        comment: { body: '' },
        reviewStep: { name: '', mode: 'ALL', dueInWorkingDays: '3', memberIds: [], recipientListIds: [] },
        webhook: { webhookId: '' },
        handToAgent: { agentId: '', text: '' },
        nextRuleId: '',
        elseRuleId: '',
        nextRuleDelayMinutes: '0',
        timeoutMinutes: '',
        priority: '0',
        status: 'DRAFT',
    };
}

// ─── A saved rule as the form holds it ────────────────────────────────────

/** The conditions of a filter that is one flat AND group, else `null`. */
function flatConditions(filter: unknown): FilterCondition[] | null {
    if (!isFilterGroup(filter) || filter.logic !== 'AND') return null;
    const flat = filter.conditions.filter((c): c is FilterCondition => !isFilterGroup(c));
    return flat.length === filter.conditions.length ? flat : null;
}

const valueText = (v: unknown): string => (Array.isArray(v) ? v.map(String).join(', ') : v === null || v === undefined ? '' : String(v));

function dateDraftOf(v: { date?: string | null; offsetDays?: number }): DateDraft {
    if (v.offsetDays !== undefined) return { mode: 'offset', date: '', offsetDays: String(v.offsetDays) };
    if (v.date === null) return { mode: 'clear', date: '', offsetDays: '0' };
    return { mode: 'date', date: v.date ?? '', offsetDays: '0' };
}

function scheduleDraftOf(before: ScheduleDraft, schedule: ScheduleConfig): ScheduleDraft {
    if (schedule.kind === 'DATE') {
        const { offsetDays: n } = schedule;
        return { ...before, when: n === 0 ? 'on' : n < 0 ? 'before' : 'after', days: String(Math.abs(n) || 1) };
    }
    const { frequency, time, weekdays, dayOfMonth } = schedule;
    return { ...before, frequency, time, weekdays: weekdays ? [...weekdays] : before.weekdays, dayOfMonth: dayOfMonth === undefined ? before.dayOfMonth : String(dayOfMonth) };
}

export function draftFromRule(rule: AutomationRuleData): RuleDraft {
    const d = emptyDraft();
    d.name = rule.name;
    d.description = rule.description ?? '';
    d.projectId = rule.projectId;
    d.triggerEvent = isKnownAutomationEvent(rule.triggerEvent) ? rule.triggerEvent : '';
    if (rule.triggerFilter !== null && rule.triggerFilter !== undefined) {
        const flat = flatConditions(rule.triggerFilter);
        if (flat) d.filterRows = flat.map((c) => ({ field: c.field, operator: c.operator, value: valueText(c.value) }));
        else d.filterKept = rule.triggerFilter;
    }
    d.conditions = Object.fromEntries(Object.entries(rule.conditions ?? {}).map(([k, v]) => [k, [...v]]));
    if (rule.scheduleConfig) d.schedule = scheduleDraftOf(d.schedule, rule.scheduleConfig);
    d.actionType = rule.actionType;
    const action = parseActionConfig(rule.actionType, rule.actionConfig);
    if (action) applyAction(d, action);
    d.nextRuleId = rule.nextRuleId ?? '';
    d.elseRuleId = rule.elseRuleId ?? '';
    d.nextRuleDelayMinutes = String(rule.nextRuleDelayMinutes);
    d.timeoutMinutes = rule.timeoutMinutes === null ? '' : String(rule.timeoutMinutes);
    d.priority = String(rule.priority);
    d.status = rule.status === 'ARCHIVED' ? 'DRAFT' : rule.status;
    return d;
}

function applyAction(d: RuleDraft, action: AutomationActionConfig): void {
    switch (action.actionType) {
        case 'NOTIFY': {
            const { words, userIds, recipientListIds, roles, chatChannelIds } = action.config;
            d.notify = { words, userIds: [...userIds], recipientListIds: [...recipientListIds], roles: [...roles], chatChannelIds: [...chatChannelIds] };
            return;
        }
        case 'CREATE_WORK_ITEM': {
            const c = action.config;
            d.createItem = {
                projectId: c.projectId,
                templateId: c.templateId ?? '',
                typeId: c.typeId ?? '',
                title: c.title ?? '',
                stateId: c.stateId ?? '',
                priority: c.priority ?? '',
                assigneeId: c.assigneeId ?? '',
                labelIds: [...(c.labelIds ?? [])],
                dueInDays: c.dueInDays === undefined ? '' : String(c.dueInDays),
                asSubItem: c.asSubItem === true,
            };
            return;
        }
        case 'SET_FIELD': {
            const c = action.config;
            const s = { ...d.setField, field: c.field };
            if (c.field === 'state') s.stateId = c.stateId;
            else if (c.field === 'priority') s.priority = c.priority;
            else if (c.field === 'startDate' || c.field === 'dueDate') s.date = dateDraftOf(c.value);
            else if (c.field === 'labels') {
                s.add = [...c.add];
                s.remove = [...c.remove];
            } else if (c.field === 'cycle') s.targetId = c.cycleId ?? '';
            else if (c.field === 'milestone') s.targetId = c.milestoneId ?? '';
            else if (c.field === 'goal') s.targetId = c.goalId ?? '';
            else if (c.field === 'waitingOn') s.targetId = c.userId ?? '';
            else {
                s.fieldId = c.fieldId;
                s.fieldValue = c.value ?? null;
            }
            d.setField = s;
            return;
        }
        case 'ASSIGN': {
            const { assignee } = action.config;
            d.assign = { kind: assignee.kind, userId: assignee.kind === 'member' ? assignee.userId : '' };
            return;
        }
        case 'ADD_COMMENT':
            d.comment = { body: action.config.body };
            return;
        case 'ADD_REVIEW_STEP': {
            const { name, mode, dueInWorkingDays, memberIds, recipientListIds } = action.config;
            d.reviewStep = { name, mode, dueInWorkingDays: String(dueInWorkingDays), memberIds: [...memberIds], recipientListIds: [...recipientListIds] };
            return;
        }
        case 'WEBHOOK':
            d.webhook = { webhookId: action.config.webhookId };
            return;
        case 'HAND_TO_AGENT':
            d.handToAgent = { ...action.config };
            return;
    }
}

// ─── The form as the routes take it ───────────────────────────────────────

function filterValue(row: FilterRow): FilterCondition['value'] {
    const raw = row.value.trim();
    if (row.operator === 'in' || row.operator === 'not_in') return raw.split(',').map((v) => v.trim()).filter((v) => v.length > 0);
    if (row.operator === 'gt' || row.operator === 'lt') {
        const n = Number(raw);
        return Number.isNaN(n) ? raw : n;
    }
    if (raw === 'true') return true;
    if (raw === 'false') return false;
    return raw;
}

function intOr(raw: string, otherwise: number): number {
    const n = Number.parseInt(raw.trim(), 10);
    return Number.isNaN(n) ? otherwise : n;
}

function dateTarget(d: DateDraft): { date?: string | null; offsetDays?: number } {
    if (d.mode === 'clear') return { date: null };
    return d.mode === 'date' ? { date: d.date } : { offsetDays: intOr(d.offsetDays, 0) };
}

/** The schedule the draft's trigger takes, as the server does: `null` for a change, which takes none. */
export function scheduleConfigOf(d: RuleDraft): ScheduleConfig | null {
    const s = d.schedule;
    const kind = scheduleKindFor(d.triggerEvent);
    if (kind === null) return null;
    if (kind === 'DATE') {
        const days = Math.abs(intOr(s.days, 0));
        return { kind, offsetDays: s.when === 'on' ? 0 : s.when === 'before' ? -days : days };
    }
    return {
        kind,
        frequency: s.frequency,
        time: s.time,
        ...(s.frequency === 'WEEKLY' ? { weekdays: [...new Set(s.weekdays)].sort((a, b) => a - b) } : {}),
        ...(s.frequency === 'MONTHLY' ? { dayOfMonth: s.dayOfMonth === 'LAST' ? ('LAST' as const) : intOr(s.dayOfMonth, 1) } : {}),
    };
}

/** Would the schedule be taken? Days before or after a date left empty, or 0, are never read as "on the day". */
function scheduleHolds(d: RuleDraft): boolean {
    const schedule = scheduleConfigOf(d);
    if (schedule === null) return true;
    if (schedule.kind === 'DATE' && d.schedule.when !== 'on' && schedule.offsetDays === 0) return false;
    return parseScheduleConfig(schedule) !== null;
}

function setFieldConfig(s: RuleDraft['setField']): unknown {
    const target = s.targetId || null;
    switch (s.field) {
        case 'state':
            return { field: 'state', stateId: s.stateId };
        case 'priority':
            return { field: 'priority', priority: s.priority };
        case 'startDate':
        case 'dueDate':
            return { field: s.field, value: dateTarget(s.date) };
        case 'labels':
            return { field: 'labels', add: s.add, remove: s.remove };
        case 'cycle':
            return { field: 'cycle', cycleId: target };
        case 'milestone':
            return { field: 'milestone', milestoneId: target };
        case 'goal':
            return { field: 'goal', goalId: target };
        case 'waitingOn':
            return { field: 'waitingOn', userId: target };
        case 'customField':
            return { field: 'customField', fieldId: s.fieldId, value: s.fieldValue ?? null };
    }
}

/** The action's settings as the server takes them. */
export function actionConfigOf(d: RuleDraft): unknown {
    switch (d.actionType) {
        case 'NOTIFY':
            return { ...d.notify, words: d.notify.words.trim() };
        case 'CREATE_WORK_ITEM': {
            const c = d.createItem;
            return {
                projectId: c.projectId,
                ...(c.templateId ? { templateId: c.templateId } : {}),
                ...(c.typeId ? { typeId: c.typeId } : {}),
                ...(c.title.trim() ? { title: c.title.trim() } : {}),
                ...(c.stateId ? { stateId: c.stateId } : {}),
                ...(c.priority ? { priority: c.priority } : {}),
                ...(c.assigneeId ? { assigneeId: c.assigneeId } : {}),
                ...(c.labelIds.length > 0 ? { labelIds: c.labelIds } : {}),
                ...(c.dueInDays.trim() ? { dueInDays: intOr(c.dueInDays, 0) } : {}),
                ...(c.asSubItem ? { asSubItem: true } : {}),
            };
        }
        case 'SET_FIELD':
            return setFieldConfig(d.setField);
        case 'ASSIGN':
            return { assignee: d.assign.kind === 'member' ? { kind: 'member', userId: d.assign.userId } : { kind: d.assign.kind } };
        case 'ADD_COMMENT':
            return { body: d.comment.body.trim() };
        case 'ADD_REVIEW_STEP':
            return { ...d.reviewStep, name: d.reviewStep.name.trim(), dueInWorkingDays: intOr(d.reviewStep.dueInWorkingDays, 0) };
        case 'WEBHOOK':
            return { webhookId: d.webhook.webhookId };
        case 'HAND_TO_AGENT':
            return { agentId: d.handToAgent.agentId, text: d.handToAgent.text.trim() };
    }
}

/** The parsed action, or `null` while the form does not yet make one. */
export const draftAction = (d: RuleDraft): AutomationActionConfig | null => parseActionConfig(d.actionType, actionConfigOf(d));

const usedConditions = (d: RuleDraft) => Object.fromEntries(Object.entries(d.conditions).filter(([, v]) => v.length > 0));

/** A key as a person reads it, and as the page's held keys name it ("pm_work_items.edit"). */
export const keyName = ([domain, action]: AutomationKey): string => `${domain}.${action}`;

/**
 * The keys the rule's action acts with, and those the saver lacks (its owner
 * decision 617): the save asks the action's keys, the reads every execution
 * makes and those its conditions name, so all three are asked here, of whoever
 * points a rule at a webhook or a chat channel the right to manage those, and of
 * whoever names an agent the right to hand work to one.
 */
export function draftKeys(d: RuleDraft, held: readonly string[]): { needs: string[]; missing: string[] } {
    const action = draftAction(d);
    const needs = action ? actionKeysFor(action).map(keyName) : [];
    const asked = [...(action ? saveKeysFor(action).map(keyName) : []), ...[...AUTOMATION_READ_KEYS, ...conditionKeysFor(usedConditions(d))].map(keyName)];
    return { needs, missing: [...new Set(asked)].filter((k) => !held.includes(k)) };
}

/** The body the create and change routes take. */
export interface RuleSaveBody {
    name: string;
    description: string | null;
    /** On a create only: a rule's project is fixed once it is made. */
    projectId?: string | null;
    triggerEvent: string;
    triggerFilter: unknown;
    conditions: Record<string, string[]> | null;
    scheduleConfig: ScheduleConfig | null;
    actionType: AutomationActionTypeName;
    actionConfig: unknown;
    nextRuleId: string | null;
    elseRuleId: string | null;
    nextRuleDelayMinutes: number;
    timeoutMinutes: number | null;
    priority: number;
    status: SavableRuleStatus;
}

export function draftToBody(d: RuleDraft, opts: { includeProject: boolean }): RuleSaveBody {
    const rows = d.filterRows.filter((r) => r.field.trim().length > 0);
    const conditions = usedConditions(d);
    return {
        name: d.name.trim(),
        description: d.description.trim() || null,
        ...(opts.includeProject ? { projectId: d.projectId } : {}),
        triggerEvent: d.triggerEvent,
        triggerFilter: d.filterKept ?? (rows.length > 0 ? { logic: 'AND', conditions: rows.map((r) => ({ field: r.field.trim(), operator: r.operator, value: filterValue(r) })) } : null),
        conditions: Object.keys(conditions).length > 0 ? conditions : null,
        scheduleConfig: scheduleConfigOf(d),
        actionType: d.actionType,
        actionConfig: actionConfigOf(d),
        nextRuleId: d.nextRuleId || null,
        elseRuleId: d.elseRuleId || null,
        nextRuleDelayMinutes: intOr(d.nextRuleDelayMinutes, 0),
        timeoutMinutes: d.timeoutMinutes.trim() ? intOr(d.timeoutMinutes, 15) : null,
        priority: intOr(d.priority, 0),
        status: d.status,
    };
}

/** A cycle is a team's, so only the workspace's rules hear one start or end. */
export const triggerIsWorkspaceOnly = (event: string): boolean => event === 'CYCLE_STARTED' || event === 'CYCLE_COMPLETED';

export type DraftProblem = 'name' | 'trigger' | 'triggerNeedsWorkspace' | 'schedule' | 'action' | 'conditionsNeedItem' | 'actionNeedsItem' | 'rolesNeedItem' | 'createElsewhere' | 'chatChannel' | 'agent';

/** What stops the form from saving, by its message key under `builder.problems`. */
export function draftProblems(d: RuleDraft): DraftProblem[] {
    const out: DraftProblem[] = [];
    if (!d.name.trim()) out.push('name');
    if (!d.triggerEvent) out.push('trigger');
    if (triggerIsWorkspaceOnly(d.triggerEvent) && d.projectId) out.push('triggerNeedsWorkspace');
    if (!scheduleHolds(d)) out.push('schedule');
    const channelMissing = d.channelWanted === true && d.actionType === 'NOTIFY' && d.notify.chatChannelIds.length === 0;
    if (channelMissing) out.push('chatChannel');
    else if (d.actionType === 'HAND_TO_AGENT' && !d.handToAgent.agentId) out.push('agent');
    else if (!draftAction(d)) out.push('action');
    if (d.actionType === 'CREATE_WORK_ITEM' && d.projectId && d.createItem.projectId && d.createItem.projectId !== d.projectId) out.push('createElsewhere');
    if (d.triggerEvent && !triggerHasItem(d.triggerEvent)) {
        if (Object.keys(usedConditions(d)).length > 0) out.push('conditionsNeedItem');
        if (ITEM_ACTION_TYPES.has(d.actionType)) out.push('actionNeedsItem');
        if (d.actionType === 'NOTIFY' && d.notify.roles.length > 0) out.push('rolesNeedItem');
    }
    return out;
}
