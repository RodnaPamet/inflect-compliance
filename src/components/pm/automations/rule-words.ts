/**
 * A rule's configuration in words (Islestone modules A35e, A36b, A36c, A38e and 6.3d; Islestone's
 * `rule-words.ts`, sub-phases 5.1b, 5.1d and 5.4b, same licensor): the trigger, its filter, the
 * conditions and the action, as a person reads them. Pure: the translator (of
 * `modules.pm.automations`) and the names come in, so a unit test reads every
 * sentence. Beyond Islestone, a filter's condition names its field and its value
 * in words too, never a field's code or a record's id.
 */
import { parseActionConfig, type SetFieldActionConfig } from '@/lib/pm/automation/action-config';
import { isKnownAutomationEvent } from '@/lib/pm/automation/events';
import { isFilterGroup } from '@/lib/pm/automation/filters';
import type { AutomationRuleData } from '@/lib/pm/automation/types';

export type Translate = (key: string, values?: Record<string, string | number>) => string;

/** What a rule may name by id. */
export type NamedRecord = 'project' | 'team' | 'state' | 'label' | 'type' | 'cycle' | 'milestone' | 'goal' | 'person' | 'firm' | 'list' | 'rule' | 'webhook' | 'chatChannel' | 'agent';
/** Names by id, for whatever the rule names; an unknown id has none. */
export type RuleNames = Readonly<Record<NamedRecord, (id: string) => string | undefined>>;

/** What an event's field holds: a record's id, one of a fixed set of values, or anything else as it is typed. */
export type FieldKind = NamedRecord | 'category' | 'priority' | readonly string[];
const KIND_OF_FIELD: Readonly<Record<string, FieldKind>> = {
    ...Object.fromEntries(['projectId', 'fromProjectId', 'toProjectId'].map((f) => [f, 'project' as const])),
    teamId: 'team',
    typeId: 'type',
    ...Object.fromEntries(['stateId', 'fromStateId', 'toStateId'].map((f) => [f, 'state' as const])),
    ...Object.fromEntries(['stateCategory', 'fromCategory', 'toCategory'].map((f) => [f, 'category' as const])),
    priority: 'priority',
    ...Object.fromEntries(['assigneeId', 'fromAssigneeId', 'toAssigneeId', 'fromUserId', 'toUserId', 'authorUserId', 'signerUserId', 'editorUserId'].map((f) => [f, 'person' as const])),
    ...Object.fromEntries(['fromFirmId', 'toFirmId'].map((f) => [f, 'firm' as const])),
    added: 'label',
    removed: 'label',
    ...Object.fromEntries(['fromCycleId', 'toCycleId'].map((f) => [f, 'cycle' as const])),
    ...Object.fromEntries(['fromMilestoneId', 'toMilestoneId'].map((f) => [f, 'milestone' as const])),
    ...Object.fromEntries(['fromGoalId', 'toGoalId'].map((f) => [f, 'goal' as const])),
    result: ['PASSED', 'FAILED', 'NOT_APPLICABLE'],
    kind: ['TEXT', 'CANVAS'],
    relationType: ['BLOCKS', 'RELATES', 'DUPLICATES'],
    unit: ['POINTS', 'HOURS'],
    channel: ['INTERNAL_FORM', 'PUBLIC_FORM', 'EMAIL'],
    status: ['PENDING', 'ACCEPTED', 'DECLINED', 'MERGED'],
    declineReason: ['NOT_PLANNED', 'OUT_OF_SCOPE', 'SPAM', 'OTHER'],
    changed: ['title', 'description', 'priority', 'startDate', 'dueDate'],
};
/** The kind of a field, or `null` for one whose value is typed. */
export const fieldKind = (field: string): FieldKind | null => (Object.hasOwn(KIND_OF_FIELD, field) ? KIND_OF_FIELD[field]! : null);

/** The trigger's label ("A work item's state is changed"); a name the module no longer knows reads as itself. */
export const triggerWords = (t: Translate, event: string): string => (isKnownAutomationEvent(event) ? t(`events.${event}`) : event);

function valueWords(t: Translate, names: RuleNames, field: string, raw: unknown): string {
    const value = String(raw);
    const kind = fieldKind(field);
    if (kind === null) return value;
    if (typeof kind !== 'string') return kind.includes(value) ? t(`values.${value}`) : value;
    if (kind === 'category') return t(`categories.${value}`);
    if (kind === 'priority') return t(`priorities.${value}`);
    return names[kind](value) ?? t('words.unknown');
}

/** The trigger's filter, one sentence for each condition; an OR or a nested group is counted, not read out. */
export function filterWords(t: Translate, filter: unknown, names: RuleNames): string[] {
    if (filter === null || filter === undefined) return [];
    if (!isFilterGroup(filter)) return [t('words.filterUnreadable')];
    if (filter.logic !== 'AND' || filter.conditions.some(isFilterGroup)) return [t('words.filterGroup', { count: filter.conditions.length })];
    return filter.conditions.flatMap((c) => {
        if (isFilterGroup(c)) return [];
        const value = (Array.isArray(c.value) ? c.value : [c.value]).map((v) => valueWords(t, names, c.field, v)).join(', ');
        return [t('words.filterCondition', { field: t(`fields.${c.field}`), operator: t(`operators.${c.operator}`), value })];
    });
}

