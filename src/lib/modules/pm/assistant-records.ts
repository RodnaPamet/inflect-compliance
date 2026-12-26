/**
 * What the PM module's read tools returned, as records an answer may link, and
 * the page that shows the list one of them read (Islestone module 6.4b). Part
 * of `assistant.ts`, and light for the same reason: the sheet loads it.
 */
import { formatKey, isValidKeyPrefix, parseKey } from '@/app-layer/domain/pm/work-item-key';
import { readListAddress } from '@/lib/pm/work-items/list-address';

import type { ModuleAnswerView, ModuleSeenRecord, ModuleShownList } from '../assistant-types';

/** An id as the module's tables write it, or one of the words a filter reads in its place. */
const ids = (...words: string[]): RegExp => new RegExp(`^(?:${['c[a-z0-9]{24}', ...words].join('|')})$`);
export const ID = ids();

type Fields = Readonly<Record<string, unknown>>;

const fieldsOf = (value: unknown): Fields => (typeof value === 'object' && value !== null ? (value as Fields) : {});
const listOf = (value: unknown): Fields[] => (Array.isArray(value) ? value.map(fieldsOf) : []);

/** An item by its id and its key. One the person may not see is returned without a key, and is none. */
function item(id: unknown, key: unknown): ModuleSeenRecord[] {
    const parsed = typeof key === 'string' ? parseKey(key) : null;
    if (typeof id !== 'string' || !ID.test(id) || !parsed) return [];
    return [{ kind: 'work-item', id, ref: formatKey(parsed.prefix, parsed.number) }];
}

function project(id: unknown, keyPrefix: unknown, name: unknown): ModuleSeenRecord[] {
    if (typeof id !== 'string' || !ID.test(id) || typeof keyPrefix !== 'string' || !isValidKeyPrefix(keyPrefix)) return [];
    return [{ kind: 'project', id, ref: keyPrefix, ...(typeof name === 'string' ? { name } : {}) }];
}

/** A written page by its id, which is its address too: an answer calls it by its title. */
function page(id: unknown, title: unknown, read?: true): ModuleSeenRecord[] {
    if (typeof id !== 'string' || !ID.test(id)) return [];
    return [{ kind: 'page', id, ref: id, ...(typeof title === 'string' ? { name: title } : {}), ...(read ? { read } : {}) }];
}

/**
 * Where each tool's result (`agent-tools.ts`) carries an id with its key. A
 * tool that is not here names none: a comment says which item it is on by the
 * item's id alone, and cycles and milestones have no card yet.
 */
const RECORDS: Readonly<Record<string, (result: Fields) => ModuleSeenRecord[]>> = {
    pm_list_projects: (r) => listOf(r.items).flatMap((p) => project(p.id, p.keyPrefix, p.name)),
    // A hit's `subtitle` is its key, a project's its prefix.
    pm_search: (r) => listOf(r.hits).flatMap((h) => (h.type === 'workItem' ? item(h.id, h.subtitle) : h.type === 'project' ? project(h.id, h.subtitle, h.title) : [])),
    // Passages: a page is linked where the answer names it, and not as one that was read.
    pm_find_related: (r) => listOf(r.hits).flatMap((h) => (h.type === 'workItem' ? item(h.id, h.key) : h.type === 'page' ? page(h.id, h.title) : [])),
    pm_list_work_items: (r) => listOf(r.items).flatMap((i) => item(i.id, i.key)),
    pm_show_list: (r) => listOf(r.first).flatMap((i) => item(i.id, i.key)),
    pm_get_work_item: (r) => [
        ...item(r.id, r.key),
        ...listOf(fieldsOf(r.subItems).items).flatMap((i) => item(i.id, i.key)),
        ...listOf(r.relations)
            .map((relation) => fieldsOf(relation.workItem))
            .flatMap((i) => item(i.id, i.key)),
    ],
    pm_get_analytics: (r) => listOf(fieldsOf(r.inProgressNow).longest).flatMap((i) => item(i.id, i.key)),
    // The item asked about, then what holds it up; the other late items of a milestone last.
    pm_explain_dates: (r) =>
        [fieldsOf(fieldsOf(r.about).workItem), ...listOf(r.chain), fieldsOf(r.makesLate), ...listOf(fieldsOf(r.lateItems).items), ...listOf(fieldsOf(r.loop).items)].flatMap((i) => item(i.id, i.key)),
    pm_search_pages: (r) => listOf(r.pages).flatMap((p) => page(p.id, p.title)),
    pm_get_page: (r) => [
        ...page(fieldsOf(r.page).id, fieldsOf(r.page).title, true),
        ...listOf(fieldsOf(r.named).workItems).flatMap((i) => item(i.id, i.key)),
        ...listOf(fieldsOf(r.named).pages).flatMap((p) => page(p.id, p.title)),
    ],
};

