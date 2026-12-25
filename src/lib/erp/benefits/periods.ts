/**
 * The working days a sick note takes, month by month, and how one note stands
 * to the others (Inflect Business P24.2). Pure.
 *
 * Item 9 of annex 9: one row a calendar month, in days or in hours and never
 * both. The count holds the days the employer pays as well as the fund's. A
 * row is split where the employment ends (what follows has no daily time) and
 * where the contract's daily time changes.
 *
 * @module lib/erp/benefits/periods
 */
import { eachDay, isScheduledDay, versionInForce, type ContractTerms } from '@/lib/erp/hr/contracts';
import { addCalendarDays, type CalendarDay } from '@/lib/working-days';
import type { Continuation, ServiceState } from './contract';

export interface Period {
    readonly from: CalendarDay;
    readonly to: CalendarDay;
}

export interface PeriodLine extends Period {
    readonly month: string;
    readonly workingDays: number | null;
    readonly hours: number | null;
    /** Null after the employment ended. */
    readonly dailyHours: number | null;
}

export interface PeriodInput extends Period {
    readonly versions: readonly ContractTerms[];
    readonly endedOn: CalendarDay | null;
    /** Hours only for summed working time. */
    readonly countIn: 'DAYS' | 'HOURS';
    readonly continuation: Continuation;
    readonly service: { readonly state: ServiceState; readonly reachedOn: CalendarDay | null };
    /** Notes this one overlaps that began before it: their days are theirs. */
    readonly earlier: readonly Period[];
}

/** Working days an employer pays when an incapacity begins: three until the end of 2023, two since. */
export function employerDaysFor(leaveFrom: CalendarDay): number {
    return leaveFrom < '2024-01-01' ? 3 : 2;
}

/** Whole hours: half an hour or more counts as one, less as none. */
export function wholeHours(minutes: number): number {
    return Math.floor((minutes + 30) / 60);
}

const inside = (day: CalendarDay, p: Period): boolean => p.from <= day && day <= p.to;

export function periodLines(input: PeriodInput): PeriodLine[] {
    const days = eachDay(input.from, input.to).map((day) => {
        const terms = versionInForce(input.versions, day);
        return { day, terms, works: terms !== null && isScheduledDay(terms, day), after: input.endedOn !== null && day > input.endedOn };
    });
    // Without the insured service only the employer's own first days count, and
    // then the days after the service is reached.
    const first = days.filter((d) => d.works).slice(0, input.continuation === 'FIRST' ? employerDaysFor(input.from) : 0);
    const employerDays = new Set(first.map((d) => d.day));
    const { state, reachedOn } = input.service;
    const counts = (day: CalendarDay): boolean => state !== 'NOT_MET' || employerDays.has(day) || (reachedOn !== null && day > reachedOn);

    const lines: Array<{ month: string; from: string; to: string; minutes: number; days: number; daily: number | null }> = [];
    for (const { day, terms, works, after } of days) {
        const month = day.slice(0, 7);
        const daily = after ? null : (terms?.dailyMinutes ?? null);
        let line = lines[lines.length - 1];
        if (!line || line.month !== month || line.daily !== daily) {
            line = { month, from: day, to: day, minutes: 0, days: 0, daily };
            lines.push(line);
        }
        line.to = day;
        if (works && terms && counts(day) && !input.earlier.some((p) => inside(day, p))) {
            line.days += 1;
            line.minutes += terms.dailyMinutes;
        }
    }
    return lines.map((l) => ({
        month: l.month, from: l.from, to: l.to,
        workingDays: input.countIn === 'DAYS' ? l.days : null,
        hours: input.countIn === 'HOURS' ? wholeHours(l.minutes) : null,
        dailyHours: l.daily === null ? null : wholeHours(l.daily),
    }));
}

/** A note as the register holds it, for comparing it with the others. */
export interface NoteStanding extends Period {
    readonly id: string;
    readonly number: string;
    readonly issuedOn: CalendarDay;
    readonly continuation: Continuation;
    readonly continuesNumber: string | null;
}

export type NoteWarning =
    | 'CONTINUED_NOTE_NOT_RECORDED'
    | 'CONTINUES_ANOTHER_NOTE'
    | 'CONTINUATION_WITHOUT_PREVIOUS'
    | 'CONTINUATION_AFTER_GAP'
    | 'FIRST_FOLLOWS_PREVIOUS'
    | 'OVERLAPS_EARLIER_NOTE'
    | 'OVERLAPS_LATER_NOTE';

/** Which of two notes comes first: by its first day, then by the day it was issued, then by its number. */
export function compareNotes(a: NoteStanding, b: NoteStanding): number {
    return a.from.localeCompare(b.from) || a.issuedOn.localeCompare(b.issuedOn) || a.number.localeCompare(b.number);
}

const overlap = (a: Period, b: Period): boolean => a.from <= b.to && b.from <= a.to;

/**
 * What the note says of itself against what the dates of the others say. The
 * note is always believed; a difference is for a person to look at.
 */
export function compareWithOthers(note: NoteStanding, others: readonly NoteStanding[]): { warnings: NoteWarning[]; earlier: Period[] } {
    const before = others.filter((o) => o.id !== note.id && compareNotes(o, note) < 0).sort(compareNotes);
    const after = others.filter((o) => o.id !== note.id && compareNotes(o, note) > 0);
    const earlier = before.filter((o) => overlap(o, note));
    const previous = [...before].sort((a, b) => a.to.localeCompare(b.to)).pop() ?? null;
    const warnings: NoteWarning[] = [];
    if (note.continuation === 'CONTINUATION') {
        const named = note.continuesNumber === null ? null : (others.find((o) => o.number === note.continuesNumber) ?? null);
        if (note.continuesNumber !== null && named === null) warnings.push('CONTINUED_NOTE_NOT_RECORDED');
        else if (previous === null) warnings.push('CONTINUATION_WITHOUT_PREVIOUS');
        else if (named !== null && named.id !== previous.id) warnings.push('CONTINUES_ANOTHER_NOTE');
        if (previous !== null && addCalendarDays(previous.to, 1) < note.from) warnings.push('CONTINUATION_AFTER_GAP');
    } else if (previous !== null && addCalendarDays(previous.to, 1) === note.from) {
        warnings.push('FIRST_FOLLOWS_PREVIOUS');
    }
    if (earlier.length > 0) warnings.push('OVERLAPS_EARLIER_NOTE');
    if (after.some((o) => overlap(o, note))) warnings.push('OVERLAPS_LATER_NOTE');
    return { warnings, earlier: earlier.map((o) => ({ from: o.from, to: o.to })) };
}
