/**
 * A list somebody asked for in their own words, as the filters a saved view
 * stores (roadmap 7.3). Pure.
 *
 * The model reads the sentence and says which filter each part of it is, with
 * the names as the person said them. Everything after that is decided here: a
 * name is looked up among what the list's own filter bar offers this person
 * (`listFilters`), and nothing is guessed. A name nobody has, one that two
 * records share, and a filter the page does not have come back as `unclear`,
 * with what it could be, and then there is no list. What the person may not see
 * is not among the choices, so its name reads as one nobody has.
 *
 * A single status and a custom field are filters of a project's own page alone:
 * every team names its own statuses, and fields belong to a project.
 */
import type { DelegateInUse } from '@/lib/pm/delegate/types';
import { foldValue } from '@/lib/pm/import/csv-mapping';
import { CUSTOM_FIELD_TYPE_SPECS, customFieldOrder, type CustomFieldTypeSpec } from '@/lib/pm/work-items/custom-fields';
import type { ListLayout, ListView } from '@/lib/pm/work-items/list-address';
import { listFilters, type ListChoice, type ListFilter, type ListFilterKey } from '@/lib/pm/work-items/list-choices';
import { isListSort } from '@/lib/pm/work-items/list-sorts';
import type { ListNote } from '@/lib/pm/work-items/list-words';
import { WORKFLOW_STATE_CATEGORIES, type Member, type ViewProject, type WorkflowStateCategory, type WorkItemPriority, type WorkItemViewConfig } from '@/lib/pm/work-items/types';
import { VIEW_FILTER_KEYS } from '@/lib/pm/work-items/view-keys';

/** The groups of statuses a person speaks of, `open` being everything neither done nor cancelled. */
export const STATUS_GROUPS = {
    open: ['BACKLOG', 'UNSTARTED', 'STARTED'],
    backlog: ['BACKLOG'],
    not_started: ['UNSTARTED'],
    in_progress: ['STARTED'],
    done: ['DONE'],
    cancelled: ['CANCELLED'],
} as const satisfies Record<string, readonly WorkflowStateCategory[]>;
export type StatusGroup = keyof typeof STATUS_GROUPS;

/** The list keeps two filters by date. A calendar week is neither, so it becomes the next 7 days, and the answer says so. */
export const DUE_ASKED = { overdue: 'overdue', next_7_days: 'next7d', this_week: 'next7d' } as const;
export type DueAsked = keyof typeof DUE_ASKED;

/** The filters that take names, by what a person calls them. */
const NAMED = {
    project: 'projectId',
    type: 'typeId',
    label: 'labelId',
    assignee: 'assigneeId',
    waitingOn: 'waitingOnId',
    reviewer: 'reviewerId',
    agent: 'delegate',
    cycle: 'cycleId',
    milestone: 'milestoneId',
    goal: 'goalId',
    initiative: 'initiativeId',
    status: 'stateId',
} as const satisfies Record<string, ListFilterKey>;
export type NamedFilter = keyof typeof NAMED;

/** The board's lanes by what the tool calls them. */
export const GROUPS = { assignee: 'assignee', priority: 'priority', type: 'type', label: 'label', project: 'project', cycle: 'cycle', milestone: 'milestone', waiting_on: 'waitingOn' } as const;

export type AskedList = Partial<Record<NamedFilter, string[]>> & {
    statusGroup?: StatusGroup[];
    priority?: WorkItemPriority[];
    due?: DueAsked;
    /** `Severity = High`, one value each. */
    fields?: string[];
    words?: string;
    sort?: string;
    groupBy?: string;
    layout?: ListLayout;
    /** What the person asked for that no filter says, in their words. */
    leftOut: string[];
};

/** What the person who asks may see, as the page they would open reads it. */
export interface ListGround {
    config: WorkItemViewConfig;
    members: readonly Member[];
    delegates: readonly DelegateInUse[];
    me: string;
}

export type WhyUnclear =
    /** Nobody and nothing this person may see is called that. */
    | 'UNKNOWN'
    /** More than one is. */
    | 'SEVERAL'
    /** A filter of a project's own page, and not exactly one project was named. */
    | 'ONE_PROJECT'
    /** There is nothing of the kind to filter by. */
    | 'NO_FILTER'
    /** A text, a number, a date or a link is filtered only by whether it is there. */
    | 'PRESENCE_ONLY'
    /** The filter takes one value at a time. */
    | 'ONE_VALUE'
    /** The list cannot be sorted or grouped by this field. */
    | 'NOT_BY_THIS';

export interface Unclear {
    /** The argument, by the tool's name for it. */
    filter: string;
    said: string;
    why: WhyUnclear;
    couldBe: ListChoice[];
    /** How many more there are than `couldBe` names. */
    more: number;
}

