/**
 * What a certificate to НОИ says, and which one comes next (Inflect Business
 * P24.2). Pure: the caller reads the records and hashes the result.
 *
 * A builder returns either the whole certificate or the codes of what is
 * missing, never a half-filled one. Nothing is guessed: what ERP does not
 * hold is stated by a person or is a problem with a name.
 *
 * @module lib/erp/benefits/certificates
 */
import { eachDay, isScheduledDay, versionInForce, type ContractTerms } from '@/lib/erp/hr/contracts';
import { addCalendarDays, type CalendarDay } from '@/lib/working-days';
import {
    needsLeaveOrder, needsSixMonths, type ApplicationDetails, type ApplicationForm, type BenefitDetails, type ChildDetails,
    type Continuation, type DocumentStatus, type RecordCode, type ServiceState, type ServiceStatement, type SickNoteDetails, type SickReason,
} from './contract';
import { asksAdoption, asksDischarge, asksSixMonths, countsDays, type Capacity, type ChangeKind } from './noi-codes';
import { compareWithOthers, periodLines, wholeHours, type NoteStanding, type NoteWarning, type PeriodLine } from './periods';

export type CertificateProblem =
    | 'ABSENCE_NOT_LINKED'
    | 'ABSENCE_NOT_APPROVED'
    | 'ABSENCE_DOES_NOT_COVER'
    | 'STATUTORY_RECORD_MISSING'
    | 'BENEFIT_DETAILS_MISSING'
    | 'TOWN_NOT_STATED'
    | 'APPLICATION_NOT_CODED'
    | 'ACCOUNT_NOT_DECLARED'
    | 'SERVICE_NOT_STATED'
    | 'NO_CONTRACT_THAT_DAY'
    | 'BEGINS_AFTER_EMPLOYMENT_ENDED'
    | 'INSURED_THAT_DAY_NOT_STATED'
    | 'CONTRACT_TERM_NOT_STATED'
    | 'LEAVE_ORDER_MISSING';

/** Said while preparing the certificate, so missing until then stops nobody from starting. */
export const STATED_WHEN_PREPARING: readonly CertificateProblem[] = ['INSURED_THAT_DAY_NOT_STATED', 'CONTRACT_TERM_NOT_STATED'];

export type CertificateWarning =
    | NoteWarning
    | 'ABSENCE_DATES_DIFFER'
    | 'NO_WORKING_DAYS'
    | 'PAST_DUE'
    | 'OTHER_EMPLOYMENTS_HERE'
    | 'PROBATION_CONTRACT'
    | 'NAME_PARTS_GUESSED'
    | 'CORRECTION_ON_INSTRUCTION';

export interface CertifiedPerson {
    readonly fullName: string;
    readonly identifierKind: 'EGN' | 'LNCH' | 'NAP_SERVICE_NUMBER';
    readonly identifier: string;
}

/** Nothing here is optional: a field with no value says so with null. */
interface CertificateHead {
    readonly employer: { readonly title: string; readonly taxpayerId: string };
    readonly person: CertifiedPerson & Omit<BenefitDetails, 'account' | 'insuredCode'>;
    readonly contract: { readonly basis: 'OPEN_ENDED' | 'FIXED_TERM'; readonly endsOn: CalendarDay | null };
    readonly insuredCode: string;
    /** How many employments the person has with this employer, and which one this is. */
    readonly relationships: number;
    readonly serial: number;
    /** The first day after the last insured one, when that falls before the leave ends. */
    readonly endedFrom: CalendarDay | null;
    readonly interruptedFrom: CalendarDay | null;
    readonly received: { readonly logNumber: string; readonly presentedOn: CalendarDay };
    /** Filed once, with the first certificate that carries it. */
    readonly account: CertifiedAccount | null;
    readonly otherCircumstances: string | null;
    /** Section II. On a certificate of a change alone, whose other fields repeat what НОИ holds. */
    readonly change?: CertifiedChange;
}

export interface CertifiedAccount {
    readonly iban: string;
    readonly bic: string;
    readonly bank: string;
}

/** What changed after НОИ accepted the certificate. */
export interface CertifiedChange {
    readonly kinds: readonly ChangeKind[];
    readonly diedOn: CalendarDay | null;
    readonly since: CalendarDay | null;
    readonly paidLeave: CountedLeave | null;
    readonly otherText: string | null;
    /** The employee's own declaration, when there was one. */
    readonly received: { readonly logNumber: string; readonly presentedOn: CalendarDay } | null;
    readonly account: CertifiedAccount | null;
}

