/**
 * What a list of work items can be filtered by, and what each value is called
 * (roadmap 7.3). The list's filter bar (`filter-defs.ts`), the assistant's tool
 * that shows a list, and the words below its answer all ask here, so a filter
 * the bar offers is one a sentence can ask for, under the same name.
 *
 * EVERY option comes from the view configuration, the member roster and the
 * agents in use, as the reader may see them, never from the loaded rows: with
 * cursor pages those are a subset, and an option list built from them would
 * shrink as pages load. Client-safe.
 */
import type { DelegateInUse } from '@/lib/pm/delegate/types';
import { firmKey } from '@/lib/pm/firms/firm';

import { customFieldFilterKey, customFieldFilterParam, fieldIdOfFilterKey, NO_VALUE, type CustomFieldType } from './custom-fields';
import { PRIORITY_ORDER, WORKFLOW_STATE_CATEGORIES, type Member, type MemberAway, type ViewState, type WorkItemViewConfig } from './types';
import type { VIEW_FILTER_KEYS } from './view-keys';

export type ListWords = (key: string, values?: Record<string, string | number>) => string;
export type ListFilterKey = (typeof VIEW_FILTER_KEYS)[number];

export interface ListScope {
    /** The view's own project, when it shows one (no project filter then). */
    projectId?: string;
    /** The one team the view's states belong to (a project's), else none. */
    teamId?: string;
    /** The view fixes the assignee (My Work): no assignee filter. */
    fixedAssignee?: boolean;
    /** The view is one cycle's (A6c): no cycle filter. */
    fixedCycle?: boolean;
    /** The view is one milestone's (A7b): no milestone filter. */
    fixedMilestone?: boolean;
}

/** One value of a filter: a record, or a fixed word such as `none`. */
export interface ListChoice {
    readonly value: string;
    /** The record's own name, `null` where it has none; absent for a fixed word. */
    readonly name?: string | null;
    /** A member's address, shown where they have no name. */
    readonly email?: string;
    /** A cycle's number, its name where nobody gave it one. */
    readonly number?: number;
    /** A project's key. */
    readonly key?: string;
    /** What tells two records of one name apart: a cycle's or a label's team, a milestone's project, a person's firm. */
    readonly of?: string;
    readonly archived?: true;
    /** A person nothing new is given to, whose work is still found by their name (8.1d). */
    readonly away?: MemberAway;
    /** An address may name what was deleted since, or what the reader may not see: both read alike. */
    readonly gone?: true;
}

export interface ListFilter {
    /** One of the list's keys, or a custom field's `cf.<id>`. */
    readonly key: string;
    /** Takes one value at a time. */
    readonly single?: true;
    /** The custom field behind a `cf.<id>` key. */
    readonly field?: { readonly name: string; readonly type: CustomFieldType };
    readonly options: readonly ListChoice[];
}

/** The filters' own names, under `modules.pm.workItems`. */
const FILTER_WORDS = {
    stateCategory: 'filters.category',
    stateId: 'filters.state',
    priority: 'filters.priority',
    typeId: 'filters.type',
    labelId: 'filters.label',
    assigneeId: 'filters.assignee',
    projectId: 'filters.project',
    cycleId: 'filters.cycle',
    milestoneId: 'filters.milestone',
    waitingOnId: 'filters.waitingOn',
    reviewerId: 'filters.reviewer',
    delegate: 'filters.delegate',
    goalId: 'filters.goal',
    initiativeId: 'filters.initiative',
    due: 'filters.due',
} as const satisfies Record<ListFilterKey, string>;

/** What the fixed words of each filter are called there. */
const FIXED_WORDS: Readonly<Partial<Record<ListFilterKey, Readonly<Record<string, string>>>>> = {
    assigneeId: { none: 'filters.unassigned' },
    waitingOnId: { none: 'filters.waitingOnNobody' },
    delegate: { any: 'filters.anyDelegate', none: 'filters.noDelegate' },
    cycleId: { current: 'filters.currentCycle', none: 'filters.noCycle' },
    milestoneId: { none: 'filters.noMilestone' },
    due: { overdue: 'filters.overdue', next7d: 'filters.next7d' },
};
const FIELD_WORDS: Readonly<Record<string, string>> = {
    [NO_VALUE]: 'customFields.noValue',
    empty: 'customFields.noValue',
    set: 'customFields.hasValue',
    checked: 'customFields.checked',
    unchecked: 'customFields.unchecked',
};

