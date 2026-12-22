/**
 * Who signed the approved statements (Inflect Business P18.3). The statements
 * are signed outside Inflect; a person records that the signed copy of these
 * exact figures exists, on which day and where it is kept. No name, key,
 * certificate or password is asked for or stored: the reference leads to the
 * signed document, which names the person.
 */
import type { Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { ConflictError } from '@/lib/errors/types';
import { dateAsDay, dayAsDate } from '@/lib/erp/books';
import { requiredSigners, SIGNER_ROLES, type SignerRole } from '@/lib/erp/statements/profile';
import { assertErp, assertErpPerson, erpStaleVersion } from '../policy';
import { lockTaxBook, oneOf, sofiaDay } from '../tax-support';
import { readStatementSetInTx, type StatementSetRow } from './sets';
import { cleanEvidence, cleanPastDay } from './support';

const signatureSelect = {
    id: true, setId: true, signerRole: true, setContentHash: true, signedOn: true, evidenceReference: true, evidenceSha256: true, recordedByUserId: true, createdAt: true,
} as const satisfies Prisma.ErpStatementSignatureSelect;
type SignatureRow = Prisma.ErpStatementSignatureGetPayload<{ select: typeof signatureSelect }>;

function signatureView(row: SignatureRow) {
    return { ...row, signedOn: dateAsDay(row.signedOn) };
}

export async function readSignaturesInTx(db: PrismaTx, ctx: RequestContext, setId: string) {
    const rows = await db.erpStatementSignature.findMany({ where: { tenantId: ctx.tenantId, setId }, select: signatureSelect, orderBy: { createdAt: 'asc' }, take: SIGNER_ROLES.length });
    return rows.map(signatureView);
}

/** Only approved final statements that need no correction are signed and published. */
export function assertSignable(row: StatementSetRow): void {
    if (row.setStatus !== 'APPROVED' || row.statementBasis !== 'FINAL') {
        throw new ConflictError('Only approved final statements are signed and published.', { reason: 'ERP_STATEMENTS_NOT_FINAL', setStatus: row.setStatus, statementBasis: row.statementBasis });
    }
    if (row.correctionRequiredAt !== null) {
        throw new ConflictError('A month of this year was opened again. Prepare corrected statements first.', { reason: 'ERP_STATEMENTS_TO_CORRECT' });
    }
}

export async function signersOfSetInTx(db: PrismaTx, ctx: RequestContext, row: StatementSetRow): Promise<readonly SignerRole[]> {
    const profile = await db.erpReportingProfile.findFirst({ where: { id: row.profileId, tenantId: ctx.tenantId }, select: { auditRequired: true } });
    // An unreadable profile asks for every signature rather than one fewer.
    return requiredSigners(profile?.auditRequired ?? true);
}

export interface RecordErpStatementSignatureInput {
    readonly signerRole: SignerRole;
    /** The fingerprint of the statements that were signed, as the person read it. */
    readonly contentHash: string;
    readonly signedOn: string;
    readonly evidenceReference: string;
    readonly evidenceSha256: string;
}

export async function recordErpStatementSignature(ctx: RequestContext, bookId: string, setId: string, input: RecordErpStatementSignatureInput, now = new Date()) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpStatementSet', setId);
    const signerRole = oneOf(input.signerRole, SIGNER_ROLES, 'signerRole');
    const evidence = cleanEvidence({ evidenceReference: input.evidenceReference, sha256: input.evidenceSha256 }, 'evidence');
    return runInTenantContext(ctx, async (db) => {
        await lockTaxBook(db, (await readStatementSetInTx(db, ctx, bookId, setId)).bookId);
        const row = await readStatementSetInTx(db, ctx, bookId, setId);
        const signedOn = cleanPastDay(input.signedOn, 'signedOn', now, sofiaDay(row.createdAt));
        const earlier = await db.erpStatementSignature.findFirst({ where: { tenantId: ctx.tenantId, setId, signerRole }, select: signatureSelect });
        if (earlier) {
            const same = earlier.setContentHash === input.contentHash && dateAsDay(earlier.signedOn) === signedOn
                && earlier.evidenceReference === evidence.evidenceReference && earlier.evidenceSha256 === evidence.sha256 && earlier.recordedByUserId === ctx.userId;
            if (!same) throw new ConflictError('This signature is already recorded.', { reason: 'ERP_STATEMENT_ALREADY_SIGNED', signerRole });
            return { ...signatureView(earlier), replayed: true };
        }
        assertSignable(row);
        if (row.contentHash !== input.contentHash) throw erpStaleVersion('set of statements', { id: row.id, contentHash: row.contentHash });
        if (!(await signersOfSetInTx(db, ctx, row)).includes(signerRole)) {
            throw new ConflictError('This year needs no signature of this kind.', { reason: 'ERP_STATEMENT_SIGNER_NOT_REQUIRED', signerRole });
        }
        const saved = await db.erpStatementSignature.create({
            data: {
                tenantId: ctx.tenantId, setId, signerRole, setContentHash: row.contentHash, signedOn: dayAsDate(signedOn), evidenceReference: evidence.evidenceReference,
                evidenceSha256: evidence.sha256, recordedByUserId: ctx.userId as string,
            },
            select: signatureSelect,
        });
        await logEvent(db, ctx, {
            action: 'ERP_STATEMENT_SIGNATURE_RECORDED', entityType: 'ErpStatementSet', entityId: setId,
            detailsJson: { category: 'custom', event: 'erp_statement_signature_recorded', bookId, fiscalYear: row.fiscalYear, signerRole, signedOn, contentHash: row.contentHash, evidenceSha256: evidence.sha256 },
        });
        return { ...signatureView(saved), replayed: false };
    });
}

/** Each signature the year needs, recorded or still missing. */
export async function getErpStatementSigners(ctx: RequestContext, bookId: string, setId: string) {
    await assertErp(ctx, 'view', 'ErpStatementSet', setId);
    return runInTenantContext(ctx, async (db) => {
        const row = await readStatementSetInTx(db, ctx, bookId, setId);
        const signed = await readSignaturesInTx(db, ctx, setId);
        const signers = (await signersOfSetInTx(db, ctx, row)).map((signerRole) => ({ signerRole, signature: signed.find((s) => s.signerRole === signerRole) ?? null }));
        return { setId, contentHash: row.contentHash, signers, complete: signers.every((s) => s.signature !== null) };
    });
}
