/**
 * What a change after the certificate would tell НОИ (Inflect Business P32.1):
 * the certificate it holds, with the change beside it, read from today's
 * records at every step.
 */
import type { PrismaTx } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import { ConflictError, notFound } from '@/lib/errors/types';
import { buildChangeCertificate } from '@/lib/erp/benefits/changes';
import { standingOf, type CertificatePayload } from '@/lib/erp/benefits/certificates';
import { readVersionsInTx } from '../employment-views';
import type { ChangeRecord, DocumentRecord } from './document-records';
import { benefitDigest } from './gate';
import { accountDigest, assertFiledFromFile, contentDigest, readBenefitDetailsInTx, readStoredCertificateInTx } from './sources';

export function changeIn(d: DocumentRecord, changeId: string): ChangeRecord {
    const found = d.changes.find((c) => c.id === changeId);
    if (!found) throw notFound('Change not found.', { reason: 'ERP_HR_NOT_FOUND' });
    return found;
}

export const needsCertificate = () =>
    new ConflictError('НОИ has accepted no certificate for this document yet. Put what changed into the certificate itself.', { reason: 'ERP_BENEFIT_CHANGE_NEEDS_CERTIFICATE' });

export async function workOutChangeInTx(db: PrismaTx, ctx: RequestContext, d: DocumentRecord, change: ChangeRecord): Promise<{ content: CertificatePayload; sourceHash: string; accountHash: string | null }> {
    const standing = standingOf(d.certificates);
    if (standing === null) throw needsCertificate();
    const held = (await readStoredCertificateInTx(db, ctx.tenantId, standing.id)).content;
    assertFiledFromFile(held);
    const declared = change.details.kinds.includes('ACCOUNT_CHANGED') ? ((await readBenefitDetailsInTx(db, ctx.tenantId, d.employmentId))?.details.account ?? null) : null;
    if (change.details.kinds.includes('ACCOUNT_CHANGED') && declared === null) {
        throw new ConflictError('The records are not complete enough for a certificate.', { reason: 'ERP_BENEFIT_CERTIFICATE_BLOCKED', problems: ['ACCOUNT_NOT_DECLARED'] });
    }
    const content = buildChangeCertificate(held, change.details, {
        receivedOn: change.receivedOn, account: declared && { iban: declared.iban, bic: declared.bic, bank: declared.bank },
        versions: await readVersionsInTx(db, ctx.tenantId, d.employmentId),
    });
    return {
        content, sourceHash: benefitDigest('sources', { change: change.changeHash, standing: standing.id, content: contentDigest(content) }),
        accountHash: declared && accountDigest(declared.iban),
    };
}