/** A service asked for, or `NOT_REQUIRED`. */
export interface ServiceAsked {
    readonly state: ServiceState;
    readonly reachedOn: CalendarDay | null;
}

export interface Annex9 extends CertificateHead {
    readonly annex: 'ANNEX_9';
    readonly note: {
        readonly number: string;
        readonly issuedOn: CalendarDay;
        readonly from: CalendarDay;
        readonly to: CalendarDay;
        readonly reason: SickReason;
        readonly continuation: Continuation;
    };
    readonly insuredThatDay: boolean;
    readonly sixMonths: ServiceAsked;
    readonly twelveMonths: ServiceAsked;
    readonly lines: readonly PeriodLine[];
    readonly paidLeave: CountedLeave | null;
}

export interface Annex10 extends CertificateHead {
    readonly annex: 'ANNEX_10';
    readonly application: {
        readonly form: ApplicationForm;
        readonly capacity: Capacity;
        readonly leaveReason: number | null;
        readonly from: CalendarDay;
        readonly to: CalendarDay;
        readonly leaveOrder: { readonly number: string; readonly signedOn: CalendarDay } | null;
        readonly dischargedOn: CalendarDay | null;
        readonly adoption: { readonly handedOverOn: CalendarDay; readonly courtOn: CalendarDay } | null;
    };
    readonly children: readonly ChildDetails[];
    readonly insuredThatDay: boolean;
    /** One of the two is asked, by the benefit. */
    readonly sixMonths: ServiceAsked;
    readonly twelveMonths: ServiceAsked;
    /** Daily working time in the month the benefit begins. */
    readonly dailyHours: number;
    /** Only for the leaves НОИ counts day by day; otherwise empty. */
    readonly lines: readonly PeriodLine[];
}

export type CertificatePayload = Annex9 | Annex10;

export interface PaidLeaveTaken {
    readonly from: CalendarDay;
    readonly to: CalendarDay;
    readonly orderNumber: string;
    readonly orderedOn: CalendarDay;
}
export interface LeaveLine {
    readonly from: CalendarDay;
    readonly to: CalendarDay;
    readonly workingDays: number;
}
export interface CountedLeave extends PaidLeaveTaken {
    /** One a calendar month. */
    readonly lines: readonly LeaveLine[];
}

/** What a person states while preparing, because no record says it. */
export interface CertificateStatements {
    /** Asked when unpaid leave covers the first day. */
    readonly insuredThatDay?: boolean;
    /** Asked for a probation contract: НОИ's form knows only the two. */
    readonly probationIs?: 'OPEN_ENDED' | 'FIXED_TERM';
    readonly countIn?: 'DAYS' | 'HOURS';
    readonly interruptedFrom?: CalendarDay | null;
    readonly paidLeave?: PaidLeaveTaken | null;
    readonly otherCircumstances?: string | null;
}

export type BasisTerms = ContractTerms & { readonly contractBasis: 'INDEFINITE' | 'FIXED_TERM' | 'PROBATION' };

export interface CertificateSources {
    readonly employer: { readonly title: string; readonly taxpayerId: string };
    readonly person: CertifiedPerson | null;
    readonly details: BenefitDetails | null;
    /**
     * The account the certificate carries: the one НОИ took with it, once it
     * has, and until then the one declared, unless another certificate filed it.
     */
    readonly account: CertifiedAccount | null;
    /** НОИ took the certificate before the employment ended: the end is a change, never a correction. */
    readonly endIsChange: boolean;
    readonly versions: readonly BasisTerms[];
    readonly startedOn: CalendarDay | null;
    readonly endedOn: CalendarDay | null;
    readonly relationships: number;
    readonly serial: number;
    readonly service: ServiceStatement | null;
    readonly absence: { readonly from: CalendarDay; readonly to: CalendarDay; readonly approved: boolean } | null;
    /** Approved unpaid leave on the first day. */
    readonly unpaidThatDay: boolean;
    readonly otherNotes: readonly NoteStanding[];
    readonly presentedOn: CalendarDay;
    readonly statements: CertificateStatements;
}

export type Built<T> =
    | { readonly payload: T; readonly problems: readonly []; readonly warnings: readonly CertificateWarning[] }
    | { readonly payload: null; readonly problems: readonly CertificateProblem[]; readonly warnings: readonly CertificateWarning[] };