/** A rule's own date or schedule in one sentence ("3 days before", "Every Monday, Friday at 08:30"); `null` for a change, which has none. */
export function scheduleWords(t: Translate, { scheduleConfig: s }: Pick<AutomationRuleData, 'scheduleConfig'>): string | null {
    if (!s) return null;
    if (s.kind === 'DATE') {
        if (s.offsetDays === 0) return t('schedule.words.onTheDay');
        return t(s.offsetDays < 0 ? 'schedule.words.daysBefore' : 'schedule.words.daysAfter', { days: Math.abs(s.offsetDays) });
    }
    const { time } = s;
    switch (s.frequency) {
        case 'DAILY':
            return t('schedule.words.daily', { time });
        case 'WORKING_DAYS':
            return t('schedule.words.workingDays', { time });
        case 'WEEKLY':
            return t('schedule.words.weekly', { days: (s.weekdays ?? []).map((d) => t(`schedule.everyWeekday.${d}`)).join(', '), time });
        case 'MONTHLY':
            return s.dayOfMonth === 'LAST' ? t('schedule.words.monthlyLast', { time }) : t('schedule.words.monthly', { day: s.dayOfMonth ?? 1, time });
    }
}

/** How many conditions on the item the rule has. */
export const conditionCount = (conditions: AutomationRuleData['conditions']): number => Object.values(conditions ?? {}).filter((v) => v.length > 0).length;

function setFieldWords(t: Translate, c: SetFieldActionConfig, names: RuleNames): string {
    const field = t(`setFields.${c.field}`);
    const setTo = (record: NamedRecord, id: string | null) => (id === null ? t('words.clearField', { field }) : t('words.setTo', { field, name: names[record](id) ?? t('words.unknown') }));
    switch (c.field) {
        case 'state':
            return setTo('state', c.stateId);
        case 'priority':
            return t('words.setTo', { field, name: t(`priorities.${c.priority}`) });
        case 'startDate':
        case 'dueDate':
            if (c.value.offsetDays !== undefined) return t(c.value.offsetDays < 0 ? 'words.setDateBefore' : 'words.setDateAfter', { field, days: Math.abs(c.value.offsetDays) });
            return c.value.date ? t('words.setTo', { field, name: c.value.date }) : t('words.clearField', { field });
        case 'labels': {
            const namesOf = (ids: readonly string[]) => ids.map((id) => names.label(id) ?? t('words.unknown')).join(', ');
            if (c.remove.length === 0) return t('words.addLabels', { names: namesOf(c.add) });
            if (c.add.length === 0) return t('words.removeLabels', { names: namesOf(c.remove) });
            return t('words.changeLabels', { add: namesOf(c.add), remove: namesOf(c.remove) });
        }
        case 'cycle':
            return setTo('cycle', c.cycleId);
        case 'milestone':
            return setTo('milestone', c.milestoneId);
        case 'goal':
            return setTo('goal', c.goalId);
        case 'waitingOn':
            return setTo('person', c.userId);
        case 'customField':
            return t('words.setCustomField');
    }
}

/** The action in one sentence ("Notify the assignee, Ana"). */
export function actionWords(t: Translate, rule: Pick<AutomationRuleData, 'actionType' | 'actionConfig'>, names: RuleNames): string {
    const action = parseActionConfig(rule.actionType, rule.actionConfig);
    if (!action) return t('words.actionUnreadable');
    const nameOf = (record: NamedRecord, id: string) => names[record](id) ?? t('words.unknown');
    switch (action.actionType) {
        case 'NOTIFY': {
            const { roles, userIds, recipientListIds, chatChannelIds } = action.config;
            const who = [...roles.map((r) => t(`roles.${r}`)), ...userIds.map((id) => nameOf('person', id)), ...recipientListIds.map((id) => nameOf('list', id))];
            const channels = chatChannelIds.map((id) => names.chatChannel(id) ?? t('words.aChatChannel')).join(', ');
            if (who.length === 0) return t('words.postToChannels', { channels });
            return channels ? t('words.notifyChannels', { who: who.join(', '), channels }) : t('words.notify', { who: who.join(', ') });
        }
        case 'CREATE_WORK_ITEM': {
            const project = nameOf('project', action.config.projectId);
            return action.config.title ? t('words.createItem', { title: action.config.title, project }) : t('words.createFromTemplate', { project });
        }
        case 'SET_FIELD':
            return setFieldWords(t, action.config, names);
        case 'ASSIGN': {
            const { assignee } = action.config;
            if (assignee.kind === 'member') return t('words.assignTo', { name: nameOf('person', assignee.userId) });
            return assignee.kind === 'creator' ? t('words.assignCreator') : t('words.unassign');
        }
        case 'ADD_COMMENT':
            return t('words.addComment');
        case 'ADD_REVIEW_STEP': {
            const { name, dueInWorkingDays, memberIds, recipientListIds } = action.config;
            const who = [...memberIds.map((id) => nameOf('person', id)), ...recipientListIds.map((id) => nameOf('list', id))];
            return t('words.addReviewStep', { name, who: who.join(', '), days: dueInWorkingDays });
        }
        case 'WEBHOOK': {
            // Its name is for those who manage webhooks; to the rest it is "a webhook", which is not to say it is gone.
            const name = names.webhook(action.config.webhookId);
            return name ? t('words.callWebhook', { name }) : t('words.callAWebhook');
        }
        case 'HAND_TO_AGENT': {
            const agent = names.agent(action.config.agentId);
            return agent ? t('words.handToAgent', { agent }) : t('words.handToAnAgent');
        }
    }
}

/** The keys a rule acts with, in words ("change work items"). */
export const keyWords = (t: Translate, keys: readonly string[]): string => keys.map((k) => t(`keyWords.${k.replace('.', '_')}`)).join(', ');

export type RuleStatusKey = 'held' | AutomationRuleData['status'];
/** The status a person reads: "On hold" wins over "On", since a held rule runs nothing. */
export const statusKey = (rule: Pick<AutomationRuleData, 'status' | 'held'>): RuleStatusKey => (rule.held ? 'held' : rule.status);
