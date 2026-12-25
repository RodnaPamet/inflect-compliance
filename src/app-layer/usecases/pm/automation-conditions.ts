/**
 * A rule's conditions, over the item as it is now (Islestone module A35b;
 * Islestone's `automation/conditions.ts`, sub-phase 5.1a, same licensor; its
 * owner decision 619).
 *
 * Conditions are written in the list's own filter grammar (a saved view's
 * filters: a built-in filter or `cf.<fieldId>`, each with its values) and
 * tested by the list's own read with the item's id, so the list, saved views
 * and rules share one parser and one set of operators.
 */
import type { RequestContext } from '@/app-layer/types';

import { listWorkItems, type ListWorkItemsQuery } from './work-item';

/** A rule's stored conditions: each filter's values. */
export type RuleConditions = Readonly<Record<string, readonly string[]>>;

/** Read a rule's stored conditions; `null` when it has none. A filter with no values is no condition. */
export function conditionsOf(stored: unknown): RuleConditions | null {
    if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return null;
    const named = Object.entries(stored as Record<string, unknown>).flatMap(([key, values]) => {
        const texts = Array.isArray(values) ? values.filter((v): v is string => typeof v === 'string') : [];
        return texts.length > 0 ? [[key, texts] as const] : [];
    });
    return named.length > 0 ? Object.fromEntries(named) : null;
}

/** The list's query a rule's conditions are: a built-in filter's values comma-joined, a field's or a due window's first. */
export function conditionsToListQuery(conditions: RuleConditions): ListWorkItemsQuery {
    const query: Record<string, unknown> = {};
    const customFields: Record<string, string> = {};
    for (const [key, values] of Object.entries(conditions)) {
        if (key.startsWith('cf.')) customFields[key.slice(3)] = values[0]!;
        else query[key] = key === 'due' ? values[0] : values.join(',');
    }
    return { ...query, ...(Object.keys(customFields).length > 0 ? { customFields } : {}) } as ListWorkItemsQuery;
}

/** Does the item pass the conditions now? An archived project's item is refused before this. */
export async function itemMeetsConditions(ctx: RequestContext, itemId: string, conditions: RuleConditions): Promise<boolean> {
    const page = await listWorkItems(ctx, { ...conditionsToListQuery(conditions), ids: itemId, limit: 1, includeArchived: true });
    return page.items.some((i) => i.id === itemId);
}
