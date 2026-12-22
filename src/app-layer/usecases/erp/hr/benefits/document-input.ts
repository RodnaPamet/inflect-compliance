/**
 * A sick note or an application as somebody typed it, checked before anything
 * is stored (Inflect Business P24.2). What ERP does not certify is refused by
 * its own name, so nobody takes silence for "done".
 */
import { badRequest, ConflictError } from '@/lib/errors/types';
import {
    APPLICATION_FORMS, isSickNote, normalizeNoteNumber, refusalOf, SICK_NOTE_NUMBER, SICK_REASONS,
    type ApplicationDetails, type DocumentDetails, type ServiceStatement, type SickNoteDetails,
} from '@/lib/erp/benefits/contract';
import { isValidEgn, isValidLnch, normalizePersonalIdentifier } from '@/lib/erp/hr/identifiers';
import { addCalendarDays } from '@/lib/working-days';
import { invalidField, requireOneOf, requireReference } from '../payroll/setup';
import { requireDay, todayIn } from '../records';
import { requireText } from './gate';

const SICK_NOTE_MAX_DAYS = 366;
/** A child is raised on benefit for years, never for more than three on one application. */
const APPLICATION_MAX_DAYS = 1_100;

function refuseNotOffered(asked: Parameters<typeof refusalOf>[0]): void {
    const reason = refusalOf(asked);
    if (reason !== null) throw new ConflictError('ERP does not prepare this certificate. File it in the portal of НОИ yourself.', { reason });
}

function span(from: unknown, to: unknown, max: number): { leaveFrom: string; leaveTo: string } {
    const leaveFrom = requireDay(from, 'leaveFrom');
    const leaveTo = requireDay(to, 'leaveTo');
    if (leaveTo < leaveFrom) throw badRequest('The leave ends on or after the day it starts.', invalidField('leaveTo'));
    if (leaveTo >= addCalendarDays(leaveFrom, max)) throw badRequest('These dates are too far apart for one document.', invalidField('leaveTo'));
    return { leaveFrom, leaveTo };
}

function cleanSickNote(d: SickNoteDetails): SickNoteDetails {
    refuseNotOffered(d.reason);
    const number = normalizeNoteNumber(d.number);
    if (!SICK_NOTE_NUMBER.test(number)) throw badRequest('A sick note number is the letter E, the year and seven digits.', invalidField('number'));
    const continuesNumber = d.continuesNumber === null || d.continuesNumber.trim() === '' ? null : normalizeNoteNumber(d.continuesNumber);
    if (continuesNumber !== null && !SICK_NOTE_NUMBER.test(continuesNumber)) {
        throw badRequest('A sick note number is the letter E, the year and seven digits.', invalidField('continuesNumber'));
    }
    if (continuesNumber !== null && (d.continuation !== 'CONTINUATION' || continuesNumber === number)) {
        throw badRequest('Only a continuation names the note it continues.', invalidField('continuesNumber'));
    }
    return {
        form: 'SICK_NOTE', number, reason: requireOneOf(d.reason, SICK_REASONS, 'reason'), issuedOn: requireDay(d.issuedOn, 'issuedOn'),
        ...span(d.leaveFrom, d.leaveTo, SICK_NOTE_MAX_DAYS), continuation: requireOneOf(d.continuation, ['FIRST', 'CONTINUATION'], 'continuation'),
        continuesNumber, logNumber: requireText(d.logNumber, 'logNumber', 1, 60),
    };
}

function cleanApplication(d: ApplicationDetails): ApplicationDetails {
    refuseNotOffered(d.form);
    const dates = span(d.leaveFrom, d.leaveTo, APPLICATION_MAX_DAYS);
    const startsOn = requireDay(d.startsOn, 'startsOn');
    if (startsOn > dates.leaveTo) throw badRequest('The benefit begins before the leave ends.', invalidField('startsOn'));
    const identifier = d.child.identifier === null || d.child.identifier.trim() === '' ? null : normalizePersonalIdentifier(d.child.identifier);
    if (identifier !== null && !isValidEgn(identifier) && !isValidLnch(identifier)) {
        throw badRequest("The child's identifier is not valid.", invalidField('child.identifier'));
    }
    return {
        form: requireOneOf(d.form, APPLICATION_FORMS, 'form'), legalBasis: requireText(d.legalBasis, 'legalBasis', 2, 200),
        capacity: requireText(d.capacity, 'capacity', 2, 80), startsOn, ...dates,
        leaveOrder: d.leaveOrder === null ? null : {
            number: requireText(d.leaveOrder.number, 'leaveOrder.number', 1, 60), signedOn: requireDay(d.leaveOrder.signedOn, 'leaveOrder.signedOn'),
        },
        child: {
            fullName: requireText(d.child.fullName, 'child.fullName', 2, 200), bornOn: requireDay(d.child.bornOn, 'child.bornOn'), identifier,
            order: d.child.order, bornTogether: d.child.bornTogether, birthCertificate: requireText(d.child.birthCertificate, 'child.birthCertificate', 1, 120),
        },
        logNumber: requireText(d.logNumber, 'logNumber', 1, 60),
    };
}

export const cleanDetails = (d: DocumentDetails): DocumentDetails => (isSickNote(d) ? cleanSickNote(d) : cleanApplication(d));

/** The day the employer was given the paper: never a day still to come, nor one before the note was issued. */
export function cleanPresentedOn(value: unknown, details: DocumentDetails, timeZone: string, now: Date): string {
    const day = requireDay(value, 'presentedOn');
    if (day > todayIn(timeZone, now)) throw badRequest('A document is recorded once it has been handed over.', invalidField('presentedOn'));
    if (isSickNote(details) && day < details.issuedOn) throw badRequest('A note is handed over on or after the day it was issued.', invalidField('presentedOn'));
    return day;
}

const STATES = ['MET', 'NOT_MET', 'NOT_REQUIRED'] as const;

/** Six and twelve months of insured service, as somebody read them in the person's papers. */
export function cleanService(s: ServiceStatement): ServiceStatement {
    const reached = (state: string, on: string | null, field: string): string | null => {
        if (on === null) return null;
        if (state === 'NOT_REQUIRED') throw badRequest('Nothing is reached where no service is asked for.', invalidField(field));
        return requireDay(on, field);
    };
    return {
        sixMonths: requireOneOf(s.sixMonths, STATES, 'sixMonths'), sixMonthsReachedOn: reached(s.sixMonths, s.sixMonthsReachedOn, 'sixMonthsReachedOn'),
        twelveMonths: requireOneOf(s.twelveMonths, STATES, 'twelveMonths'),
        twelveMonthsReachedOn: reached(s.twelveMonths, s.twelveMonthsReachedOn, 'twelveMonthsReachedOn'),
        evidenceReference: requireReference(s.evidenceReference, 'evidenceReference'),
    };
}
