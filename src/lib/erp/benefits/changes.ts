/**
 * What changes after НОИ accepted a certificate (Inflect Business P32.1,
 * section II of annexes 9 and 10). Pure. The employer certifies a change
 * within three working days of learning of it, on a certificate of its own
 * that repeats what НОИ holds and adds only the change.
 *
 * @module lib/erp/benefits/changes
 */
import type { ContractTerms } from '@/lib/erp/hr/contracts';
import { addCalendarDays, type CalendarDay } from '@/lib/working-days';
import { countedLeave, type CertificatePayload, type CertifiedAccount, type PaidLeaveTaken } from './certificates';
import { isSickNote, type DocumentDetails } from './contract';
import { refileDueOn } from './deadlines';
import { changeKindsFor, countsFrom, DEATHS, type ChangeKind, type ChangeSubject } from './noi-codes';

/** One change as it was recorded, from the employee's declaration or from the employer's own books. */
export interface BenefitChangeDetails {
    readonly kinds: readonly ChangeKind[];
    /** The day it counts from. A death has a day of its own. */
    readonly since: CalendarDay | null;
    readonly diedOn: CalendarDay | null;
    readonly paidLeave: PaidLeaveTaken | null;
    readonly otherText: string | null;
    /** The employer's log number of the declaration; null when nobody handed one over. */
    readonly logNumber: string | null;
}

export type ChangeProblem =
    | 'KINDS' | 'NOT_FOR_THIS_PAPER' | 'ONE_DEATH' | 'DIED_ON' | 'SINCE' | 'OUTSIDE_THE_LEAVE' | 'PAID_LEAVE' | 'OTHER_TEXT' | 'NOT_YET' | 'NEEDS_DECLARATION';

/** НОИ counts three working days after the day the employer learned of it. */
export const changeDueOn = (receivedOn: CalendarDay): CalendarDay => refileDueOn(receivedOn);

export function changeSubjectOf(d: DocumentDetails): ChangeSubject | null {
    if (isSickNote(d)) return { annex: 'ANNEX_9', careOfRelative: d.reason === 'CARE_OF_RELATIVE' };
    return d.capacity === null ? null : { annex: 'ANNEX_10', form: d.form, capacity: d.capacity, leaveReason: d.leaveReason };
}

/** Why a change cannot be certified as it was typed; null when it can. */
export function changeProblem(c: BenefitChangeDetails, d: DocumentDetails, receivedOn: CalendarDay): ChangeProblem | null {
    const subject = changeSubjectOf(d);
    if (c.kinds.length === 0 || new Set(c.kinds).size !== c.kinds.length) return 'KINDS';
    if (subject === null || c.kinds.some((k) => !changeKindsFor(subject).includes(k))) return 'NOT_FOR_THIS_PAPER';
    const has = (k: ChangeKind) => c.kinds.includes(k);
    const deaths = c.kinds.filter((k) => DEATHS.includes(k)).length;
    if (deaths > 1) return 'ONE_DEATH';
    if ((deaths === 1) !== (c.diedOn !== null)) return 'DIED_ON';
    if (c.kinds.some((k) => countsFrom(subject.annex, k)) !== (c.since !== null)) return 'SINCE';
    if (has('PAID_LEAVE') !== (c.paidLeave !== null)) return 'PAID_LEAVE';
    if (has('OTHER') !== (c.otherText !== null)) return 'OTHER_TEXT';
    // The account is the employee's to name, so there is a declaration to point at.
    if (has('ACCOUNT_CHANGED') && c.logNumber === null) return 'NEEDS_DECLARATION';
    const days = [c.since, c.diedOn].filter((x) => x !== null);
    // Somebody whose last day is today is no longer employed from tomorrow.
    if (days.some((x) => x > addCalendarDays(receivedOn, 1)) || (c.diedOn !== null && c.diedOn > receivedOn)) return 'NOT_YET';
    if (days.some((x) => x < d.leaveFrom || x > d.leaveTo)) return 'OUTSIDE_THE_LEAVE';
    return c.paidLeave !== null && (c.paidLeave.from > c.paidLeave.to || c.paidLeave.from < d.leaveFrom || c.paidLeave.to > d.leaveTo) ? 'OUTSIDE_THE_LEAVE' : null;
}

/** Kinds that happen once to a paper: a second record of one would report it twice. */
export const happensOnce = (kind: ChangeKind): boolean => kind !== 'PAID_LEAVE' && kind !== 'OTHER' && kind !== 'ACCOUNT_CHANGED';

/** What НОИ holds, with the change beside it. The account it holds is not sent again. */
export function buildChangeCertificate(
    held: CertificatePayload,
    c: BenefitChangeDetails,
    more: { readonly receivedOn: CalendarDay; readonly account: CertifiedAccount | null; readonly versions: readonly ContractTerms[] },
): CertificatePayload {
    return {
        ...held, account: null,
        change: {
            kinds: c.kinds, since: c.since, diedOn: c.diedOn, otherText: c.otherText, paidLeave: c.paidLeave && countedLeave(c.paidLeave, more.versions),
            received: c.logNumber === null ? null : { logNumber: c.logNumber, presentedOn: more.receivedOn },
            account: c.kinds.includes('ACCOUNT_CHANGED') ? more.account : null,
        },
    };
}