export function recordsIn(tool: string, result: unknown): ModuleSeenRecord[] {
    return Object.hasOwn(RECORDS, tool) ? RECORDS[tool]!(fieldsOf(result)) : [];
}

/** The list's address keeps Islestone's first names; the public API and the tools say "status". */
export const FILTER_NAMES: Readonly<Record<string, string>> = { stateId: 'statusId', stateCategory: 'statusCategory' };

/**
 * The filters of the list's page that its tool takes too, by the page's names
 * (`WORK_ITEM_FILTER_KEYS`), each with the values it shows. Ids and fixed
 * words alone: what goes to the browser holds no word a person or a model
 * wrote, so a list read by words (`q`) has no page here.
 */
const PAGE_FILTERS: Readonly<Record<string, RegExp>> = {
    projectId: ID,
    typeId: ID,
    labelId: ID,
    stateId: ID,
    stateCategory: /^[A-Z]+$/,
    priority: /^[A-Z]+$/,
    assigneeId: ids('none'),
    waitingOnId: ids('none'),
    cycleId: ids('none', 'current'),
    milestoneId: ids('none'),
    due: /^(?:overdue|next7d)$/,
    goalId: ID,
    initiativeId: ID,
};

/** Arguments that say how much was read at a time, not which items. */
const PAGING = ['limit', 'cursor'];

/**
 * The page of the list one call of `pm_list_work_items` read. A single status
 * is a filter on a project's own page alone, since every team names its own
 * statuses: that list opens there, for a project this turn has read, and has
 * no page across projects.
 */
export function listPage(args: Fields, seen: readonly ModuleSeenRecord[]): string | null {
    const filters = new URLSearchParams();
    for (const [name, value] of Object.entries(args)) {
        if (value === undefined || PAGING.includes(name) || (name === 'includeArchived' && value === false)) continue;
        const filter = Object.keys(FILTER_NAMES).find((page) => FILTER_NAMES[page] === name) ?? name;
        if (!Object.hasOwn(PAGE_FILTERS, filter) || typeof value !== 'string') return null;
        // Every member must be one the page takes. An empty one is none there, and the tool reads `none,` otherwise than `none`.
        const values = value.split(/, ?/);
        if (!values.every((v) => PAGE_FILTERS[filter]!.test(v))) return null;
        filters.set(filter, values.join(','));
    }
    let path = '/pm/work-items';
    if (filters.has('stateId')) {
        const projectId = filters.get('projectId');
        const only = seen.find((r) => r.kind === 'project' && r.id === projectId);
        if (!only) return null;
        path = `/pm/projects/${encodeURIComponent(only.ref)}`;
        filters.delete('projectId');
    }
    const query = filters.toString();
    return query === '' ? path : `${path}?${query}`;
}

const textsOf = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []);

/** The list one result of `pm_show_list` shows (7.3). The address is read back, so only one the list's page takes goes to the browser. */
export function shownList(result: unknown): ModuleShownList | null {
    const { shown, page: path, leftOut, notes } = fieldsOf(result);
    if (shown !== true || typeof path !== 'string' || readListAddress(path) === null) return null;
    return { path, leftOut: textsOf(leftOut), notes: listOf(notes).flatMap((n) => textsOf([n.code])) };
}

