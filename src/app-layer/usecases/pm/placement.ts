/**
 * "Put it after X" or "before Y" among an ordered list (Islestone module A2):
 * the sort key between the named neighbour and the next one, by the
 * fractional index. Islestone wrote this rule inline in each configuration
 * usecase (states, types, labels); here it is one function.
 */
import { keyBetween } from '@/app-layer/domain/pm/fractional-index';
import { badRequest } from '@/lib/errors/types';

export interface Position {
    afterId?: string;
    beforeId?: string;
}

/** The key placing a row at `position` among `ordered` (the row itself left out). */
export function placeAmong(ordered: ReadonlyArray<{ id: string; sortKey: string }>, position: Position, unknown: string): string {
    const index = (id: string) => {
        const i = ordered.findIndex((r) => r.id === id);
        if (i === -1) throw badRequest(unknown);
        return i;
    };
    if (position.afterId) {
        const i = index(position.afterId);
        return keyBetween(ordered[i]!.sortKey, ordered[i + 1]?.sortKey ?? null);
    }
    if (position.beforeId) {
        const j = index(position.beforeId);
        return keyBetween(ordered[j - 1]?.sortKey ?? null, ordered[j]!.sortKey);
    }
    return keyBetween(ordered[ordered.length - 1]?.sortKey ?? null, null);
}
