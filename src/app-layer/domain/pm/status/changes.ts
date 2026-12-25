/**
 * What came into a project's work in a period and what left it (Islestone
 * module 7.4a). Pure: no database, no clock.
 *
 * An item is IN a project's work while its picture in the transition record is
 * of that project, live and not cancelled, the rule the burn-up's scope line
 * draws (`analytics/flow.ts`). A period is judged by where an item stood at its
 * two ends, so one that left and came back changed nothing, with one exception:
 * an item made here in the period is always "added", as the Analytics page's
 * "Created" counts it, and has left as well when it is no longer here. So
 *
 *     the scope at the end = the scope at the start + added - left
 *
 * and `byHow.CREATED` is that page's figure. An item made and deleted within
 * the period is in neither, there and here.
 */
import type { StatusAddedHow, StatusLeftHow } from '@/lib/pm/status/types';

/** Where an item's picture puts it, seen from one project. A deleted item is deleted wherever it was. */
export type Place = 'IN' | 'CANCELLED' | 'ELSEWHERE' | 'DELETED';

/** One step of an item from one place to another. */
export interface PlaceChange {
    workItemId: string;
    at: Date;
    /** Null on the item's first row. */
    from: Place | null;
    to: Place;
    /** What the item's first row was: its creation, or its arrival with an import. */
    first: 'CREATED' | 'IMPORTED' | null;
}

export interface AddedItem {
    workItemId: string;
    how: StatusAddedHow;
    at: Date;
}
export interface LeftItem {
    workItemId: string;
    how: StatusLeftHow;
    at: Date;
}

const LEFT_TO: Readonly<Record<Exclude<Place, 'IN'>, StatusLeftHow>> = { CANCELLED: 'CANCELLED', ELSEWHERE: 'MOVED', DELETED: 'DELETED' };

function addedHow(first: PlaceChange, entry: PlaceChange): StatusAddedHow {
    if (first.first !== null && first.to !== 'ELSEWHERE') return first.first;
    return entry.from === 'ELSEWHERE' || entry.from === null ? 'MOVED_IN' : 'BACK';
}

/** One item's steps within the period, in the record's order: what it did to the project's work. */
function judge(steps: readonly PlaceChange[]): { added: AddedItem | null; left: LeftItem | null } {
    const first = steps[0]!;
    const last = steps.at(-1)!;
    const workItemId = first.workItemId;
    const wasIn = first.from === 'IN';
    const isIn = last.to === 'IN';
    const madeHere = first.first === 'CREATED' && first.to !== 'ELSEWHERE' && last.to !== 'DELETED';
    let added: AddedItem | null = null;
    if (madeHere || (!wasIn && isIn)) {
        const entry = steps.findLast((s) => s.to === 'IN' && s.from !== 'IN') ?? first;
        const how = addedHow(first, entry);
        added = { workItemId, how, at: how === 'CREATED' || how === 'IMPORTED' ? first.at : entry.at };
    }
    if (last.to === 'IN' || !(wasIn || added)) return { added, left: null };
    const exit = steps.findLast((s) => s.from === 'IN') ?? last;
    return { added, left: { workItemId, how: LEFT_TO[last.to], at: exit.at } };
}

/** The steps of many items (each item's in the record's order) as what was added and what left, the newest first. */
export function scopeChangesOf(changes: readonly PlaceChange[]): { added: AddedItem[]; left: LeftItem[] } {
    const byItem = new Map<string, PlaceChange[]>();
    for (const c of changes) {
        const steps = byItem.get(c.workItemId);
        if (steps) steps.push(c);
        else byItem.set(c.workItemId, [c]);
    }
    const added: AddedItem[] = [];
    const left: LeftItem[] = [];
    for (const steps of byItem.values()) {
        const j = judge(steps);
        if (j.added) added.push(j.added);
        if (j.left) left.push(j.left);
    }
    const newest = (a: { at: Date; workItemId: string }, b: { at: Date; workItemId: string }) => b.at.getTime() - a.at.getTime() || (a.workItemId < b.workItemId ? -1 : 1);
    return { added: added.sort(newest), left: left.sort(newest) };
}

/** How many of each kind. */
export function countByHow<H extends string>(kinds: readonly H[], items: ReadonlyArray<{ how: H }>): Record<H, number> {
    const out = Object.fromEntries(kinds.map((k) => [k, 0])) as Record<H, number>;
    for (const i of items) out[i.how] += 1;
    return out;
}