export type ListRequest =
    | { kind: 'UNCLEAR'; unclear: Unclear[] }
    /** Nothing asked for is something the list filters by. */
    | { kind: 'NOTHING' }
    | { kind: 'LIST'; view: ListView; notes: ListNote[]; project: ViewProject | null };

/** The names an answer offers for one that is not clear. */
export const COULD_BE_MAX = 8;

const wordsOf = (text: string): string[] => foldValue(text).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
/** Everything a record may be called by: its name, its key, its address, and a cycle's number. */
const namesOf = ({ name, key, email, number }: ListChoice): string[] => [name, key, email, ...(number === undefined ? [] : [String(number), `Cycle ${number}`])].filter((n): n is string => !!n);
const isRecord = (c: ListChoice): boolean => c.name !== undefined;

const firstOf = (choices: readonly ListChoice[]): Pick<Unclear, 'couldBe' | 'more'> => ({ couldBe: choices.slice(0, COULD_BE_MAX), more: Math.max(0, choices.length - COULD_BE_MAX) });

/** The nearest names first: those that share the beginning of a word with what was said, else the first there are. */
function near(said: string, records: readonly ListChoice[]): Pick<Unclear, 'couldBe' | 'more'> {
    const asked = wordsOf(said).map((w) => w.slice(0, 3));
    const alike = records.filter((c) => namesOf(c).some((n) => wordsOf(n).some((w) => asked.some((a) => a.length > 1 && w.startsWith(a)))));
    return firstOf(alike.length > 0 ? alike : records);
}

/** The one meant among those of one name. Of people, whoever is here comes before whoever is away (8.1d): the account somebody left does not make the name unclear. */
function theOne(alike: readonly ListChoice[]): Found | null {
    if (alike.length === 0) return null;
    const here = alike.filter((c) => c.away === undefined);
    if (alike.length === 1 || here.length === 1) return { choice: (here[0] ?? alike[0])! };
    return { why: 'SEVERAL', ...firstOf([...here, ...alike.filter((c) => c.away !== undefined)]) };
}

type Found = { choice: ListChoice } | (Pick<Unclear, 'couldBe' | 'more'> & { why: 'UNKNOWN' | 'SEVERAL' });

/**
 * The one choice a name means: by its id, by its whole name, or by a fixed word
 * such as `none`. A person is also known by a part of their name, "Maria", when
 * nobody else is; for anything else a part is only what it could be.
 */
export function choiceNamed(said: string, choices: readonly ListChoice[], opts: { people?: boolean; me?: string } = {}): Found {
    const word = foldValue(said);
    const records = choices.filter(isRecord);
    const byId = records.find((c) => c.value === said.trim());
    if (byId) return { choice: byId };
    const whole = theOne(records.filter((c) => namesOf(c).some((n) => foldValue(n) === word)));
    if (whole) return whole;
    const fixed = choices.find((c) => !isRecord(c) && c.value === word);
    if (fixed) return { choice: fixed };
    if (opts.people) {
        const me = word === 'me' ? records.find((c) => c.value === opts.me) : undefined;
        if (me) return { choice: me };
        const parts = wordsOf(said);
        const called = theOne(parts.length === 0 ? [] : records.filter((c) => parts.every((p) => wordsOf(c.name ?? '').includes(p))));
        if (called) return called;
    }
    return { why: 'UNKNOWN', ...near(said, records) };
}

const PEOPLE: readonly string[] = ['assigneeId', 'waitingOnId', 'reviewerId'];
const present = <T>(list: readonly T[] | undefined): readonly T[] => list ?? [];

/** The one project whose own page the list needs, for a status or a custom field; `null` where the Work items page can show it. */
export function projectPageOf(asked: AskedList, ground: ListGround): ViewProject | null {
    const needs = present(asked.status).length > 0 || present(asked.fields).length > 0 || (asked.sort !== undefined && !isListSort(asked.sort)) || (asked.groupBy !== undefined && !Object.hasOwn(GROUPS, asked.groupBy));
    const [only, ...others] = present(asked.project);
    if (!needs || only === undefined || others.length > 0) return null;
    const found = choiceNamed(only, projectChoices(ground));
    return 'choice' in found ? (ground.config.projects.find((p) => p.id === found.choice.value) ?? null) : null;
}

const projectChoices = ({ config, members, delegates }: ListGround): readonly ListChoice[] => listFilters(config, members, delegates, {}).find((f) => f.key === 'projectId')!.options;

/**
 * What was asked for, as a list's filters, or what is not clear in it.
 * `ground.config` holds the custom fields of `page`, the project whose own page
 * opens (`projectPageOf`), as that page's configuration does.
 */