function headOf(s: CertificateSources, day: CalendarDay, until: CalendarDay, logNumber: string) {
    const problems: CertificateProblem[] = [];
    const warnings: CertificateWarning[] = [];
    const terms = versionInForce(s.versions, day);
    if (!terms || s.startedOn === null || day < s.startedOn) problems.push('NO_CONTRACT_THAT_DAY');
    if (s.endedOn !== null && day > s.endedOn) problems.push('BEGINS_AFTER_EMPLOYMENT_ENDED');
    if (!s.person) problems.push('STATUTORY_RECORD_MISSING');
    if (!s.details) problems.push('BENEFIT_DETAILS_MISSING');
    else {
        if (s.details.city === '' || s.details.city === undefined) problems.push('TOWN_NOT_STATED');
        if (!s.details.account) problems.push('ACCOUNT_NOT_DECLARED');
    }
    if (s.person && !namePartsOf(s.person.fullName).certain) warnings.push('NAME_PARTS_GUESSED');
    if (s.unpaidThatDay && s.statements.insuredThatDay === undefined) problems.push('INSURED_THAT_DAY_NOT_STATED');
    let basis: 'OPEN_ENDED' | 'FIXED_TERM' = terms?.contractBasis === 'FIXED_TERM' ? 'FIXED_TERM' : 'OPEN_ENDED';
    if (terms?.contractBasis === 'PROBATION') {
        warnings.push('PROBATION_CONTRACT');
        if (s.statements.probationIs === undefined) problems.push('CONTRACT_TERM_NOT_STATED');
        else basis = s.statements.probationIs;
    }
    if (s.relationships > 1) warnings.push('OTHER_EMPLOYMENTS_HERE');
    const head = (): CertificateHead => {
        const { account: _declared, insuredCode, ...lives } = s.details as BenefitDetails;
        return {
            employer: s.employer,
            person: { ...(s.person as CertifiedPerson), ...lives },
            contract: { basis, endsOn: basis === 'FIXED_TERM' ? (terms?.termEndsOn ?? null) : null },
            insuredCode, relationships: s.relationships, serial: s.serial,
            endedFrom: s.endedOn === null || s.endedOn >= until || s.endIsChange ? null : addCalendarDays(s.endedOn, 1),
            interruptedFrom: s.statements.interruptedFrom ?? null,
            received: { logNumber, presentedOn: s.presentedOn },
            account: s.account,
            otherCircumstances: s.statements.otherCircumstances ?? null,
        };
    };
    return { problems, warnings, terms, head };
}

/** The given, the father's and the family name: the first word, the second, and the rest. Three words say it for certain. */
export function namePartsOf(fullName: string): { readonly first: string; readonly middle: string; readonly family: string; readonly certain: boolean } {
    const words = fullName.trim().split(/\s+/);
    const certain = words.length === 3;
    if (words.length === 1) return { first: '', middle: '', family: words[0], certain };
    return words.length === 2 ? { first: words[0], middle: '', family: words[1], certain } : { first: words[0], middle: words[1], family: words.slice(2).join(' '), certain };
}

/** Paid leave inside the paper's days: its scheduled working days, month by month. */
export function countedLeave(leave: PaidLeaveTaken, versions: readonly ContractTerms[]): CountedLeave {
    const lines: Array<{ from: CalendarDay; to: CalendarDay; workingDays: number }> = [];
    for (const day of eachDay(leave.from, leave.to)) {
        let line = lines[lines.length - 1];
        if (!line || line.from.slice(0, 7) !== day.slice(0, 7)) lines.push((line = { from: day, to: day, workingDays: 0 }));
        line.to = day;
        const terms = versionInForce(versions, day);
        if (terms && isScheduledDay(terms, day)) line.workingDays += 1;
    }
    return { ...leave, lines };
}

const NOT_ASKED: ServiceAsked = { state: 'NOT_REQUIRED', reachedOn: null };

