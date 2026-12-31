/**
 * What slipped in a period, from the record of due dates (Islestone module
 * 7.0 and 7.4a). Pure: no database, no clock.
 *
 * An item counts once, whatever the number of times its date was moved: from
 * the date it had before its first change of the period to the one it has at
 * the period's end. So:
 *
 *   - a due date set for the first time is no slip; one set and then moved
 *     within the period slipped from the date first set;
 *   - moved later and back again is no slip;
 *   - moved earlier is counted apart;
 *   - a date taken away is told apart: there is no day it slipped to, and it
 *     would otherwise hide a slip.
 */
import { workingDayDiff, type CompiledCalendar, type EpochDay } from '../schedule/calendar';

/** One change of an item's due date in the period. */
export interface DueDateMove {
    workItemId: string;
    /** The date before this change; null: it had none. */
    from: EpochDay | null;
    /** The date the item had at the period's end (the same on each of its changes). */
    after: EpochDay | null;
}

export interface Slip {
    workItemId: string;
    from: EpochDay;
    to: EpochDay;
    workingDays: number;
}

export interface DueDateOutcome {
    /** Moved later, the furthest first. */
    slipped: Slip[];
    /** Taken away, the earliest date first. */
    undated: Array<{ workItemId: string; from: EpochDay }>;
    earlier: number;
}

/** The changes (each item's in the record's order) as what became of each item's due date. */
export function dueDateOutcome(moves: readonly DueDateMove[], calendar: CompiledCalendar): DueDateOutcome {
    const items = new Map<string, { from: EpochDay | null; after: EpochDay | null }>();
    for (const m of moves) {
        const held = items.get(m.workItemId);
        if (!held) items.set(m.workItemId, { from: m.from, after: m.after });
        else held.from ??= m.from;
    }
    const out: DueDateOutcome = { slipped: [], undated: [], earlier: 0 };
    for (const [workItemId, { from, after }] of items) {
        if (from === null || from === after) continue;
        if (after === null) out.undated.push({ workItemId, from });
        else if (after < from) out.earlier += 1;
        else out.slipped.push({ workItemId, from, to: after, workingDays: workingDayDiff(calendar, from, after) });
    }
    const byId = (a: { workItemId: string }, b: { workItemId: string }) => (a.workItemId < b.workItemId ? -1 : 1);
    out.slipped.sort((a, b) => b.to - b.from - (a.to - a.from) || byId(a, b));
    out.undated.sort((a, b) => a.from - b.from || byId(a, b));
    return out;
}
