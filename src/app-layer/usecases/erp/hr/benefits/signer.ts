/** The one person who reads what a certificate says: named by a live mandate for its employer, and never about themselves. */
import type { RequestContext } from '@/app-layer/types';
import { assertNotOwnRecord } from '../own';
import { refuseHr } from '../policy';
import { readCertificateInTx } from './certificate-records';
import { assertBenefits, readBenefits } from './gate';
import { isNamedSignerInTx } from './mandates';

export async function assertReadsCertificate(ctx: RequestContext, certificateId: string, now: Date = new Date()): Promise<void> {
    await assertBenefits(ctx, 'view', 'ErpNoiCertificate', certificateId);
    await assertNotOwnRecord(ctx, 'certificate', certificateId);
    const named = await readBenefits(ctx, async (db) => isNamedSignerInTx(db, ctx, (await readCertificateInTx(db, ctx, certificateId)).bookId, now));
    if (!named) await refuseHr(ctx, 'ErpNoiCertificate', certificateId, 'ERP_BENEFIT_NOT_THE_SIGNER');
}
