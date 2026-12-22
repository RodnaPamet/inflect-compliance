/**
 * The PM module's schedule spans (Islestone module A14; Islestone's
 * `domain/schedule/span.ts`, same licensor; its owner decision 186): the one
 * rule a summary is drawn with, from the earliest first day to the latest last
 * day of what it holds. The engine's summaries (a parent spans its sub-items)
 * are computed with it. Pure and client-safe, like the rest of the engine.
 *
 * Islestone's spans of stored dates (`plannedSpanOf`, `boundsOf`,
 * `spanFromBounds`), which only its roadmap and workload read, arrive with
 * those areas (A16, A21).
 */
import type { EpochDay } from './calendar';

/** A run of days, both ends inclusive (epoch days). */
export interface DaySpan {
    start: EpochDay;
    end: EpochDay;
}

/** An item's stored dates as epoch days (what `movePlannedDates` moves, A15). */
export interface PlannedDates {
    startDate: EpochDay | null;
    dueDate: EpochDay | null;
}

/** The span of several spans: the earliest start to the latest end; `null` for none. */
export function spanOf(spans: Iterable<DaySpan | null | undefined>): DaySpan | null {
    let out: DaySpan | null = null;
    for (const s of spans) {
        if (!s) continue;
        if (out === null) out = { start: s.start, end: s.end };
        else {
            if (s.start < out.start) out.start = s.start;
            if (s.end > out.end) out.end = s.end;
        }
    }
    return out;
}
