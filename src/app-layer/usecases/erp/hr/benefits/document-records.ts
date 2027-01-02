/**
 * Reading sick notes and benefit applications (Inflect Business P24.2): the
 * row, the paper it stands for, and what it takes to certify it.
 *
 * The paper is encrypted whole. A list opens it for nothing but the rules
 * above it and says only codes and states; the detail is the one read that
 * returns it, and it goes on record.
 */
import type { Prisma } from '@prisma/client';
import type { PrismaTx } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import { notFound } from '@/lib/errors/types';
import { dateAsDay } from '@/lib/erp/books';
import type { CertificateResult, CertificateStatus, DocumentDetails, DocumentKind, DocumentStatus, RecordCode, ServiceStatement, WithdrawalCode, Annex } from '@/lib/erp/benefits/contract';
import { documentDetailsOf, needsSixMonths } from '@/lib/erp/benefits/contract';
import { documentStateOf, isOpenState, type DocumentState, type PastCertificate } from '@/lib/erp/benefits/certificates';
import type { BenefitChangeDetails } from '@/lib/erp/benefits/changes';
import { fileBy } from '@/lib/erp/benefits/deadlines';
import type { BenefitDocumentRow, CertificateSummary } from '@/lib/erp/benefits/wire';
import { isErpRecordId } from '../../policy';
import { openEmploymentWhere } from '../policy';
import { todayIn } from '../records';

const certificateSummarySelect = {
    id: true, annex: true, recordCode: true, sequence: true, certificateStatus: true, certificateResult: true, dueOn: true, refileDueDay: true,
    keyHash: true, contentHash: true, changeId: true, acceptedReference: true,
    attempts: { where: { attemptStatus: { not: 'NOT_SENT' } }, select: { attemptStatus: true }, orderBy: { attemptNo: 'desc' as const }, take: 1 },
} satisfies Prisma.ErpNoiCertificateSelect;

const changeSelect = {
    id: true, documentId: true, receivedOn: true, dueOn: true, benefitChangeDetails: true, changeHash: true, changeStatus: true, version: true,
} satisfies Prisma.ErpBenefitChangeSelect;

export const documentSelect = {
    id: true, bookId: true, employmentId: true, absenceId: true, documentKind: true, documentStatus: true, presentedOn: true, dueOn: true,
    sickDocumentDetails: true, sickDocumentHash: true, insuredServiceStatement: true, serviceStatedByUserId: true, serviceStatedAt: true,
    sickHoldReference: true, heldByUserId: true, heldAt: true, releasedByUserId: true, releasedAt: true, withdrawalCode: true, withdrawnByUserId: true,
    recordedByUserId: true, commandId: true, commandHash: true, version: true, createdAt: true,
    employment: { select: { id: true, employeeId: true, employmentNumber: true, timeZone: true } },
    certificates: { select: certificateSummarySelect, orderBy: { sequence: 'asc' as const } },
    changes: { select: changeSelect, orderBy: [{ receivedOn: 'asc' as const }, { id: 'asc' as const }] },
} satisfies Prisma.ErpSickDocumentSelect;
type Stored = Prisma.ErpSickDocumentGetPayload<{ select: typeof documentSelect }>;

export interface DocumentCertificate extends PastCertificate {
    readonly id: string;
    /** It was handed off. A filing only prepared here has not left yet. */
    readonly attempted: boolean;
    /** НОИ gave it a number, so its deadline is met and only the answer is awaited. */
    readonly received: boolean;
    /** НОИ's incoming number, once it accepted it. */
    readonly acceptedReference: string | null;
    readonly summary: CertificateSummary;
}

/** A change after the certificate, with the certificates prepared for it. */
export interface ChangeRecord {
    readonly id: string;
    readonly documentId: string;
    readonly receivedOn: string;
    readonly dueOn: string;
    readonly details: BenefitChangeDetails;
    readonly changeHash: string;
    readonly withdrawn: boolean;
    readonly version: number;
    readonly certificates: readonly DocumentCertificate[];
}

export interface DocumentRecord extends Omit<Stored, 'documentKind' | 'documentStatus' | 'presentedOn' | 'dueOn' | 'withdrawalCode' | 'certificates' | 'changes'> {
    readonly documentKind: DocumentKind;
    readonly documentStatus: DocumentStatus;
    readonly presentedOn: string;
    readonly dueOn: string;
    readonly withdrawalCode: WithdrawalCode | null;
    readonly details: DocumentDetails;
    readonly service: ServiceStatement | null;
    /** Those about the paper itself: what НОИ holds and what comes next is read from them. */
    readonly certificates: readonly DocumentCertificate[];
    readonly changes: readonly ChangeRecord[];
    /** The number the next one takes: both kinds count. */
    readonly nextSequence: number;
}