export function readListRequest(asked: AskedList, ground: ListGround, page: ViewProject | null): ListRequest {
    const { config, members, delegates, me } = ground;
    const unclear: Unclear[] = [];
    const values: Record<string, string[]> = {};
    const offered = new Map(listFilters(config, members, delegates, page ? { projectId: page.id, teamId: page.teamId } : {}).map((f) => [f.key, f]));
    const add = (key: string, value: string) => {
        if (!values[key]?.includes(value)) values[key] = [...(values[key] ?? []), value];
    };

    // The projects first: a label, a cycle or a milestone is looked for in them.
    const everyProject = projectChoices(ground);
    const projects: ViewProject[] = [];
    for (const said of present(asked.project)) {
        const found = choiceNamed(said, everyProject);
        if ('choice' in found) projects.push(config.projects.find((p) => p.id === found.choice.value)!);
        else unclear.push({ filter: 'project', said, ...found });
    }
    const inScope = scopeOf(config, projects);
    /** What only one project's page has. Not said beside a project that is not clear itself: that is asked first. */
    const needsProject = (filter: string, said: string, where: readonly ListChoice[] = []) => {
        if (projects.length === present(asked.project).length) unclear.push({ filter, said, why: 'ONE_PROJECT', ...firstOf(where) });
    };

    for (const filter of Object.keys(NAMED) as NamedFilter[]) {
        const key = NAMED[filter];
        for (const said of filter === 'project' ? [] : present(asked[filter])) {
            if (key === 'stateId' && !page) {
                // Named, so that the person can choose one: the projects whose team has such a status.
                const teams = new Set(config.states.filter((s) => foldValue(s.name) === foldValue(said)).map((s) => s.teamId));
                needsProject(filter, said, everyProject.filter((c) => !c.archived && teams.has(config.projects.find((p) => p.id === c.value)!.teamId)));
                continue;
            }
            const all = offered.get(key)?.options ?? [];
            if (all.length === 0) {
                unclear.push({ filter, said, why: 'NO_FILTER', ...firstOf([]) });
                continue;
            }
            const opts = { people: PEOPLE.includes(key), me };
            const found = choiceNamed(said, all.filter((c) => !isRecord(c) || inScope(key, c.value)), opts);
            if ('choice' in found) {
                add(key, found.choice.value);
                continue;
            }
            // Of another project than those named: said as what it could be, with where it is.
            const elsewhere = found.why === 'UNKNOWN' ? choiceNamed(said, all, opts) : null;
            const there = elsewhere === null || ('why' in elsewhere && elsewhere.why === 'UNKNOWN') ? found : 'choice' in elsewhere ? firstOf([elsewhere.choice]) : elsewhere;
            unclear.push({ filter, said, ...there, why: found.why });
        }
    }

    const fields = [...offered.values()].filter((f): f is ListFilter & Required<Pick<ListFilter, 'field'>> => f.field !== undefined);
    /** A field by its name, or `null` once it has been said why there is none. */
    const fieldNamed = (filter: string, said: string, name: string) => {
        if (!page) {
            needsProject(filter, said);
            return null;
        }
        const found = choiceNamed(name, fields.map((f) => ({ value: f.key, name: f.field.name })));
        if ('choice' in found) return fields.find((f) => f.key === found.choice.value)!;
        unclear.push({ filter, said, ...(fields.length === 0 ? { why: 'NO_FILTER' as const, ...firstOf([]) } : found) });
        return null;
    };
    for (const said of present(asked.fields)) {
        const [name, value] = splitField(said, fields);
        const field = fieldNamed('fields', said, name);
        if (!field) continue;
        const { type } = field.field;
        const found = fieldValue(value, field, me);
        if ('choice' in found) {
            if (field.single && values[field.key] && !values[field.key]!.includes(found.choice.value)) unclear.push({ filter: 'fields', said, why: 'ONE_VALUE', ...firstOf([]) });
            else add(field.key, found.choice.value);
        } else if (field.single && type !== 'CHECKBOX') unclear.push({ filter: 'fields', said, why: 'PRESENCE_ONLY', ...firstOf([]) });
        else unclear.push({ filter: 'fields', said, ...found });
    }

    /** `cf:<id>` of a field the list can sort or group by. */
    const byField = (filter: 'sort' | 'groupBy', said: string, can: (spec: CustomFieldTypeSpec) => boolean): string | undefined => {
        const field = fieldNamed(filter, said, said);
        if (!field) return undefined;
        if (can(CUSTOM_FIELD_TYPE_SPECS[field.field.type])) return customFieldOrder(field.key.slice('cf.'.length));
        unclear.push({ filter, said, why: 'NOT_BY_THIS', ...firstOf([]) });
        return undefined;
    };
    const sort = asked.sort === undefined ? undefined : isListSort(asked.sort) ? asked.sort : byField('sort', asked.sort, (s) => s.sortable);
    const lanes = asked.groupBy === undefined ? undefined : Object.hasOwn(GROUPS, asked.groupBy) ? GROUPS[asked.groupBy as keyof typeof GROUPS] : byField('groupBy', asked.groupBy, (s) => s.laneable);

    if (unclear.length > 0) return { kind: 'UNCLEAR', unclear };

    for (const group of present(asked.statusGroup)) for (const category of STATUS_GROUPS[group]) add('stateCategory', category);
    if (values.stateCategory) values.stateCategory = WORKFLOW_STATE_CATEGORIES.filter((c) => values.stateCategory!.includes(c));
    for (const priority of present(asked.priority)) add('priority', priority);
    if (asked.due) add('due', DUE_ASKED[asked.due]);
    if (!page) for (const p of projects) add('projectId', p.id);
    const q = asked.words?.trim() || undefined;

    // Only what no filter says was asked for: every work item there is would be no answer to that.
    if (Object.keys(values).length === 0 && !q && !page && asked.leftOut.length > 0) return { kind: 'NOTHING' };

    // Swimlanes are the board's, and an order is the list's: the address says which one opens.
    const layout = lanes ? 'board' : (asked.layout ?? (sort ? 'list' : undefined));
    const closed = (values.stateCategory ?? []).some((c) => c === 'DONE' || c === 'CANCELLED') || config.states.some((s) => values.stateId?.includes(s.id) && (s.category === 'DONE' || s.category === 'CANCELLED'));
    const notes: ListNote[] = [
        ...(asked.due === 'this_week' ? (['WEEK'] as const) : []),
        ...(asked.due && closed ? (['DUE_IS_OPEN'] as const) : []),
        ...(projects.some((p) => p.archived) ? (['ARCHIVED'] as const) : []),
        ...(sort && layout !== 'list' ? (['ORDER_IN_LIST'] as const) : []),
    ];
    // In the filter bar's order, the custom fields after the rest.
    const order: readonly string[] = [...VIEW_FILTER_KEYS, ...fields.map((f) => f.key)];
    const filters = Object.fromEntries(order.flatMap((key) => (values[key] ? [[key, values[key]]] : [])));
    return {
        kind: 'LIST',
        project: page,
        notes,
        view: { ...(page ? { projectKey: page.keyPrefix } : {}), filters, ...(q ? { q } : {}), ...(sort ? { sort } : {}), ...(lanes ? { lanes } : {}), ...(layout ? { layout } : {}) },
    };
}

