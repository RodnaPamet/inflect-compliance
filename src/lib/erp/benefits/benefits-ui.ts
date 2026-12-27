/**
 * What the benefit screens work out for themselves (Inflect Business P24.2):
 * the API paths, what a state looks like, what comes next, and what each form
 * sends. Pure and client-safe; the server decides everything again.
 *
 * @module lib/erp/benefits/benefits-ui
 */
import type { StatusBadgeVariant } from '@/components/ui/status-badge';
import { ATTEMPT_STEPS, type AttemptStatus } from '@/lib/erp/declarations/contract';
import type { DeadlineState } from '@/lib/erp/hr/wire';
import type { CertificateProblem, DocumentState } from './certificates';
import {
    needsLeaveOrder, needsSixMonths, normalizeNoteNumber, REFUSED_SICK_REASONS, SICK_NOTE_NUMBER,
    type ApplicationForm, type CertificateStatus, type Continuation, type DocumentDetails, type RefusedSickReason,
    type ServiceState, type ServiceStatement, type SickReason,
} from './contract';
import type { BenefitCertificateView, BenefitDetailsView, BenefitDocumentRow, NoiMandateView } from './wire';

// ─── Paths ────────────────────────────────────────────────────────────────

export const BENEFITS_PATH = '/erp/hr/benefits';
export const MANDATES_PATH = `${BENEFITS_PATH}/mandates`;
const DOCUMENTS = `${BENEFITS_PATH}/documents`;
const CERTIFICATES = `${BENEFITS_PATH}/certificates`;
const ATTEMPTS = '/erp/hr/filing-attempts';
const seg = encodeURIComponent;

export const benefitPath = {
    /** The page of one document. */
    page: (documentId: string) => `${BENEFITS_PATH}/${seg(documentId)}`,
    documents: (query: { bookId?: string; openOnly?: boolean; employmentId?: string; cursor?: string } = {}) => {
        const q = new URLSearchParams();
        if (query.bookId) q.set('bookId', query.bookId);
        if (query.employmentId) q.set('employmentId', query.employmentId);
        if (query.openOnly) q.set('openOnly', 'true');
        if (query.cursor) q.set('cursor', query.cursor);
        const text = q.toString();
        return text ? `${DOCUMENTS}?${text}` : DOCUMENTS;
    },
    document: (id: string) => `${DOCUMENTS}/${seg(id)}`,
    documentStep: (id: string, step: 'hold' | 'release' | 'withdrawal' | 'certificates') => `${DOCUMENTS}/${seg(id)}/${step}`,
    certificate: (id: string) => `${CERTIFICATES}/${seg(id)}`,
    certificateStep: (id: string, step: 'submit' | 'approve' | 'discard' | 'content' | 'control-sheet' | 'attempts') => `${CERTIFICATES}/${seg(id)}/${step}`,
    details: (employmentId: string) => `${BENEFITS_PATH}/employments/${seg(employmentId)}/details`,
    mandates: (bookId?: string) => (bookId ? `${MANDATES_PATH}?bookId=${seg(bookId)}` : MANDATES_PATH),
    mandateStep: (id: string, step: 'activation' | 'revocation') => `${MANDATES_PATH}/${seg(id)}/${step}`,
    handoff: `${ATTEMPTS}/handoff`,
    attemptStep: (id: string) => `${ATTEMPTS}/${seg(id)}/steps`,
    protocols: (id: string) => `${ATTEMPTS}/${seg(id)}/protocols`,
    protocol: (id: string, protocolId: string) => `${ATTEMPTS}/${seg(id)}/protocols/${seg(protocolId)}`,
    /** Approved or not, the sick absences that touch a note's days. */
    absences: (employmentId: string, from: string, to: string) =>
        `/erp/hr/absences?${new URLSearchParams({ employmentId, from, to, status: 'APPROVED' }).toString()}`,
} as const;

// ─── What a state looks like ──────────────────────────────────────────────

export const DOCUMENT_STATE_VARIANT: Readonly<Record<DocumentState, StatusBadgeVariant>> = {
    ON_HOLD: 'warning', TO_PREPARE: 'info', IN_PREPARATION: 'info', TO_FILE: 'info', AWAITING_ANSWER: 'warning', RETURNED: 'error',
    ACCEPTED: 'success', TO_DELETE: 'warning', CLOSED: 'neutral',
};

