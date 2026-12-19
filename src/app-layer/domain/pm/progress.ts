/**
 * Progress, derived and never stored (Islestone module A7a; Islestone's
 * `domain/progress.ts`, same licensor, cut to what milestones read; goals
 * add their paths with their own area).
 *
 * Pure: no database, no clock, no zone. The callers read grouped counts of
 * live, visible items by state category and pass them in; this module turns
 * them into `{ scope, done, started }`:
 *
 *   - **scope** is every counted item that is not cancelled;
 *   - **done** the ones in a Done state, **started** the ones in a Started one;
 *   - zero items is "No items", never complete.
 */
import type { WorkflowStateCategory } from '@prisma/client';

/** `{ scope, done, started }`: scope leaves cancelled items out. */
export interface Progress {
    scope: number;
    done: number;
    started: number;
}

export const NO_PROGRESS: Readonly<Progress> = Object.freeze({ scope: 0, done: 0, started: 0 });

/** One grouped count: a state category and how many items are in it. */
export interface CategoryCount {
    stateCategory: WorkflowStateCategory;
    count: number;
}

function add(p: Progress, row: CategoryCount): void {
    if (row.stateCategory === 'CANCELLED') return;
    p.scope += row.count;
    if (row.stateCategory === 'DONE') p.done += row.count;
    else if (row.stateCategory === 'STARTED') p.started += row.count;
}

/** The progress of one set of counts. */
export function progressOf(rows: Iterable<CategoryCount>): Progress {
    const p = { ...NO_PROGRESS };
    for (const r of rows) add(p, r);
    return p;
}

/** Counts keyed by something (a milestone, a project), tallied per key; rows with a `null` key are left out. */
export function progressByKey<K>(rows: Iterable<CategoryCount & { key: K | null }>): Map<K, Progress> {
    const out = new Map<K, Progress>();
    for (const r of rows) {
        if (r.key === null) continue;
        let p = out.get(r.key);
        if (!p) {
            p = { ...NO_PROGRESS };
            out.set(r.key, p);
        }
        add(p, r);
    }
    return out;
}

/** Late: a due date before today with open items left (an undated thing is never late). */
export function isLate(dueDate: Date | number | null, progress: Progress | { scope: number; done: number }, today: Date | number): boolean {
    if (dueDate === null) return false;
    const due = typeof dueDate === 'number' ? dueDate : dueDate.getTime();
    const on = typeof today === 'number' ? today : today.getTime();
    return due < on && progress.scope > progress.done;
}

/** The share done, 0 to 100, rounded; 0 for an empty scope (shown "No items", never 100 %). */
export function percentDone(p: { scope: number; done: number }): number {
    return p.scope === 0 ? 0 : Math.round((p.done / p.scope) * 100);
}
