/**
 * What a person types for the register's file when a record is prepared
 * (Inflect Business P32.2): each part checked, and what was typed for the
 * event's last record carried on unless it is typed again.
 *
 * Nothing here is required. A record can be filed by hand without it, and the
 * file then names what is missing.
 */
import { badRequest } from '@/lib/errors/types';
import type { CalendarDay } from '@/lib/working-days';
import type { EmploymentEventKind } from '@/lib/erp/hr/deadlines';
import { endReasonFits, isEndReason, isServiceTime } from '@/lib/erp/hr/register-codes';
import { namesMatch, NO_REGISTER_DETAILS, type EndFacts, type RegisterDetails } from '@/lib/erp/hr/register-record';
import type { RegisterDetailsInput, TerminationGround } from '@/lib/erp/hr/wire';
import { requireDay } from './records';

const invalid = (field: string) => ({ reason: 'ERP_FIELD_INVALID', field });
const NO_END: EndFacts = { reasonCode: null, usedLeaveDays: null, serviceTime: null, otherTime: null, compensation222On: null, compensation106On: null };

function endOf(input: NonNullable<RegisterDetailsInput['end']>, before: EndFacts | null, ground: TerminationGround | null): EndFacts {
    // Absent keeps what the last record said; null clears it.
    const end: EndFacts = { ...NO_END, ...before, ...Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined)) };
    if (end.reasonCode !== null && (!isEndReason(end.reasonCode) || (ground && !endReasonFits(end.reasonCode, ground)))) {
        throw badRequest('Choose an article of law that agrees with the ground recorded for the end.', invalid('reasonCode'));
    }
    if (end.usedLeaveDays !== null && (!Number.isInteger(end.usedLeaveDays) || end.usedLeaveDays < 0 || end.usedLeaveDays > 366)) {
        throw badRequest('The leave used is a whole number of days.', invalid('usedLeaveDays'));
    }
    for (const field of ['serviceTime', 'otherTime'] as const) {
        const time = end[field];
        if (time !== null && !isServiceTime(time)) throw badRequest('Write a length of service as years, up to 11 months and up to 30 days.', invalid(field));
    }
    for (const field of ['compensation222On', 'compensation106On'] as const) {
        const day = end[field];
        if (day !== null) requireDay(day, field);
    }
    return end;
}

export function registerDetailsOf(
    input: RegisterDetailsInput,
    about: {
        readonly eventKind: EmploymentEventKind;
        readonly ground: TerminationGround | null;
        readonly correcting: boolean;
        readonly statutoryName: string;
        readonly today: CalendarDay;
        readonly before: RegisterDetails | null;
    },
): RegisterDetails {
    const before = about.before ?? NO_REGISTER_DETAILS;
    if (input.names && !namesMatch(input.names, about.statutoryName)) {
        throw badRequest('The three names together are the name in the identity details.', invalid('names'));
    }
    if (input.end && about.eventKind !== 'TERMINATION') throw badRequest('Only the end of an employment has these details.', invalid('end'));
    const names = input.names === undefined ? (before.names && namesMatch(before.names, about.statutoryName) ? before.names : null) : input.names;
    const end = input.end ? endOf(input.end, before.end, about.ground) : input.end === null ? null : before.end;
    const because = input.because ?? null;
    if (!because) return { names, garnishment: input.garnishment === undefined ? before.garnishment : input.garnishment, end, because };

    if (!about.correcting) throw badRequest('Only a record that corrects an accepted one names what happened since.', invalid('because'));
    if (requireDay(because.on, 'becauseOn') > about.today) throw badRequest('That day has not come yet.', { reason: 'ERP_HR_DATE_ORDER', field: 'becauseOn' });
    if (because.kind === 'COMPENSATION_PAID' && !end?.compensation222On && !end?.compensation106On) {
        throw badRequest('Write the day the compensation was paid.', invalid('compensation222On'));
    }
    const garnishment = because.kind === 'GARNISHMENT_RECEIVED' ? true : because.kind === 'GARNISHMENT_LIFTED' ? false : (input.garnishment ?? before.garnishment);
    return { names, garnishment, end, because: { kind: because.kind, on: because.on } };
}