export const CERTIFICATE_STATUS_VARIANT: Readonly<Record<CertificateStatus, StatusBadgeVariant>> = {
    DRAFT: 'neutral', PENDING_APPROVAL: 'warning', APPROVED: 'info', DISCARDED: 'neutral',
};

/** НОИ's answer outranks our own steps once there is one. */
export type CertificateWord = CertificateStatus | 'ACCEPTED' | 'RETURNED';
export const certificateWord = (c: Pick<BenefitCertificateView, 'status' | 'result'>): CertificateWord => (c.result === 'PENDING' ? c.status : c.result);
export const certificateVariant = (c: Pick<BenefitCertificateView, 'status' | 'result'>): StatusBadgeVariant =>
    c.result === 'ACCEPTED' ? 'success' : c.result === 'RETURNED' ? 'error' : CERTIFICATE_STATUS_VARIANT[c.status];

export const MANDATE_STATE_VARIANT: Readonly<Record<NoiMandateView['state'], StatusBadgeVariant>> = {
    REQUESTED: 'warning', NOT_YET_VALID: 'info', LIVE: 'success', EXPIRED: 'neutral', REVOKED: 'neutral',
};

export const ATTEMPT_STATUS_VARIANT: Readonly<Record<AttemptStatus, StatusBadgeVariant>> = {
    READY: 'info', DISPATCHING: 'warning', RECEIVED: 'info', UNKNOWN: 'warning', ACCEPTED: 'success', PARTLY_ACCEPTED: 'warning', REJECTED: 'error', NOT_SENT: 'neutral',
};

const SOON_DAYS = 3;