/** Whether a record can be on an item of the projects named: another team's label, or another project's milestone, never is. */
function scopeOf(config: WorkItemViewConfig, projects: readonly ViewProject[]): (key: ListFilterKey, id: string) => boolean {
    if (projects.length === 0) return () => true;
    const ids = new Set(projects.map((p) => p.id));
    const teams = new Set(projects.map((p) => p.teamId));
    return (key, id) => {
        if (key === 'labelId') return config.labels.some((l) => l.id === id && (l.teamId === null || teams.has(l.teamId)));
        if (key === 'cycleId') return config.cycles.some((c) => c.id === id && teams.has(c.teamId));
        if (key === 'milestoneId') return config.milestones.some((m) => m.id === id && ids.has(m.projectId));
        return true;
    };
}

/** `Severity = High` as its two halves. A field may have a `=` in its name: the half that is a field's name counts. */
function splitField(said: string, fields: readonly Required<Pick<ListFilter, 'field'>>[]): [name: string, value: string] {
    const cuts = [...said.matchAll(/[=:]/g)].map((m): [string, string] => [said.slice(0, m.index).trim(), said.slice(m.index + 1).trim()]);
    return cuts.find(([name]) => fields.some((f) => foldValue(f.field.name) === foldValue(name))) ?? cuts[0] ?? [said.trim(), ''];
}

const YES = ['yes', 'true', 'checked'];
const NO = ['no', 'false', 'unchecked'];

function fieldValue(said: string, { field, options }: ListFilter, me: string): Found {
    const word = foldValue(said);
    if (field?.type === 'CHECKBOX') {
        const value = YES.includes(word) ? 'checked' : NO.includes(word) ? 'unchecked' : null;
        return value === null ? { why: 'UNKNOWN', ...firstOf([]) } : { choice: options.find((o) => o.value === value)! };
    }
    // `any` and `none` are the words the tool gives for "has a value" and "has none".
    const presence = options.find((o) => o.value === (word === 'any' ? 'set' : word === 'none' ? 'empty' : ''));
    return presence ? { choice: presence } : choiceNamed(said, options, { people: field?.type === 'PERSON', me });
}