const own = (words: Readonly<Record<string, string>> | undefined, value: string): string | undefined => (words && Object.hasOwn(words, value) ? words[value] : undefined);

/** Whether a filter reads `value` as a word of its own, and not as a record's id. */
export const isFixedWord = (key: string, value: string): boolean => key === 'stateCategory' || key === 'priority' || own(fieldIdOfFilterKey(key) ? FIELD_WORDS : FIXED_WORDS[key as ListFilterKey], value) !== undefined;

/** What a filter is called: a custom field by its own name. */
export function filterLabel(t: ListWords, filter: Pick<ListFilter, 'key' | 'field'>): string {
    return filter.field ? filter.field.name : t(FILTER_WORDS[filter.key as ListFilterKey]);
}

/** What one value is called in the filter bar. */
export function choiceLabel(t: ListWords, key: string, choice: ListChoice): string {
    const { value, name, email, number, of, away } = choice;
    if (key === 'stateCategory') return t(`category.${value}`);
    if (key === 'priority') return t(`priority.${value}`);
    const fixed = fieldIdOfFilterKey(key) ? own(FIELD_WORDS, value) : own(FIXED_WORDS[key as ListFilterKey], value);
    if (fixed !== undefined && name === undefined) return t(fixed);
    if (key === 'delegate') return name ?? t('delegateList.removedAgent');
    // Of somebody deactivated only a name is given, and an account may have none.
    const called = name || (number === undefined ? email || (away === undefined ? value : t('detail.unknownMember')) : t('cycle.numbered', { number }));
    // A label's team is only asked where two are called the same.
    const apart = of !== undefined && key !== 'labelId' ? `${called} · ${of}` : called;
    return away === undefined || away === 'NOT_SAID' ? apart : t(`people.${away}`, { name: apart });
}

const member = (m: Member): ListChoice => ({ value: m.id, name: m.name?.trim() || null, email: m.email, ...(m.firm ? { of: m.firm } : {}), ...(m.away ? { away: m.away } : {}) });
const none: ListChoice = { value: 'none' };

/** Each team's states by category, in the category order, keeping the workflow's own order inside a category. */
export function statesByTeam(states: readonly ViewState[]): Map<string, ViewState[]> {
    const byTeam = new Map<string, ViewState[]>();
    for (const s of states) byTeam.set(s.teamId, [...(byTeam.get(s.teamId) ?? []), s]);
    const rank = new Map<string, number>(WORKFLOW_STATE_CATEGORIES.map((c, i) => [c, i]));
    // A sort keeps the order of equals.
    for (const list of byTeam.values()) list.sort((a, b) => (rank.get(a.category) ?? 0) - (rank.get(b.category) ?? 0));
    return byTeam;
}

