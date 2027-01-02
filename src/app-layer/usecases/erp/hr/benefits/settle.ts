/**
 * What the shared filing attempts ask of a certificate (Inflect Business
 * P24.2): what they file, and where НОИ's answer goes.
 */
import type { PrismaTx } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError } from '@/lib/errors/types';
import { dateAsDay, dayAsDate } from '@/lib/erp/books';
import { leaveStartOf, type Annex, type CertificateResult, type CertificateStatus, type RecordCode } from '@/lib/erp/benefits/contract';
import { presentAgainDueOn, refileDueOn } from '@/lib/erp/benefits/deadlines';
import { sofiaDay } from '../../tax-support';
import { invalidField, requireReference } from '../payroll/setup';
import { lockEmploymentInTx, lockTimeMonthsInTx } from '../records';
import { readCertificateInTx } from './certificate-records';
import { sourceMovedInTx } from './certificates';
import { readDocumentInTx } from './document-records';

export interface CertificateForAttempt {
    readonly id: string;
    readonly bookId: string;
    readonly documentId: string;
    readonly annex: Annex;
    readonly recordCode: RecordCode;
    readonly contentHash: string;
    /** The month the paper was handed over in. */
    readonly periodLabel: string;
    readonly dueOn: string;
    readonly status: CertificateStatus;
    /** НОИ has answered. */
    readonly decided: boolean;
    /** The records moved after the approval: file nothing, discard it and prepare it again. */
    readonly sourceChanged: boolean;
}

/** Call it before any other lock of the attempt: it takes the employer's time lock, then the employment's. */
export async function certificateForAttemptInTx(db: PrismaTx, ctx: RequestContext, certificateId: string): Promise<CertificateForAttempt> {
    const peek = await readCertificateInTx(db, ctx, certificateId);
    await lockTimeMonthsInTx(db, ctx.tenantId, peek.bookId);
    await lockEmploymentInTx(db, ctx.tenantId, peek.employmentId);
    const c = await readCertificateInTx(db, ctx, certificateId);
    const d = await readDocumentInTx(db, ctx, c.documentId);
    return {
        id: c.id, bookId: c.bookId, documentId: c.documentId, annex: c.annex, recordCode: c.recordCode, contentHash: c.contentHash,
        periodLabel: (d.changes.find((x) => x.id === c.changeId)?.receivedOn ?? d.presentedOn).slice(0, 7), dueOn: dateAsDay(c.dueOn), status: c.certificateStatus, decided: c.certificateResult !== 'PENDING',
        sourceChanged: c.certificateResult === 'PENDING' && (await sourceMovedInTx(db, ctx, c)),
    };
}

export interface CertificateAnswer {
    readonly outcome: 'ACCEPTED' | 'REJECTED';
    /** НОИ's error codes; at least one when it refused. */
    readonly codes: readonly string[];
    readonly incomingNumber: string | null;
    readonly decidedAt: Date;
}

export interface SettledCertificate {
    readonly certificateId: string;
    readonly documentId: string;
    readonly result: Exclude<CertificateResult, 'PENDING'>;
    /** What is filed next for the document, or for the change after it, and by when; null when nothing is. */
    readonly refile: { readonly documentId: string; readonly changeId: string | null; readonly recordCode: RecordCode; readonly dueOn: string } | null;
}

const MAX_CODES = 50;
/** A code, never a name, an identifier or a note's number. */
const CODE = /^(?!.*\d{7})[A-Za-z0-9_.-]{1,40}$/;

function cleanCodes(codes: readonly string[]): string[] {
    const clean = [...new Set(codes.map((c) => c.trim()))].sort();
    if (clean.length > MAX_CODES || clean.some((c) => !CODE.test(c))) {
        throw badRequest('Write error codes only: letters, digits, dots and dashes, and never a number from the certificate.', invalidField('codes'));
    }
    return clean;
}

/**
 * Write НОИ's answer once. The attempt is settled first, in the same
 * transaction, because the database takes a certificate's result only from it.
 */
export async function settleCertificateInTx(db: PrismaTx, ctx: RequestContext, certificateId: string, answer: CertificateAnswer): Promise<SettledCertificate> {
    const c = await readCertificateInTx(db, ctx, certificateId);
    const d = await readDocumentInTx(db, ctx, c.documentId);
    const accepted = answer.outcome === 'ACCEPTED';
    const result = accepted ? 'ACCEPTED' : 'RETURNED';
    const codes = cleanCodes(answer.codes);
    if (!accepted && codes.length === 0) throw badRequest('Say which codes НОИ returned the certificate with.', { reason: 'ERP_BENEFIT_RESULT_CODES', field: 'codes' });
    const acceptedReference = accepted ? requireReference(answer.incomingNumber ?? '', 'incomingNumber') : null;
    const day = sofiaDay(answer.decidedAt);
    const refileOn = refileDueOn(day);
    const settled = (dueOn: string): SettledCertificate => ({
        certificateId: c.id, documentId: c.documentId, result,
        refile: !accepted ? { documentId: c.documentId, changeId: c.changeId, recordCode: c.recordCode, dueOn }
            : c.recordCode === 'DELETE' && d.documentStatus === 'RECORDED' ? { documentId: c.documentId, changeId: null, recordCode: 'PRESENT', dueOn: presentAgainDueOn(d.dueOn, leaveStartOf(d.details), day) } : null,
    });
    if (c.certificateResult !== 'PENDING') {
        if (c.certificateResult !== result || c.acceptedReference !== acceptedReference || c.resultCodes.join() !== codes.join()) {
            throw new ConflictError('НОИ already answered this certificate.', { reason: 'ERP_BENEFIT_ALREADY_ANSWERED' });
        }
        return settled(c.refileDueDay ? dateAsDay(c.refileDueDay) : refileOn);
    }
    const { count } = await db.erpNoiCertificate.updateMany({
        where: { id: c.id, tenantId: ctx.tenantId, version: c.version, certificateResult: 'PENDING' },
        data: { certificateResult: result, resultCodes: codes, acceptedReference, resultAt: answer.decidedAt, refileDueDay: accepted ? null : dayAsDate(refileOn), version: c.version + 1 },
    });
    if (count !== 1) throw new ConflictError('НОИ already answered this certificate.', { reason: 'ERP_BENEFIT_ALREADY_ANSWERED' });
    await logEvent(db, ctx, {
        action: 'ERP_NOI_CERTIFICATE_ANSWERED', entityType: 'ErpNoiCertificate', entityId: c.id,
        detailsJson: { category: 'custom', event: 'erp_noi_certificate_answered', bookId: c.bookId, annex: c.annex, recordCode: c.recordCode, result, codes },
    });
    return settled(refileOn);
}