/** Annex 9: one sick note, for one employment. */
export function buildAnnex9(note: SickNoteDetails, self: NoteStanding, s: CertificateSources): Built<Annex9> {
    const { problems, warnings, head } = headOf(s, note.leaveFrom, note.leaveTo, note.logNumber);
    if (!s.absence) problems.push('ABSENCE_NOT_LINKED');
    else if (!s.absence.approved) problems.push('ABSENCE_NOT_APPROVED');
    else {
        // An absence ends with the employment; the note may go on.
        const until = s.endedOn !== null && s.endedOn < note.leaveTo ? s.endedOn : note.leaveTo;
        if (s.absence.from > note.leaveFrom || s.absence.to < until) problems.push('ABSENCE_DOES_NOT_COVER');
        else if (s.absence.from !== note.leaveFrom || s.absence.to !== until) warnings.push('ABSENCE_DATES_DIFFER');
    }
    const needed = needsSixMonths(note.reason);
    if (needed && !s.service) problems.push('SERVICE_NOT_STATED');
    const compared = compareWithOthers(self, s.otherNotes);
    warnings.push(...compared.warnings);
    const sixMonths = needed
        ? { state: s.service?.sixMonths ?? 'NOT_REQUIRED', reachedOn: s.service?.sixMonthsReachedOn ?? null }
        : { state: 'NOT_REQUIRED' as const, reachedOn: null };
    if (problems.length > 0) return { payload: null, problems, warnings };
    const leave = s.statements.paidLeave ?? null;
    const lines = periodLines({
        from: note.leaveFrom, to: note.leaveTo, versions: s.versions, endedOn: s.endIsChange ? null : s.endedOn, countIn: s.statements.countIn ?? 'DAYS',
        continuation: note.continuation, service: sixMonths, earlier: compared.earlier,
    });
    if (lines.every((l) => (l.workingDays ?? l.hours) === 0)) warnings.push('NO_WORKING_DAYS');
    return {
        problems: [], warnings,
        payload: {
            annex: 'ANNEX_9', ...head(),
            note: { number: note.number, issuedOn: note.issuedOn, from: note.leaveFrom, to: note.leaveTo, reason: note.reason, continuation: note.continuation },
            insuredThatDay: s.statements.insuredThatDay ?? true,
            sixMonths,
            twelveMonths: { state: s.service?.twelveMonths ?? 'NOT_REQUIRED', reachedOn: s.service?.twelveMonthsReachedOn ?? null },
            lines, paidLeave: leave && countedLeave(leave, s.versions),
        },
    };
}

/** Annex 10: one application for a maternity or childcare benefit. */
export function buildAnnex10(application: ApplicationDetails, s: CertificateSources): Built<Annex10> {
    const { problems, warnings, head, terms } = headOf(s, application.leaveFrom, application.leaveTo, application.logNumber);
    const { children, form, capacity, leaveReason, leaveFrom, leaveTo, leaveOrder, dischargedOn, adoption } = application;
    const six = asksSixMonths(form);
    const asked: ServiceAsked | null = s.service && (six
        ? { state: s.service.sixMonths, reachedOn: s.service.sixMonthsReachedOn }
        : { state: s.service.twelveMonths, reachedOn: s.service.twelveMonthsReachedOn });
    if (!asked || asked.state === 'NOT_REQUIRED') problems.push('SERVICE_NOT_STATED');
    if (leaveOrder === null && needsLeaveOrder(form)) problems.push('LEAVE_ORDER_MISSING');
    if (capacity === null || (leaveReason === null && needsLeaveOrder(form)) || (dischargedOn === null && asksDischarge(form, capacity)) || (adoption === null && asksAdoption(form, capacity))) {
        problems.push('APPLICATION_NOT_CODED');
    }
    if (children.some((c) => !namePartsOf(c.fullName).certain) && !warnings.includes('NAME_PARTS_GUESSED')) warnings.push('NAME_PARTS_GUESSED');
    if (problems.length > 0 || capacity === null || asked === null) return { payload: null, problems, warnings };
    return {
        problems: [], warnings,
        payload: {
            annex: 'ANNEX_10', ...head(),
            application: { form, capacity, leaveReason, from: leaveFrom, to: leaveTo, leaveOrder, dischargedOn, adoption }, children,
            insuredThatDay: s.statements.insuredThatDay ?? true,
            sixMonths: six ? asked : NOT_ASKED,
            twelveMonths: six ? NOT_ASKED : asked,
            dailyHours: wholeHours(terms?.dailyMinutes ?? 0),
            // The fund pays from the first day: no employer's days come first.
            lines: !countsDays(form) ? [] : periodLines({
                from: leaveFrom, to: leaveTo, versions: s.versions, endedOn: s.endIsChange ? null : s.endedOn, countIn: s.statements.countIn ?? 'DAYS',
                continuation: 'CONTINUATION', service: asked, earlier: [],
            }),
        },
    };
}

/** Everything НОИ's file asks for is in it. A certificate from before P32 names no town, and an application's in words. */
export const isPreparedAnew = (p: CertificatePayload): boolean => p.person.city !== undefined && (p.annex === 'ANNEX_9' || p.children !== undefined);

