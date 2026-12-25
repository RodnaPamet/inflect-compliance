/**
 * Whether an event passes a rule's trigger filter (Islestone module A35b;
 * Islestone's `automation/filters.ts`, sub-phase 5.1a, same licensor).
 *
 * `PmAutomationRule.triggerFilterJson` is a recursive group over the event's
 * own data: `{ logic: 'AND' | 'OR', conditions: [...] }` with the operators
 * `eq`, `neq`, `in`, `not_in`, `gt`, `lt` and `contains`. The data holds ids,
 * enum values, names of fields and counts only, so a filter can test nothing
 * else; a test of the item's own fields is a condition (its decision 619).
 *
 *   - No filter matches every event of the rule's trigger.
 *   - An unknown field fails closed: a condition on a field the event does not
 *     carry never matches (and the save refuses it, `event-fields.ts`).
 *   - An empty value set matches nothing; an empty group matches.
 *   - `contains` on a list (a labels change's `added`) asks whether the list
 *     holds the value.
 *
 * Client-safe and pure.
 */

export const FILTER_OPERATORS = ['eq', 'neq', 'in', 'not_in', 'gt', 'lt', 'contains'] as const;
export type FilterOperator = (typeof FILTER_OPERATORS)[number];

export interface FilterCondition {
    field: string;
    operator: FilterOperator;
    value: string | number | boolean | string[];
}

export interface FilterGroup {
    logic: 'AND' | 'OR';
    conditions: Array<FilterCondition | FilterGroup>;
}

export function isFilterGroup(f: unknown): f is FilterGroup {
    return !!f && typeof f === 'object' && 'logic' in f && 'conditions' in f && Array.isArray((f as FilterGroup).conditions);
}

/** Equality by the event value's own type: a value stored as text ("5", "true") still matches a number or a boolean. */
function looseEquals(actual: unknown, value: unknown): boolean {
    if (actual === value) return true;
    if (typeof actual === 'number' && (typeof value === 'string' || typeof value === 'number')) {
        const n = Number(value);
        return !Number.isNaN(n) && actual === n;
    }
    if (typeof actual === 'boolean') return (value === 'true' && actual) || (value === 'false' && !actual);
    return false;
}

function conditionPasses(cond: FilterCondition, data: Readonly<Record<string, unknown>>): boolean {
    const actual = Object.hasOwn(data, cond.field) ? data[cond.field] : undefined;
    if (actual === undefined) return false;
    const { operator, value } = cond;
    switch (operator) {
        case 'eq':
            return looseEquals(actual, value);
        case 'neq':
            return !looseEquals(actual, value);
        case 'in':
            return Array.isArray(value) && value.length > 0 && value.includes(String(actual));
        case 'not_in':
            return Array.isArray(value) && value.length > 0 && !value.includes(String(actual));
        case 'gt':
            return typeof actual === 'number' && actual > Number(value);
        case 'lt':
            return typeof actual === 'number' && actual < Number(value);
        case 'contains':
            if (Array.isArray(actual)) return actual.some((a) => looseEquals(a, value));
            return typeof actual === 'string' && actual.includes(String(value));
        default:
            return false;
    }
}

function groupPasses(group: FilterGroup, data: Readonly<Record<string, unknown>>): boolean {
    if (group.conditions.length === 0) return true;
    const results = group.conditions.map((c) => (isFilterGroup(c) ? groupPasses(c, data) : conditionPasses(c, data)));
    return group.logic === 'OR' ? results.some(Boolean) : results.every(Boolean);
}

/** Does an event's data pass a rule's stored filter? One that is not a group matches nothing. */
export function matchesFilter(data: unknown, filter: unknown): boolean {
    if (filter === null || filter === undefined) return true;
    if (!isFilterGroup(filter)) return false;
    return groupPasses(filter, (data ?? {}) as Record<string, unknown>);
}

/** Every field a filter names, for the save's check (`event-fields.ts`). */
export function fieldsOfFilter(filter: FilterGroup): string[] {
    return filter.conditions.flatMap((c) => (isFilterGroup(c) ? fieldsOfFilter(c) : [c.field]));
}
