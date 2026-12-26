/**
 * What the PM module's read tools returned, as records an answer may link, and
 * the page that shows the list one of them read (Islestone module 6.4b). Part
 * of `assistant.ts`, and light for the same reason: the sheet loads it.
 */
import { formatKey, isValidKeyPrefix, parseKey } from '@/app-layer/domain/pm/work-item-key';

import type { ModuleSeenRecord } from '../assistant-types';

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

/**
 * Where each tool's result (`agent-tools.ts`) carries an id with its key. A
 * tool that is not here names none: a comment says which item it is on by the
 * item's id alone, and cycles and milestones have no card yet.
 */
const RECORDS: Readonly<Record<string, (result: Fields) => ModuleSeenRecord[]>> = {
    pm_list_projects: (r) => listOf(r.items).flatMap((p) => project(p.id, p.keyPrefix, p.name)),
    // A hit's `subtitle` is its key, a project's its prefix.
    pm_search: (r) => listOf(r.hits).flatMap((h) => (h.type === 'workItem' ? item(h.id, h.subtitle) : h.type === 'project' ? project(h.id, h.subtitle, h.title) : [])),
    pm_list_work_items: (r) => listOf(r.items).flatMap((i) => item(i.id, i.key)),
    pm_get_work_item: (r) => [
        ...item(r.id, r.key),
        ...listOf(fieldsOf(r.subItems).items).flatMap((i) => item(i.id, i.key)),
        ...listOf(r.relations)
            .map((relation) => fieldsOf(relation.workItem))
            .flatMap((i) => item(i.id, i.key)),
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
