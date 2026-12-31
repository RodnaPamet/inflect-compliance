/**
 * What a person types into the form of an ageing (Infleqt Audit 7d), read as the server
 * reads it, and beside which answer a refusal belongs. Pure.
 */
import { parseDecimal } from '../tabular/values';
import { AGEING_DAYS_MAX } from './ageing';

/** Whole days, 1 to 3,650. Null: it is none. */
export function readAgeingDays(typed: string): number | null {
    const days = /^\d{1,4}$/.test(typed.trim()) ? Number(typed.trim()) : 0;
    return days >= 1 && days <= AGEING_DAYS_MAX ? days : null;
}

/** Years of stock above zero, up to two decimals: `2`, `1,5`. Null: it is none. */
export function readYears(typed: string): string | null {
    const read = parseDecimal(typed.trim(), { maxDecimals: 2 });
    return read.ok && /^(?:0|[1-9]\d{0,3})(?:\.\d{1,2})?$/.test(read.value) && Number(read.value) > 0 ? read.value : null;
}

export const AGEING_ANSWERS = ['list', 'groups', 'source', 'files', 'slowDays', 'obsoleteDays', 'yearsLimit'] as const;
export type AgeingAnswer = (typeof AGEING_ANSWERS)[number];

/** Which answers a refusal of the server is about. None: it is said above the form. */
export function ageingAnswersOf(because: { reason: string; side?: unknown }): AgeingAnswer[] {
    if (because.side === 'LIST') return because.reason === 'NO_MOVEMENT_DATES' ? ['source'] : ['list'];
    if (because.side === 'MOVEMENTS') return ['files'];
    switch (because.reason) {
        case 'DAYS_NOT_IN_ORDER':
            return ['slowDays', 'obsoleteDays'];
        case 'YEARS_NEEDED':
            return ['yearsLimit'];
        case 'GROUP_NOT_IN_LIST':
            return ['groups'];
        default:
            return [];
    }
}
