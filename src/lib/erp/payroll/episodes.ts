/**
 * Unbroken spells of sickness, out of dated certificates (Inflect Business
 * P23.2). Pure.
 *
 * A certificate that starts on the calendar day after the previous one ends,
 * or overlaps it, continues the same spell, whatever month it falls in. The
 * employer pays the first scheduled working days of the SPELL (two under the
 * 2026 rules), so a second certificate on the first of a month never starts
 * them again. Every later scheduled day is the insurance fund's.
 *
 * @module lib/erp/payroll/episodes
 */
import { addCalendarDays, type CalendarDay } from '@/lib/working-days';
import { eachDay, isScheduledDay, versionInForce, type ContractTerms } from '@/lib/erp/hr/contracts';
import { monthOfDay } from './deadlines';
import type { AgreedMonth, SicknessEpisodeInput } from './types';

export interface SicknessCertificate {
    readonly id: string;
    readonly startsOn: CalendarDay;
    readonly endsOn: CalendarDay;
}

export interface SicknessSpell {
    readonly absenceIds: readonly string[];
    readonly onsetOn: CalendarDay;
    readonly endsOn: CalendarDay;
}

/** The unbroken spells in some certificates, earliest first. */
export function sicknessSpells(certificates: readonly SicknessCertificate[]): SicknessSpell[] {
    const spells: { absenceIds: string[]; onsetOn: CalendarDay; endsOn: CalendarDay }[] = [];
    const byStart = [...certificates].sort((a, b) =>
        a.startsOn !== b.startsOn ? (a.startsOn < b.startsOn ? -1 : 1) : a.endsOn !== b.endsOn ? (a.endsOn < b.endsOn ? -1 : 1) : a.id < b.id ? -1 : 1,
    );
    for (const c of byStart) {
        const last = spells[spells.length - 1];
        if (last && c.startsOn <= addCalendarDays(last.endsOn, 1)) {
            last.absenceIds.push(c.id);
            if (c.endsOn > last.endsOn) last.endsOn = c.endsOn;
        } else {
            spells.push({ absenceIds: [c.id], onsetOn: c.startsOn, endsOn: c.endsOn });
        }
    }
    return spells;
}

export interface SicknessMonth {
    /** The month's first and last day. */
    readonly startsOn: CalendarDay;
    readonly endsOn: CalendarDay;
    /** Every approved sickness certificate of the person that may touch the month or run into it. */
    readonly certificates: readonly SicknessCertificate[];
    readonly versions: readonly ContractTerms[];
    readonly employedFrom: CalendarDay;
    readonly employedTo: CalendarDay | null;
    readonly employerSickDays: number;
    /** An earlier month's average daily gross (`carry.dailyGrossMinor`), or null when unknown. */
    readonly dailyGrossOfMonth: (month: string) => number | null;
    /** What was agreed for the month of an onset in an earlier one, by the contract of that day, or null when unknown. */
    readonly agreedMonthOn: (day: CalendarDay) => AgreedMonth | null;
}

/** A month's sickness as the engine takes it: nothing for a spell with no scheduled day in the month. */
export function sicknessEpisodesForMonth(m: SicknessMonth): SicknessEpisodeInput[] {
    const scheduled = (day: CalendarDay) => {
        if (day < m.employedFrom || (m.employedTo !== null && day > m.employedTo)) return false;
        const terms = versionInForce(m.versions, day);
        return terms !== null && isScheduledDay(terms, day);
    };
    const out: SicknessEpisodeInput[] = [];
    for (const spell of sicknessSpells(m.certificates)) {
        if (spell.onsetOn > m.endsOn || spell.endsOn < m.startsOn) continue;
        const through = spell.endsOn < m.endsOn ? spell.endsOn : m.endsOn;
        const days = eachDay(spell.onsetOn, through).filter(scheduled);
        const inMonth = days.filter((d) => d >= m.startsOn).length;
        if (inMonth === 0) continue;
        const earlier = spell.onsetOn < m.startsOn;
        const employerDays = days.slice(0, m.employerSickDays).filter((d) => d >= m.startsOn).length;
        out.push({
            absenceIds: spell.absenceIds,
            onsetOn: spell.onsetOn,
            employerDays,
            fundDays: inMonth - employerDays,
            onsetMonthDailyGrossMinor: earlier ? m.dailyGrossOfMonth(monthOfDay(spell.onsetOn)) : null,
            onsetMonthAgreed: earlier ? m.agreedMonthOn(spell.onsetOn) : null,
        });
    }
    return out;
}