function certificateOfDocument(c: Stored['certificates'][number]): DocumentCertificate & { readonly changeId: string | null } {
    const summary: CertificateSummary = {
        id: c.id, annex: c.annex as Annex, recordCode: c.recordCode as RecordCode, sequence: c.sequence, status: c.certificateStatus as CertificateStatus,
        result: c.certificateResult as CertificateResult, dueOn: dateAsDay(c.dueOn), refileDueOn: c.refileDueDay === null ? null : dateAsDay(c.refileDueDay),
    };
    const latest = c.attempts[0]?.attemptStatus ?? null;
    return {
        id: c.id, changeId: c.changeId, recordCode: summary.recordCode, status: summary.status, result: summary.result, keyHash: c.keyHash, contentHash: c.contentHash,
        attempted: latest !== null && latest !== 'READY', received: latest === 'RECEIVED', acceptedReference: c.acceptedReference, summary,
    };
}

/** The database's CHECKs hold the words these columns may carry. */
export function documentOf(d: Stored): DocumentRecord {
    const all = d.certificates.map(certificateOfDocument);
    return {
        ...d,
        documentKind: d.documentKind as DocumentKind, documentStatus: d.documentStatus as DocumentStatus, withdrawalCode: d.withdrawalCode as WithdrawalCode | null,
        presentedOn: dateAsDay(d.presentedOn), dueOn: dateAsDay(d.dueOn),
        details: documentDetailsOf(JSON.parse(d.sickDocumentDetails)),
        service: d.insuredServiceStatement === null ? null : (JSON.parse(d.insuredServiceStatement) as ServiceStatement),
        certificates: all.filter((c) => c.changeId === null),
        changes: d.changes.map((c) => ({
            id: c.id, documentId: c.documentId, receivedOn: dateAsDay(c.receivedOn), dueOn: dateAsDay(c.dueOn), changeHash: c.changeHash,
            details: JSON.parse(c.benefitChangeDetails) as BenefitChangeDetails, withdrawn: c.changeStatus === 'WITHDRAWN', version: c.version,
            certificates: all.filter((x) => x.changeId === c.id),
        })),
        nextSequence: (all.at(-1)?.summary.sequence ?? 0) + 1,
    };
}

export const documentNotFound = () => notFound('Sickness document not found.', { reason: 'ERP_HR_NOT_FOUND' });

/** The one document the caller may open, or a 404 that says nothing more. */
export async function readDocumentInTx(db: PrismaTx, ctx: RequestContext, documentId: string): Promise<DocumentRecord> {
    const d = isErpRecordId(documentId)
        ? await db.erpSickDocument.findFirst({ where: { id: documentId, tenantId: ctx.tenantId, employment: openEmploymentWhere(ctx) }, select: documentSelect })
        : null;
    if (!d) throw documentNotFound();
    return documentOf(d);
}

/** Whether the paper cannot be certified before somebody states the insured service. */
export function lacksService(d: DocumentRecord): boolean {
    return d.service === null && (d.details.form !== 'SICK_NOTE' || needsSixMonths(d.details.reason));
}

/** Where a change stands and by when it is due; null once it is withdrawn. */
export function changeStanding(c: ChangeRecord, timeZone: string, now: Date): { state: DocumentState; dueOn: string; overdue: boolean; certificate: CertificateSummary | null } | null {
    if (c.withdrawn) return null;
    const state = documentStateOf('RECORDED', c.certificates);
    const live = c.certificates.filter((x) => x.status !== 'DISCARDED').at(-1) ?? null;
    const dueOn = live?.result === 'RETURNED' && live.summary.refileDueOn !== null ? live.summary.refileDueOn : live?.result === 'PENDING' ? live.summary.dueOn : c.dueOn;
    const received = state === 'AWAITING_ANSWER' && live?.received === true;
    return { state, dueOn, overdue: !received && isOpenState(state) && dueOn < todayIn(timeZone, now), certificate: live?.summary ?? null };
}

export function documentRow(d: DocumentRecord, name: string, now: Date): BenefitDocumentRow {
    const state = documentStateOf(d.documentStatus, d.certificates);
    const live = d.certificates.filter((c) => c.status !== 'DISCARDED').at(-1) ?? null;
    const dueOn = live?.result === 'RETURNED' && live.summary.refileDueOn !== null ? live.summary.refileDueOn : live?.result === 'PENDING' ? live.summary.dueOn : d.dueOn;
    const received = state === 'AWAITING_ANSWER' && live?.received === true;
    const changes = d.changes.map((c) => changeStanding(c, d.employment.timeZone, now)).filter((c) => c !== null && isOpenState(c.state)).map((c) => c!.dueOn).sort();
    return {
        id: d.id, bookId: d.bookId, person: { employmentId: d.employmentId, employmentNumber: d.employment.employmentNumber, name },
        documentKind: d.documentKind, documentStatus: d.documentStatus, presentedOn: d.presentedOn, dueOn, fileBy: fileBy(dueOn), state,
        received,
        overdue: !received && state !== 'ON_HOLD' && state !== 'TO_DELETE' && isOpenState(state) && dueOn < todayIn(d.employment.timeZone, now),
        needsAbsence: d.documentKind === 'SICK_NOTE' && d.absenceId === null && isOpenState(state), needsService: lacksService(d) && isOpenState(state),
        certificate: live?.summary ?? null, changeDueOn: changes[0] ?? null, changeOverdue: changes.length > 0 && changes[0] < todayIn(d.employment.timeZone, now), version: d.version,
    };
}
