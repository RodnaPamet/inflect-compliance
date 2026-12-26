/**
 * A list of work items as an address (roadmap 7.3): its filters, its words, its
 * order, its board's lanes and its layout, in the parameters the Work items
 * page and a project's page read. What a saved view stores, in other words,
 * without its name. The assistant's tool writes one, the page opens it, and the
 * card below the answer reads the same one back in words. Client-safe.
 */
import { isValidKeyPrefix } from '@/app-layer/domain/pm/work-item-key';

import { fieldIdOfFilterKey } from './custom-fields';
import { isListOrder } from './list-sorts';
import { FIELD_LANE, VIEW_FILTER_KEYS, VIEW_FILTER_LIMITS, VIEW_LANES } from './view-keys';

export const LIST_LAYOUTS = ['list', 'board', 'timeline', 'calendar'] as const;
export type ListLayout = (typeof LIST_LAYOUTS)[number];

export const isListLayout = (value: string): value is ListLayout => (LIST_LAYOUTS as readonly string[]).includes(value);
export const isListLane = (value: string): boolean => (VIEW_LANES as readonly string[]).includes(value) || FIELD_LANE.test(value);

export interface ListView {
    /** The project whose own page shows it, by its key; none for the Work items page. */
    projectKey?: string;
    /** As the filter bar and a saved view hold them. */
    filters: Record<string, string[]>;
    /** The search text. */
    q?: string;
    sort?: string;
    lanes?: string;
    layout?: ListLayout;
}

/** The page's path after `/t/<slug>`, with the list in its address. */
export function listAddress({ projectKey, filters, q, sort, lanes, layout }: ListView): string {
    const query = new URLSearchParams();
    for (const [key, values] of Object.entries(filters)) if (values.length > 0) query.set(key, values.join(','));
    for (const [name, value] of Object.entries({ q, sort, lanes, layout })) if (value) query.set(name, value);
    const path = projectKey === undefined ? '/pm/work-items' : `/pm/projects/${encodeURIComponent(projectKey)}`;
    return query.size === 0 ? path : `${path}?${query}`;
}

/** A list's page with its "Save view" open: the person names the view and saves it there. Not part of the list itself. */
export const savingAddress = (address: string): string => `${address}${address.includes('?') ? '&' : '?'}save=view`;
export const opensToSave = (query: Pick<URLSearchParams, 'get'> | null): boolean => query?.get('save') === 'view';

/** The list an address names, or `null` for anything `listAddress` does not write. */
export function readListAddress(address: string): ListView | null {
    const [path = '', search = ''] = address.split('?', 2);
    const project = /^\/pm\/projects\/([^/]+)$/.exec(path)?.[1];
    if (project === undefined ? path !== '/pm/work-items' : !isValidKeyPrefix(project)) return null;
    const view: ListView = { ...(project === undefined ? {} : { projectKey: project }), filters: {} };
    for (const [name, value] of new URLSearchParams(search)) {
        if (name === 'q' && value !== '' && value.length <= VIEW_FILTER_LIMITS.words) view.q = value;
        else if (name === 'sort' && isListOrder(value)) view.sort = value;
        else if (name === 'lanes' && isListLane(value)) view.lanes = value;
        else if (name === 'layout' && isListLayout(value)) view.layout = value;
        else if ((VIEW_FILTER_KEYS as readonly string[]).includes(name) || fieldIdOfFilterKey(name) !== null) view.filters[name] = value.split(',').filter(Boolean);
        else return null;
    }
    const all = Object.values(view.filters);
    const fits = all.length <= VIEW_FILTER_LIMITS.filters && all.every((values) => values.length <= VIEW_FILTER_LIMITS.values && values.every((v) => v.length <= VIEW_FILTER_LIMITS.valueLength));
    return fits ? view : null;
}