/** The fields НОИ knows a certificate by: a mistake in one is deleted and presented anew, never corrected. */
export function keyFieldsOf(p: CertificatePayload): Readonly<Record<string, string | number>> {
    const common = { annex: p.annex, person: p.person.identifier, employer: p.employer.taxpayerId, relationships: p.relationships, serial: p.serial };
    return p.annex === 'ANNEX_9'
        ? { ...common, number: p.note.number }
        : { ...common, startsOn: p.application.from, form: p.application.form };
}

export type NextRecord =
    | { readonly code: RecordCode; readonly why: 'FIRST' | 'RETURNED' | 'DELETED' | 'WITHDRAWN' | 'KEY_FIELD_CHANGED' | 'CONTENT_CHANGED' | 'CHANGE_RETURNED' }
    | { readonly code: null; readonly why: 'NOT_ANSWERED' | 'NOTHING_CHANGED' | 'NEVER_FILED' | 'ON_HOLD' };

/** A document's certificates, oldest first. */
export interface PastCertificate {
    readonly recordCode: RecordCode;
    readonly status: 'DRAFT' | 'PENDING_APPROVAL' | 'APPROVED' | 'DISCARDED';
    readonly result: 'PENDING' | 'ACCEPTED' | 'RETURNED';
    readonly keyHash: string;
    readonly contentHash: string;
}

/** What НОИ holds now: the last accepted certificate, unless that was a deletion. */
export function standingOf<T extends PastCertificate>(past: readonly T[]): T | null {
    const last = [...past].reverse().find((c) => c.result === 'ACCEPTED') ?? null;
    return last !== null && last.recordCode !== 'DELETE' ? last : null;
}

/**
 * Which certificate a document needs next. `wanted` is what would be filed
 * from today's records, null when it cannot be built.
 */
export function nextRecord(
    documentStatus: DocumentStatus,
    past: readonly PastCertificate[],
    wanted: { readonly keyHash: string; readonly contentHash: string } | null,
): NextRecord {
    const live = past.filter((c) => c.status !== 'DISCARDED');
    if (live.some((c) => c.result === 'PENDING')) return { code: null, why: 'NOT_ANSWERED' };
    const standing = standingOf(live);
    const last = live[live.length - 1] ?? null;
    if (documentStatus === 'ANNULLED' || documentStatus === 'CANCELLED') {
        return standing ? { code: 'DELETE', why: 'WITHDRAWN' } : { code: null, why: 'NEVER_FILED' };
    }
    if (documentStatus === 'ON_HOLD') return { code: null, why: 'ON_HOLD' };
    if (!standing) return { code: 'PRESENT', why: last === null ? 'FIRST' : last.result === 'RETURNED' ? 'RETURNED' : 'DELETED' };
    if (wanted && wanted.keyHash !== standing.keyHash) return { code: 'DELETE', why: 'KEY_FIELD_CHANGED' };
    if (wanted && wanted.contentHash !== standing.contentHash) return { code: 'CORRECT', why: 'CONTENT_CHANGED' };
    if (last !== null && last.result === 'RETURNED' && last.recordCode === 'DELETE') return { code: 'DELETE', why: 'CHANGE_RETURNED' };
    return { code: null, why: 'NOTHING_CHANGED' };
}

/** Where a document stands, from its certificates alone. Opening it also compares what is filed with today's records. */
export type DocumentState =
    | 'ON_HOLD' | 'TO_PREPARE' | 'IN_PREPARATION' | 'TO_FILE' | 'AWAITING_ANSWER' | 'RETURNED' | 'ACCEPTED' | 'TO_DELETE' | 'CLOSED';

export function documentStateOf(documentStatus: DocumentStatus, past: ReadonlyArray<PastCertificate & { readonly attempted: boolean }>): DocumentState {
    const open = past.find((c) => c.status !== 'DISCARDED' && c.result === 'PENDING');
    if (open) return open.status !== 'APPROVED' ? 'IN_PREPARATION' : open.attempted ? 'AWAITING_ANSWER' : 'TO_FILE';
    const last = past.filter((c) => c.status !== 'DISCARDED').at(-1) ?? null;
    const next = nextRecord(documentStatus, past, null);
    if (next.why === 'ON_HOLD') return 'ON_HOLD';
    if (next.why === 'NEVER_FILED') return 'CLOSED';
    if (last?.result === 'RETURNED') return 'RETURNED';
    if (next.code === 'DELETE') return 'TO_DELETE';
    return next.code === 'PRESENT' ? 'TO_PREPARE' : 'ACCEPTED';
}

/** Something is still to be prepared, filed or answered. */
export const isOpenState = (state: DocumentState): boolean => state !== 'ACCEPTED' && state !== 'CLOSED';