/** The filters a view of this scope offers, in the order its bar has them. */
export function listFilters(config: WorkItemViewConfig, members: readonly Member[], delegates: readonly DelegateInUse[], scope: ListScope): ListFilter[] {
    const people = members.map(member);
    const teamName = new Map(config.teams.map((x) => [x.id, x.name]));
    const filters: ListFilter[] = [{ key: 'stateCategory', options: WORKFLOW_STATE_CATEGORIES.map((value) => ({ value })) }];
    if (scope.teamId) filters.push({ key: 'stateId', options: (statesByTeam(config.states).get(scope.teamId) ?? []).map((s) => ({ value: s.id, name: s.name })) });
    filters.push(
        { key: 'priority', options: PRIORITY_ORDER.map((value) => ({ value })) },
        { key: 'typeId', options: config.types.map((ty) => ({ value: ty.id, name: ty.name })) },
        {
            key: 'labelId',
            options: config.labels
                .filter((l) => !scope.teamId || l.teamId === null || l.teamId === scope.teamId)
                .map((l) => ({ value: l.id, name: l.name, ...(l.teamId === null ? {} : { of: teamName.get(l.teamId) ?? '' }) })),
        },
    );
    if (!scope.fixedAssignee) filters.push({ key: 'assigneeId', options: [none, ...people] });
    // A10a: whom an item waits on, or nobody; 8.4h: or the firm, a retired one too, which items may still wait on.
    const firms = (config.firms ?? []).map((f) => ({ value: firmKey(f.id), name: f.name, ...(f.retired ? { archived: true as const } : {}) }));
    filters.push({ key: 'waitingOnId', options: [none, ...people, ...firms] });
    // A13d: items whose open review step still asks a person.
    filters.push({ key: 'reviewerId', options: people });
    // 6.3b: the agent an item is handed to, from the agents items name now.
    filters.push({ key: 'delegate', options: [{ value: 'any' }, none, ...delegates.map((a) => ({ value: a.id, name: a.name }))] });
    if (!scope.projectId) filters.push({ key: 'projectId', options: config.projects.map((p) => ({ value: p.id, name: p.name, key: p.keyPrefix, ...(p.archived ? { archived: true as const } : {}) })) });
    // A6c: the current cycle, no cycle, or the scope's cycles that take items
    // (every team's on a workspace-wide page).
    if (!scope.fixedCycle && config.cycles.length > 0) {
        const cycles = config.cycles.filter((c) => c.status !== 'completed' && (!scope.teamId || c.teamId === scope.teamId));
        filters.push({
            key: 'cycleId',
            options: [{ value: 'current' }, none, ...cycles.map((c) => ({ value: c.id, name: c.name?.trim() || null, number: c.number, ...(scope.teamId ? {} : { of: teamName.get(c.teamId) ?? '' }) }))],
        });
    }
    // A7b: no milestone, or the scope's milestones (every visible project's on a
    // page across projects, named with the project's key).
    const milestones = config.milestones.filter((m) => !scope.projectId || m.projectId === scope.projectId);
    if (!scope.fixedMilestone && milestones.length > 0) {
        const keyOf = new Map(config.projects.map((p) => [p.id, p.keyPrefix]));
        filters.push({ key: 'milestoneId', options: [none, ...milestones.map((m) => ({ value: m.id, name: m.name, ...(scope.projectId ? {} : { of: keyOf.get(m.projectId) ?? '' }) }))] });
    }
    // A16c: a goal (its live subtree, through a project's initiative or the
    // item's own goal) and an initiative (its projects): none without `pm_goals.view`.
    if (config.goals?.length) filters.push({ key: 'goalId', options: config.goals.map((g) => ({ value: g.id, name: g.title })) });
    if (config.initiatives?.length) filters.push({ key: 'initiativeId', options: config.initiatives.map((i) => ({ value: i.id, name: i.name })) });
    filters.push({ key: 'due', single: true, options: [{ value: 'overdue' }, { value: 'next7d' }] });
    // A5c: one per live custom field of the page's project (the configuration
    // carries fields only on a project's page). `listQueryOf` turns the values
    // into the list's query.
    for (const { id, name, type, archived, options } of config.customFields) {
        if (archived) continue;
        const key = customFieldFilterKey(id);
        const field = { name, type };
        const noValue = { value: NO_VALUE };
        if (type === 'SELECT' || type === 'MULTI_SELECT') filters.push({ key, field, options: [...options.map((o) => ({ value: o.id, name: o.name })), noValue] });
        else if (type === 'PERSON') filters.push({ key, field, options: [...people, noValue] });
        else if (type === 'CHECKBOX') filters.push({ key, field, single: true, options: [{ value: 'checked' }, { value: 'unchecked' }] });
        else filters.push({ key, field, single: true, options: [{ value: 'set' }, { value: 'empty' }] });
    }
    return filters;
}

/**
 * A view's filters, as the page and a saved view hold them, in the names of the
 * list's query: values joined with commas, a field's condition apart. A field
 * whose type is not known here is left out, never sent half read.
 */
export function listQueryOf(filters: Readonly<Record<string, readonly string[]>>, typeOf: (fieldId: string) => CustomFieldType | undefined): { filters: Partial<Record<ListFilterKey, string>>; customFields: Record<string, string> } {
    const joined: Record<string, string> = {};
    const customFields: Record<string, string> = {};
    for (const [key, values] of Object.entries(filters)) {
        if (!values.length) continue;
        const fieldId = fieldIdOfFilterKey(key);
        if (!fieldId) {
            joined[key] = values.join(',');
            continue;
        }
        const type = typeOf(fieldId);
        const param = type ? customFieldFilterParam(type, values) : undefined;
        if (param) customFields[fieldId] = param;
    }
    return { filters: joined, customFields };
}