/** Late, close, or in time; nothing once there is nothing left to file. */
export function deadlineOf(row: Pick<BenefitDocumentRow, 'state' | 'received' | 'overdue' | 'fileBy'>, today: string): DeadlineState | null {
    if (row.received || row.state === 'ACCEPTED' || row.state === 'CLOSED' || row.state === 'ON_HOLD') return null;
    if (row.overdue) return 'LATE';
    const left = (Date.parse(`${row.fileBy}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000;
    return left <= SOON_DAYS ? 'DUE_SOON' : 'ON_TIME';
}

export const NEXT_STEPS = [
    'RELEASE', 'LINK_ABSENCE', 'STATE_SERVICE', 'PREPARE', 'SUBMIT', 'APPROVE', 'FILE', 'RECORD_ANSWER', 'FILE_AGAIN', 'DELETE_RECORD', 'NOTHING',
] as const;
export type NextStep = (typeof NEXT_STEPS)[number];

export function nextStepOf(row: Pick<BenefitDocumentRow, 'state' | 'needsAbsence' | 'needsService' | 'certificate'>): NextStep {
    switch (row.state) {
        case 'ON_HOLD': return 'RELEASE';
        case 'TO_PREPARE': return row.needsAbsence ? 'LINK_ABSENCE' : row.needsService ? 'STATE_SERVICE' : 'PREPARE';
        case 'IN_PREPARATION': return row.certificate?.status === 'PENDING_APPROVAL' ? 'APPROVE' : 'SUBMIT';
        case 'TO_FILE': return 'FILE';
        case 'AWAITING_ANSWER': return 'RECORD_ANSWER';
        case 'RETURNED': return 'FILE_AGAIN';
        case 'TO_DELETE': return 'DELETE_RECORD';
        default: return 'NOTHING';
    }
}

/** Where each missing point is put right. */
export type FixPlace = 'DOCUMENT' | 'ABSENCE' | 'IDENTITY' | 'DETAILS' | 'CONTRACT' | 'PREPARE';
export const PROBLEM_FIX: Readonly<Record<CertificateProblem, FixPlace>> = {
    ABSENCE_NOT_LINKED: 'DOCUMENT', ABSENCE_NOT_APPROVED: 'ABSENCE', ABSENCE_DOES_NOT_COVER: 'ABSENCE', STATUTORY_RECORD_MISSING: 'IDENTITY',
    BENEFIT_DETAILS_MISSING: 'DETAILS', ACCOUNT_NOT_DECLARED: 'DETAILS', SERVICE_NOT_STATED: 'DOCUMENT', NO_CONTRACT_THAT_DAY: 'CONTRACT',
    BEGINS_AFTER_EMPLOYMENT_ENDED: 'CONTRACT', INSURED_THAT_DAY_NOT_STATED: 'PREPARE', CONTRACT_TERM_NOT_STATED: 'PREPARE', LEAVE_ORDER_MISSING: 'DOCUMENT',
};

// ─── The document form ────────────────────────────────────────────────────

/** A reason the note may state and ERP does not certify. */
export type ReasonChoice = SickReason | RefusedSickReason;
/** `OTHER` stands for every annex ERP does not prepare. */
export type FormChoice = ApplicationForm | 'OTHER';
export const isRefusedReason = (reason: string): reason is RefusedSickReason => (REFUSED_SICK_REASONS as readonly string[]).includes(reason);

/** In the order the form asks; a state added to the contract fails here. */
const SERVICE_STATE_ORDER: Readonly<Record<ServiceState, number>> = { MET: 0, NOT_MET: 1, NOT_REQUIRED: 2 };
export const SERVICE_STATES = (Object.keys(SERVICE_STATE_ORDER) as ServiceState[]).sort((a, b) => SERVICE_STATE_ORDER[a] - SERVICE_STATE_ORDER[b]);

export interface ServiceDraft {
    readonly sixMonths: ServiceState | '';
    readonly sixMonthsReachedOn: string;
    readonly twelveMonths: ServiceState | '';
    readonly twelveMonthsReachedOn: string;
    readonly evidenceReference: string;
}

export interface NoteDraft {
    readonly number: string;
    readonly reason: ReasonChoice | '';
    readonly issuedOn: string;
    readonly leaveFrom: string;
    readonly leaveTo: string;
    readonly continuation: Continuation | '';
    readonly continuesNumber: string;
    readonly logNumber: string;
}

export interface ApplicationDraft {
    readonly form: FormChoice | '';
    readonly legalBasis: string;
    readonly capacity: string;
    readonly startsOn: string;
    readonly leaveFrom: string;
    readonly leaveTo: string;
    readonly orderNumber: string;
    readonly orderSignedOn: string;
    readonly childName: string;
    readonly childBornOn: string;
    readonly childIdentifier: string;
    readonly childOrder: number;
    readonly bornTogether: number;
    readonly birthCertificate: string;
    readonly logNumber: string;
}

export const EMPTY_SERVICE: ServiceDraft = { sixMonths: '', sixMonthsReachedOn: '', twelveMonths: '', twelveMonthsReachedOn: '', evidenceReference: '' };
export const EMPTY_NOTE: NoteDraft = { number: '', reason: '', issuedOn: '', leaveFrom: '', leaveTo: '', continuation: '', continuesNumber: '', logNumber: '' };
export const EMPTY_APPLICATION: ApplicationDraft = {
    form: '', legalBasis: '', capacity: '', startsOn: '', leaveFrom: '', leaveTo: '', orderNumber: '', orderSignedOn: '', childName: '', childBornOn: '',
    childIdentifier: '', childOrder: 1, bornTogether: 1, birthCertificate: '', logNumber: '',
};

export function noteDraftOf(d: DocumentDetails): NoteDraft {
    if (d.form !== 'SICK_NOTE') return EMPTY_NOTE;
    const { form: _form, continuesNumber, ...rest } = d;
    return { ...rest, continuesNumber: continuesNumber ?? '' };
}

export function applicationDraftOf(d: DocumentDetails): ApplicationDraft {
    if (d.form === 'SICK_NOTE') return EMPTY_APPLICATION;
    return {
        form: d.form, legalBasis: d.legalBasis, capacity: d.capacity, startsOn: d.startsOn, leaveFrom: d.leaveFrom, leaveTo: d.leaveTo,
        orderNumber: d.leaveOrder?.number ?? '', orderSignedOn: d.leaveOrder?.signedOn ?? '', childName: d.child.fullName, childBornOn: d.child.bornOn,
        childIdentifier: d.child.identifier ?? '', childOrder: d.child.order, bornTogether: d.child.bornTogether, birthCertificate: d.child.birthCertificate, logNumber: d.logNumber,
    };
}

export function serviceDraftOf(s: ServiceStatement | null): ServiceDraft {
    if (!s) return EMPTY_SERVICE;
    return {
        sixMonths: s.sixMonths, sixMonthsReachedOn: s.sixMonthsReachedOn ?? '', twelveMonths: s.twelveMonths, twelveMonthsReachedOn: s.twelveMonthsReachedOn ?? '',
        evidenceReference: s.evidenceReference,
    };
}

/** What a form sends, or the name of the sentence saying what is missing. */
export type Worked<T> = { readonly value: T } | { readonly need: string };
const isDay = (text: string) => /^\d{4}-\d{2}-\d{2}$/.test(text);
const text = (value: string) => value.trim();

export function noteOf(d: NoteDraft): Worked<DocumentDetails> {
    if (d.reason === '') return { need: 'reason' };
    if (isRefusedReason(d.reason)) return { need: 'reasonNotOffered' };
    const number = normalizeNoteNumber(d.number);
    if (!SICK_NOTE_NUMBER.test(number)) return { need: 'number' };
    if (!isDay(d.issuedOn)) return { need: 'issuedOn' };
    if (!isDay(d.leaveFrom) || !isDay(d.leaveTo)) return { need: 'leaveDays' };
    if (d.leaveTo < d.leaveFrom) return { need: 'leaveOrder' };
    if (d.continuation === '') return { need: 'continuation' };
    const continues = d.continuation === 'CONTINUATION' && text(d.continuesNumber) !== '' ? normalizeNoteNumber(d.continuesNumber) : null;
    if (continues !== null && (!SICK_NOTE_NUMBER.test(continues) || continues === number)) return { need: 'continuesNumber' };
    if (text(d.logNumber) === '') return { need: 'logNumber' };
    return {
        value: {
            form: 'SICK_NOTE', number, reason: d.reason, issuedOn: d.issuedOn, leaveFrom: d.leaveFrom, leaveTo: d.leaveTo, continuation: d.continuation,
            continuesNumber: continues, logNumber: text(d.logNumber),
        },
    };
}

export function applicationOf(d: ApplicationDraft): Worked<DocumentDetails> {
    if (d.form === '') return { need: 'form' };
    if (d.form === 'OTHER') return { need: 'formNotOffered' };
    const form = d.form;
    if (text(d.legalBasis).length < 2) return { need: 'legalBasis' };
    if (text(d.capacity).length < 2) return { need: 'capacity' };
    if (!isDay(d.leaveFrom) || !isDay(d.leaveTo)) return { need: 'leaveDays' };
    if (d.leaveTo < d.leaveFrom) return { need: 'leaveOrder' };
    if (!isDay(d.startsOn)) return { need: 'startsOn' };
    const order = text(d.orderNumber) !== '' || d.orderSignedOn !== '';
    if (order && (text(d.orderNumber) === '' || !isDay(d.orderSignedOn))) return { need: 'orderWhole' };
    if (!order && needsLeaveOrder(form)) return { need: 'order' };
    if (text(d.childName).length < 2) return { need: 'childName' };
    if (!isDay(d.childBornOn)) return { need: 'childBornOn' };
    if (text(d.birthCertificate) === '') return { need: 'birthCertificate' };
    if (text(d.logNumber) === '') return { need: 'logNumber' };
    return {
        value: {
            form, legalBasis: text(d.legalBasis), capacity: text(d.capacity), startsOn: d.startsOn, leaveFrom: d.leaveFrom, leaveTo: d.leaveTo,
            leaveOrder: order ? { number: text(d.orderNumber), signedOn: d.orderSignedOn } : null,
            child: {
                fullName: text(d.childName), bornOn: d.childBornOn, identifier: text(d.childIdentifier) || null, order: d.childOrder, bornTogether: d.bornTogether,
                birthCertificate: text(d.birthCertificate),
            },
            logNumber: text(d.logNumber),
        },
    };
}

/** The certificate cannot be prepared without a word on the insured service. */
export function asksService(details: { readonly reason?: string; readonly form?: string }): boolean {
    if (details.form !== undefined && details.form !== 'SICK_NOTE') return true;
    return details.reason !== undefined && details.reason !== '' && !isRefusedReason(details.reason) && needsSixMonths(details.reason as SickReason);
}

/** Left wholly empty it is said later; begun, it has to be whole. */
export function serviceOf(d: ServiceDraft): Worked<ServiceStatement | null> {
    const begun = d.sixMonths !== '' || d.twelveMonths !== '' || text(d.evidenceReference) !== '';
    if (!begun) return { value: null };
    if (d.sixMonths === '' || d.twelveMonths === '') return { need: 'serviceStates' };
    if (text(d.evidenceReference).length < 3) return { need: 'serviceEvidence' };
    const reached = (state: ServiceState, on: string) => (state !== 'NOT_REQUIRED' && isDay(on) ? on : null);
    return {
        value: {
            sixMonths: d.sixMonths, sixMonthsReachedOn: reached(d.sixMonths, d.sixMonthsReachedOn), twelveMonths: d.twelveMonths,
            twelveMonthsReachedOn: reached(d.twelveMonths, d.twelveMonthsReachedOn), evidenceReference: text(d.evidenceReference),
        },
    };
}

// ─── What is said while preparing a certificate ───────────────────────────

/** KEEP says nothing new: what the last certificate said stands. NO takes it back. */
export type Say = 'KEEP' | 'YES' | 'NO';
export interface StatementsDraft {
    readonly insuredThatDay: 'YES' | 'NO' | '';
    readonly probationIs: 'OPEN_ENDED' | 'FIXED_TERM' | '';
    readonly countIn: 'DAYS' | 'HOURS' | '';
    readonly interrupted: Say;
    readonly interruptedFrom: string;
    readonly paid: Say;
    readonly paidFrom: string;
    readonly paidTo: string;
    readonly paidOrder: string;
    readonly paidOrderedOn: string;
    readonly other: string;
    readonly instructionReference: string;
}
export const EMPTY_STATEMENTS: StatementsDraft = {
    insuredThatDay: '', probationIs: '', countIn: '', interrupted: 'KEEP', interruptedFrom: '', paid: 'KEEP', paidFrom: '', paidTo: '', paidOrder: '', paidOrderedOn: '', other: '',
    instructionReference: '',
};

export function statementsOf(d: StatementsDraft, asks: { readonly insured: boolean; readonly probation: boolean; readonly instruction: boolean }): Worked<Readonly<Record<string, unknown>>> {
    if (asks.insured && d.insuredThatDay === '') return { need: 'insuredThatDay' };
    if (asks.probation && d.probationIs === '') return { need: 'probationIs' };
    if (d.interrupted === 'YES' && !isDay(d.interruptedFrom)) return { need: 'interruptedFrom' };
    if (d.paid === 'YES' && (!isDay(d.paidFrom) || !isDay(d.paidTo) || text(d.paidOrder) === '' || !isDay(d.paidOrderedOn))) return { need: 'paidLeave' };
    if (d.paid === 'YES' && d.paidTo < d.paidFrom) return { need: 'leaveOrder' };
    if (asks.instruction && text(d.instructionReference).length < 3) return { need: 'instruction' };
    return {
        value: {
            ...(d.insuredThatDay === '' ? {} : { insuredThatDay: d.insuredThatDay === 'YES' }),
            ...(d.probationIs === '' ? {} : { probationIs: d.probationIs }),
            ...(d.countIn === '' ? {} : { countIn: d.countIn }),
            ...(d.interrupted === 'KEEP' ? {} : { interruptedFrom: d.interrupted === 'YES' ? d.interruptedFrom : null }),
            ...(d.paid === 'KEEP' ? {} : { paidLeave: d.paid === 'YES' ? { from: d.paidFrom, to: d.paidTo, orderNumber: text(d.paidOrder), orderedOn: d.paidOrderedOn } : null }),
            ...(text(d.other) === '' ? {} : { otherCircumstances: text(d.other) }),
            ...(asks.instruction ? { instructionReference: text(d.instructionReference) } : {}),
        },
    };
}

// ─── What НОИ is told of a person ─────────────────────────────────────────

export interface DetailsDraft {
    readonly address: string;
    readonly postcode: string;
    readonly municipality: string;
    readonly district: string;
    readonly phone: string;
    readonly contactEmail: string;
    readonly insuredCode: string;
    /** Off, the account on record stays as it is. */
    readonly declaring: boolean;
    readonly iban: string;
    readonly bic: string;
    readonly bank: string;
    readonly declaredOn: string;
    readonly filedBeforeOn: string;
}

/** The account is never filled in from the one salary goes to: the employee declares it for benefits. */
export function detailsDraftOf(view: BenefitDetailsView | null): DetailsDraft {
    const d = view?.details ?? null;
    return {
        address: d?.address ?? '', postcode: d?.postcode ?? '', municipality: d?.municipality ?? '', district: d?.district ?? '', phone: d?.phone ?? '',
        contactEmail: d?.contactEmail ?? '', insuredCode: d?.insuredCode ?? '', declaring: false, iban: '', bic: '', bank: '', declaredOn: '', filedBeforeOn: '',
    };
}

export function detailsBodyOf(d: DetailsDraft): Worked<Readonly<Record<string, unknown>>> {
    for (const field of ['address', 'municipality', 'district'] as const) if (text(d[field]) === '') return { need: field };
    if (!/^\d{4}$/.test(text(d.postcode))) return { need: 'postcode' };
    if (!/^\d{2}$/.test(text(d.insuredCode))) return { need: 'insuredCode' };
    const body = {
        address: text(d.address), postcode: text(d.postcode), municipality: text(d.municipality), district: text(d.district), phone: text(d.phone) || null,
        contactEmail: text(d.contactEmail) || null, insuredCode: text(d.insuredCode),
    };
    if (!d.declaring) return { value: body };
    if (text(d.iban) === '' || text(d.bic) === '' || text(d.bank) === '') return { need: 'account' };
    if (!isDay(d.declaredOn)) return { need: 'declaredOn' };
    return {
        value: {
            ...body,
            account: { iban: text(d.iban).replace(/\s+/g, '').toUpperCase(), bic: text(d.bic).toUpperCase(), bank: text(d.bank), declaredOn: d.declaredOn, filedBeforeOn: d.filedBeforeOn || null },
        },
    };
}

// ─── Filing attempts ──────────────────────────────────────────────────────

export const ATTEMPT_ACTS = ['RECEIPT', 'DECISION', 'UNCERTAIN', 'NOT_SENT', 'SIGNING_REFUSED', 'RECEIPT_WITHDRAWN'] as const;
export type AttemptAct = (typeof ATTEMPT_ACTS)[number];

/** What the server takes of a filing where it stands, the likeliest first. Handing it off is a step of its own. */
export function attemptActs(status: AttemptStatus): readonly AttemptAct[] {
    return ATTEMPT_ACTS.filter((act) =>
        act === 'DECISION'
            ? ATTEMPT_STEPS.REJECTED.from.includes(status) || ATTEMPT_STEPS.ACCEPTED.from.includes(status)
            : ATTEMPT_STEPS[act].from.includes(status),
    );
}

/** НОИ accepts only what it received: an acceptance waits for the incoming number. */
export const answersFor = (status: AttemptStatus): readonly ('ACCEPTED' | 'REJECTED')[] =>
    (['ACCEPTED', 'REJECTED'] as const).filter((o) => ATTEMPT_STEPS[o].from.includes(status));

/** A day and a clock time as the browser's person means them. */
export function momentOf(day: string, time: string): string | null {
    if (!isDay(day) || !/^\d{2}:\d{2}$/.test(time)) return null;
    const at = new Date(`${day}T${time}`);
    return Number.isNaN(at.getTime()) ? null : at.toISOString();
}

export const isSha256 = (value: string): boolean => /^[0-9a-f]{64}$/i.test(value.trim());

/** Codes one per line, or parted by commas; each once. */
export const codesOf = (value: string): string[] => [...new Set(value.split(/[\s,;]+/).map((c) => c.trim()).filter(Boolean))];

export const PROTOCOL_MAX_BYTES = 2 * 1024 * 1024;
export const PROTOCOL_TYPES = ['application/pdf', 'application/xml', 'text/plain', 'text/html'] as const;
export function protocolTypeOf(file: { readonly type: string; readonly name: string }): (typeof PROTOCOL_TYPES)[number] | null {
    const name = file.name.toLowerCase();
    if (file.type === 'text/xml' || name.endsWith('.xml')) return 'application/xml';
    return PROTOCOL_TYPES.find((t) => t === file.type) ?? null;
}

/** The mandate a person files under today: their own, in force, for this employer. */
export const ownMandateOf = (mandates: readonly NoiMandateView[], userId: string): NoiMandateView | null =>
    mandates.find((m) => m.state === 'LIVE' && m.signerUserId === userId) ?? null;

/** Everybody a mandate in force names, once each. */
export const signersOf = (mandates: readonly NoiMandateView[]): string[] => [
    ...new Set(mandates.flatMap((m) => (m.state === 'LIVE' && m.signerName ? [m.signerName] : []))),
];