/** What an answer about figures is over (`AnswerScope`): the ids of each kind, or `null` where one is not an id. */
function scopeOf(over: Fields): Readonly<Record<string, string[]>> | null {
    const ids: Record<string, string[]> = {};
    for (const [kind, value] of Object.entries(over)) {
        if (!Array.isArray(value)) continue;
        ids[kind] = kind === 'priorities' ? value.map(String) : listOf(value).map((r) => String(r.id));
        if (kind !== 'priorities' && !ids[kind].every((id) => ID.test(id))) return null;
    }
    return ids;
}

const segment = encodeURIComponent;

/** The page of the one record figures are over, where they are over one and nothing narrower. */
function recordView(over: Fields): ModuleAnswerView[] {
    const scope = scopeOf(over);
    if (scope === null) return [];
    // A cycle is of one team and a milestone of one project: naming that too narrows nothing.
    const [kind, ...others] = Object.keys(scope).filter((k) => !(k === 'teams' && scope.cycles) && !(k === 'projects' && scope.milestones));
    if (kind === undefined || others.length > 0 || scope[kind]!.length !== 1) return [];
    const id = scope[kind]![0]!;
    const only = listOf(over[kind])[0] ?? {};
    switch (kind) {
        case 'cycles':
            return [{ key: 'cycle', path: `/pm/cycles/${id}` }];
        case 'goals':
            return [{ key: 'goal', path: `/pm/roadmap/goals/${id}` }];
        case 'initiatives':
            return [{ key: 'initiative', path: `/pm/roadmap/initiatives/${id}` }];
        case 'projects':
            return isValidKeyPrefix(String(only.key)) ? [{ key: 'project', path: `/pm/projects/${segment(String(only.key))}` }] : [];
        case 'milestones':
            return isValidKeyPrefix(String(only.projectKey)) ? [{ key: 'milestone', path: `/pm/projects/${segment(String(only.projectKey))}/milestones/${id}` }] : [];
        default:
            return [];
    }
}

/** The scope's kinds by the list's filters: the work items page forecasts what its filters show. */
const LIST_FILTERS = { projects: 'projectId', cycles: 'cycleId', milestones: 'milestoneId', goals: 'goalId', initiatives: 'initiativeId', types: 'typeId', labels: 'labelId', priorities: 'priority', teams: 'teamId' } as const;

function forecastView(over: Fields): ModuleAnswerView[] {
    const one = recordView(over);
    const scope = scopeOf(over);
    if (one.length > 0 || scope === null) return one;
    const path = listPage(Object.fromEntries(Object.entries(scope).map(([kind, ids]) => [LIST_FILTERS[kind as keyof typeof LIST_FILTERS] ?? kind, ids.join(',')])), []);
    return path === null ? [] : [{ key: 'forecastList', path }];
}

/**
 * Where the figures of each tool's result are shown. The Analytics page takes
 * no filters from its address, so what is over one record links that record's
 * page beside it.
 */
const VIEWS: Readonly<Record<string, (result: Fields) => ModuleAnswerView[]>> = {
    pm_get_analytics: (r) => [{ key: 'analytics', path: '/pm/analytics' }, ...recordView(fieldsOf(r.over))],
    pm_get_cycle_progress: (r) => recordView({ cycles: [fieldsOf(r.cycle)] }),
    pm_get_forecast: (r) => forecastView(fieldsOf(r.over)),
    pm_explain_dates: (r) => recordView({ milestones: listOf([fieldsOf(r.about).milestone]).filter((m) => m.id !== undefined) }),
};

export function viewsIn(tool: string, result: unknown): ModuleAnswerView[] {
    return Object.hasOwn(VIEWS, tool) && typeof result === 'object' && result !== null ? VIEWS[tool]!(fieldsOf(result)) : [];
}
