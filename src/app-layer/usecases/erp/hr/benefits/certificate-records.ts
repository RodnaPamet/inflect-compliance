/** Reading a certificate's row, and the view that names codes and states but never what it says (Inflect Business P24.2). */
import type { Prisma } from '@prisma/client';
import type { PrismaTx } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import { notFound } from '@/lib/errors/types';
import { dateAsDay } from '@/lib/erp/books';
import type { Annex, CertificateDiscardCode, CertificateResult, CertificateStatus, RecordCode } from '@/lib/erp/benefits/contract';
import type { CertificateWarning } from '@/lib/erp/benefits/certificates';
import type { BenefitCertificateView } from '@/lib/erp/benefits/wire';
import { isErpRecordId } from '../../policy';
import { ownEmployeeIdsInTx } from '../own';
import { openEmploymentWhere } from '../policy';
import { employeeNamesInTx, memberNamesInTx } from '../records';
import { mayBenefits } from './gate';
import { isNamedSignerInTx } from './mandates';

export const certificateSelect = {
    id: true, bookId: true, employmentId: true, documentId: true, changeId: true, annex: true, recordCode: true, sequence: true, aboutCertificateId: true, contentHash: true,
    sourceHash: true, warningCodes: true, acceptedWarnings: true, dueOn: true, certificateStatus: true, preparedByUserId: true, submittedByUserId: true,
    decidedByUserId: true, decidedAt: true, discardCode: true, certificateResult: true, resultCodes: true, acceptedReference: true, refileDueDay: true, commandHash: true,
    version: true, createdAt: true, employment: { select: { employeeId: true, employmentNumber: true } },
    attempts: { where: { attemptStatus: { not: 'NOT_SENT' } }, select: { id: true }, take: 1 },
} satisfies Prisma.ErpNoiCertificateSelect;
type Stored = Prisma.ErpNoiCertificateGetPayload<{ select: typeof certificateSelect }>;

export interface CertificateRow extends Omit<Stored, 'annex' | 'recordCode' | 'certificateStatus' | 'certificateResult' | 'discardCode' | 'warningCodes' | 'acceptedWarnings'> {
    readonly annex: Annex;
    readonly recordCode: RecordCode;
    readonly certificateStatus: CertificateStatus;
    readonly certificateResult: CertificateResult;
    readonly discardCode: CertificateDiscardCode | null;
    readonly warningCodes: CertificateWarning[];
    readonly acceptedWarnings: CertificateWarning[];
}

/** The database's CHECKs hold the words these columns may carry. */
export const certificateOf = (c: Stored): CertificateRow => c as CertificateRow;

export async function readCertificateInTx(db: PrismaTx, ctx: RequestContext, certificateId: string): Promise<CertificateRow> {
    const c = isErpRecordId(certificateId)
        ? await db.erpNoiCertificate.findFirst({ where: { id: certificateId, tenantId: ctx.tenantId, employment: openEmploymentWhere(ctx) }, select: certificateSelect })
        : null;
    if (!c) throw notFound('Certificate not found.', { reason: 'ERP_HR_NOT_FOUND' });
    return certificateOf(c);
}

export async function certificateViewsInTx(db: PrismaTx, ctx: RequestContext, rows: readonly CertificateRow[], now: Date): Promise<BenefitCertificateView[]> {
    const { tenantId, userId } = ctx;
    const people = await employeeNamesInTx(db, tenantId, rows.map((c) => c.employment.employeeId));
    const members = await memberNamesInTx(db, tenantId, rows.flatMap((c) => [c.preparedByUserId, c.submittedByUserId, c.decidedByUserId]));
    const own = await ownEmployeeIdsInTx(db, ctx);
    const signs = new Map<string, boolean>();
    for (const bookId of new Set(rows.map((c) => c.bookId))) signs.set(bookId, await isNamedSignerInTx(db, ctx, bookId, now));
    return rows.map((c) => {
        const others = !own.has(c.employment.employeeId);
        const { certificateStatus: status } = c;
        return {
            id: c.id, annex: c.annex, recordCode: c.recordCode, sequence: c.sequence, status, result: c.certificateResult, dueOn: dateAsDay(c.dueOn),
            refileDueOn: c.refileDueDay && dateAsDay(c.refileDueDay), bookId: c.bookId, documentId: c.documentId, changeId: c.changeId,
            person: { employmentId: c.employmentId, employmentNumber: c.employment.employmentNumber, name: people.get(c.employment.employeeId) ?? '' },
            warnings: c.warningCodes, acceptedWarnings: c.acceptedWarnings, contentHash: c.contentHash, preparedByName: members.get(c.preparedByUserId) ?? null,
            submittedByName: members.get(c.submittedByUserId ?? '') ?? null, decidedByName: members.get(c.decidedByUserId ?? '') ?? null, discardCode: c.discardCode,
            resultCodes: c.resultCodes, acceptedReference: c.acceptedReference, createdAt: c.createdAt.toISOString(), version: c.version,
            can: {
                submit: others && status === 'DRAFT' && mayBenefits(ctx, 'manage'),
                approve: others && status === 'PENDING_APPROVAL' && mayBenefits(ctx, 'approve') && c.preparedByUserId !== userId && c.submittedByUserId !== userId,
                discard: others && status !== 'DISCARDED' && c.certificateResult === 'PENDING' && c.attempts.length === 0 && (mayBenefits(ctx, 'manage') || mayBenefits(ctx, 'approve')),
                readContent: others && signs.get(c.bookId) === true,
            },
        };
    });
}
export const certificateViewInTx = async (db: PrismaTx, ctx: RequestContext, row: CertificateRow, now: Date): Promise<BenefitCertificateView> =>
    (await certificateViewsInTx(db, ctx, [row], now))[0];
