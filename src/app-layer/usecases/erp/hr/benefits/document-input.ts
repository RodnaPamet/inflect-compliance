/**
 * A sick note or an application as somebody typed it, checked before anything
 * is stored (Inflect Business P24.2). What ERP does not certify is refused by
 * its own name, so nobody takes silence for "done".
 */
import { badRequest, ConflictError } from '@/lib/errors/types';
import {
    APPLICATION_FORMS, isSickNote, needsLeaveOrder, normalizeNoteNumber, refusalOf, SICK_NOTE_NUMBER, SICK_REASONS,
    type ApplicationDetails, type ApplicationForm, type ChildDetails, type DocumentDetails, type ParentDetails, type ServiceStatement, type SickNoteDetails,
} from '@/lib/erp/benefits/contract';
import { asksAdoption, asksDischarge, capacitiesFor, leaveReasonsFor, mayBeAdopted } from '@/lib/erp/benefits/noi-codes';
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
        continuesNumber, logNumber: requireText(d.logNumber, 'logNumber', 1, 15),
    };
}

const identifierOf = (value: string | null, field: string): string | null => {
    const identifier = value === null || value.trim() === '' ? null : normalizePersonalIdentifier(value);
    if (identifier !== null && !isValidEgn(identifier) && !isValidLnch(identifier)) throw badRequest('This identifier is not valid.', invalidField(field));
    return identifier;
};
const parentOf = (p: ParentDetails | null, field: string): ParentDetails | null =>
    p && { fullName: requireText(p.fullName, `${field}.fullName`, 2, 84), identifier: identifierOf(p.identifier, `${field}.identifier`) };

/** A child with no ЕГН is known to НОИ by the birth certificate and a parent; a father's leave at a birth may come before either. */
function cleanChild(c: ChildDetails, at: string, form: ApplicationForm, leaveFrom: string): ChildDetails {
    const identifier = identifierOf(c.identifier, `${at}.identifier`);
    const bornOn = requireDay(c.bornOn, `${at}.bornOn`);
    const hasEgn = identifier !== null && isValidEgn(identifier);
    if (bornOn > leaveFrom) throw badRequest('The leave begins on or after the day the child was born.', invalidField(`${at}.bornOn`));
    const child: ChildDetails = {
        fullName: requireText(c.fullName, `${at}.fullName`, 2, 84), bornOn, identifier,
        birthCertificate: hasEgn || c.birthCertificate === null ? null : {
            number: requireText(c.birthCertificate.number, `${at}.birthCertificate.number`, 1, 15),
            issuedOn: c.birthCertificate.issuedOn === null ? null : requireDay(c.birthCertificate.issuedOn, `${at}.birthCertificate.issuedOn`),
        },
        mother: hasEgn ? null : parentOf(c.mother, `${at}.mother`), father: hasEgn ? null : parentOf(c.father, `${at}.father`),
    };
    if ((child.birthCertificate?.issuedOn ?? bornOn) < bornOn) throw badRequest('A birth certificate is issued on or after the birth.', invalidField(`${at}.birthCertificate.issuedOn`));
    if (!hasEgn && form !== 'ANNEX_3') {
        if (!child.birthCertificate?.issuedOn) throw badRequest('A child with no ЕГН needs the number and the day of the birth certificate.', invalidField(`${at}.birthCertificate.number`));
        if (!child.mother && !child.father) throw badRequest('A child with no ЕГН needs the name of a parent.', invalidField(`${at}.mother.fullName`));
    }
    return child;
}

function cleanApplication(d: ApplicationDetails): ApplicationDetails {
    refuseNotOffered(d.form);
    const form = requireOneOf(d.form, APPLICATION_FORMS, 'form');
    const dates = span(d.leaveFrom, d.leaveTo, APPLICATION_MAX_DAYS);
    const capacity = requireOneOf(d.capacity, capacitiesFor(form), 'capacity');
    const leaveReason = needsLeaveOrder(form) ? requireOneOf(d.leaveReason, leaveReasonsFor(form, capacity), 'leaveReason') : null;
    if (d.children.length === 0) throw badRequest('Name the child.', invalidField('children'));
    const children = d.children.map((c, i) => cleanChild(c, `children.${i}`, form, dates.leaveFrom));
    const dischargedOn = asksDischarge(form, capacity) ? requireDay(d.dischargedOn, 'dischargedOn') : null;
    if (dischargedOn !== null && (dischargedOn > dates.leaveFrom || children.some((c) => c.bornOn > dischargedOn))) {
        throw badRequest('The child left the hospital after the birth and by the first day of the leave.', invalidField('dischargedOn'));
    }
    if (asksAdoption(form, capacity) && d.adoption === null) throw badRequest('State the days of the adoption.', invalidField('adoption.handedOverOn'));
    return {
        form, capacity, leaveReason, ...dates, children, dischargedOn,
        leaveOrder: d.leaveOrder === null || !needsLeaveOrder(form) ? null : {
            number: requireText(d.leaveOrder.number, 'leaveOrder.number', 1, 15), signedOn: requireDay(d.leaveOrder.signedOn, 'leaveOrder.signedOn'),
        },
        adoption: d.adoption === null || !mayBeAdopted(form, capacity) ? null : {
            handedOverOn: requireDay(d.adoption.handedOverOn, 'adoption.handedOverOn'), courtOn: requireDay(d.adoption.courtOn, 'adoption.courtOn'),
        },
        logNumber: requireText(d.logNumber, 'logNumber', 1, 15),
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
