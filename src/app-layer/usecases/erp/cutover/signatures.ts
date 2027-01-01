/**
 * The signatures on a frozen cutover (Inflect Business P27.3). Each person signs
 * in their own session for their own part, over the hash of the figures and the
 * checklist they were shown. A cutover frozen again has another hash, so every
 * signature is given again.
 */
import type { Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { ConflictError, forbidden } from '@/lib/errors/types';
import { ERP_CUTOVER_CAPACITIES, capacitiesFor, type ErpCutoverCapacity } from '@/lib/erp/cutover/plan';
import { approvedAloneInTx } from '../close/approver';
import { assertErpPerson, holdsErpKey, mayReadPayrollPayments, recordErpDenial } from '../policy';
import { oneOf } from '../tax-support';
import { finishedRefusal } from './cutovers';
import { areasOf, isWorkspaceOwner, lockCutoverInTx, type CutoverRow } from './support';

const signatureSelect = { id: true, capacity: true, signedHash: true, signedByUserId: true, createdAt: true } satisfies Prisma.ErpCutoverSignatureSelect;
export type CutoverSignatureRow = Prisma.ErpCutoverSignatureGetPayload<{ select: typeof signatureSelect }>;

/** Whether the person holds what the part is about. */
export function mayActAs(ctx: RequestContext, capacity: ErpCutoverCapacity): boolean {
    switch (capacity) {
        case 'OWNER': return isWorkspaceOwner(ctx);
        case 'CONTROLLER': return holdsErpKey(ctx, 'accounting_approve');
        case 'ACCOUNTANT': return holdsErpKey(ctx, 'accounting_manage');
        case 'PAYROLL_REVIEWER': return mayReadPayrollPayments(ctx) && ctx.appPermissions?.erp_hr?.payroll_approve === true;
        case 'TREASURY_APPROVER': return ctx.appPermissions?.erp?.treasury_view === true && holdsErpKey(ctx, 'accounting_approve');
        default: return ctx.appPermissions?.admin?.manage === true;
    }
}

/** The signatures on the freeze as it stands. None while nothing is frozen. */
export async function readSignaturesInTx(db: PrismaTx, tenantId: string, cutover: Pick<CutoverRow, 'id' | 'freezeHash'>): Promise<CutoverSignatureRow[]> {
    if (cutover.freezeHash === null) return [];
    return db.erpCutoverSignature.findMany({
        where: { tenantId, cutoverId: cutover.id, signedHash: cutover.freezeHash }, select: signatureSelect, orderBy: { createdAt: 'asc' }, take: ERP_CUTOVER_CAPACITIES.length,
    });
}

export function missingCapacities(cutover: Pick<CutoverRow, 'domains' | 'setupKind'>, signatures: readonly Pick<CutoverSignatureRow, 'capacity'>[]): ErpCutoverCapacity[] {
    return capacitiesFor(areasOf(cutover), cutover.setupKind).filter((c) => !signatures.some((s) => s.capacity === c));
}

/**
 * Why the caller may not sign for the part now, or whether they sign it as the
 * same person who signed the other half of owner and controller.
 */
export async function signatureStandingInTx(db: PrismaTx, ctx: RequestContext, cutover: CutoverRow, signatures: readonly CutoverSignatureRow[], capacity: ErpCutoverCapacity): Promise<{ refused: ConflictError | null; alone: boolean }> {
    const no = (refused: ConflictError) => ({ refused, alone: false });
    if (['CLOSED', 'RETURNED', 'ABANDONED'].includes(cutover.cutoverStatus)) return no(finishedRefusal(cutover));
    if (cutover.cutoverStatus !== 'FROZEN' || cutover.freezeHash === null) {
        return no(new ConflictError('Signatures are given on frozen records, before the first area starts.', { reason: 'ERP_CUTOVER_NOT_FROZEN' }));
    }
    if (!capacitiesFor(areasOf(cutover), cutover.setupKind).includes(capacity)) {
        return no(new ConflictError('This cutover does not need that signature.', { reason: 'ERP_CUTOVER_CAPACITY_NOT_NEEDED', capacity }));
    }
    if (signatures.some((s) => s.capacity === capacity)) {
        return no(new ConflictError('Somebody already signed for this part.', { reason: 'ERP_CUTOVER_ALREADY_SIGNED', capacity }));
    }
    const other = capacity === 'OWNER' ? 'CONTROLLER' : capacity === 'CONTROLLER' ? 'OWNER' : null;
    const alone = await approvedAloneInTx(db, ctx, cutover.bookId, signatures.find((s) => s.capacity === other)?.signedByUserId ?? null);
    if (alone === null) return no(new ConflictError('The owner and the controller are two people.', { reason: 'ERP_CUTOVER_TWO_PEOPLE', capacity }));
    return { refused: null, alone };
}

export async function signErpCutover(ctx: RequestContext, cutoverId: string, input: { capacity: ErpCutoverCapacity; freezeHash: string }) {
    await assertErpPerson(ctx, 'view', 'ErpCutover', cutoverId);
    const capacity = oneOf(input.capacity, ERP_CUTOVER_CAPACITIES, 'capacity');
    if (!mayActAs(ctx, capacity)) {
        await recordErpDenial(ctx, 'ErpCutover', cutoverId, 'ERP_CUTOVER_CAPACITY_NOT_HELD');
        throw forbidden('You do not hold the part you want to sign for.', { reason: 'ERP_CUTOVER_CAPACITY_NOT_HELD', capacity });
    }
    return runInTenantContext(ctx, async (db) => {
        const { cutover, book } = await lockCutoverInTx(db, ctx, cutoverId);
        const signatures = await readSignaturesInTx(db, ctx.tenantId, cutover);
        const mine = signatures.find((s) => s.capacity === capacity && s.signedByUserId === ctx.userId && s.signedHash === input.freezeHash);
        if (mine) return { signature: mine, missing: missingCapacities(cutover, signatures), replayed: true };
        const { refused, alone } = await signatureStandingInTx(db, ctx, cutover, signatures, capacity);
        if (refused) throw refused;
        if (cutover.freezeHash !== input.freezeHash) {
            throw new ConflictError('These are not the frozen records you read. Read them again.', { reason: 'ERP_CUTOVER_FREEZE_CHANGED', freezeHash: cutover.freezeHash });
        }
        const signature = await db.erpCutoverSignature.create({
            data: { tenantId: ctx.tenantId, cutoverId: cutover.id, capacity, signedHash: input.freezeHash, signedByUserId: ctx.userId as string }, select: signatureSelect,
        });
        await logEvent(db, ctx, {
            action: 'ERP_CUTOVER_SIGNED', entityType: 'ErpCutover', entityId: cutover.id,
            detailsJson: { category: 'custom', event: 'erp_cutover_signed', bookId: book.id, cutoverNo: cutover.cutoverNo, capacity, freezeHash: input.freezeHash, signedAlone: alone },
        });
        return { signature, missing: missingCapacities(cutover, [...signatures, signature]), replayed: false };
    });
}
