/**
 * What turning payroll's figures into amounts to pay asks, whichever of them
 * it is (Inflect Business P24): who may, the brake, and whether somebody typed
 * the same amount by hand already.
 */
import type { PrismaTx } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import { ConflictError } from '@/lib/errors/types';
import { ERP_DECLARATION_PAYMENTS_ACTIVE } from '@/lib/erp/declarations/brakes';
import { MANUAL_PAYMENT_SOURCE } from '../payment-obligations';
import { assertErpTreasury, assertErpTreasuryPerson, erpFingerprint, holdsErpKey } from '../policy';
import { assertPayrollRead } from './payroll/gate';
import { holdsBankView, refuseHr } from './policy';

/** A person holding all three keys held by name, who may also prepare payments. */
export async function assertPaymentRegistrar(ctx: RequestContext, entity: string, entityId: string): Promise<void> {
    await assertPayrollRead(ctx, entity, entityId);
    if (!holdsBankView(ctx)) await refuseHr(ctx, entity, entityId, 'ERP_BANK_VIEW_REQUIRED');
    await assertErpTreasuryPerson(ctx, 'accounting_manage', entity, entityId);
}

export async function assertPayrollPaymentsRead(ctx: RequestContext, entity: string, entityId?: string): Promise<void> {
    await assertPayrollRead(ctx, entity, entityId);
    await assertErpTreasury(ctx, 'view', entity, entityId);
}

/** Whether to offer registering, to somebody already reading these payments. */
export const mayRegisterPayments = (ctx: RequestContext): boolean => ERP_DECLARATION_PAYMENTS_ACTIVE && holdsBankView(ctx) && holdsErpKey(ctx, 'accounting_manage');

export function assertRegistrationActive(): void {
    if (!ERP_DECLARATION_PAYMENTS_ACTIVE) {
        throw new ConflictError('Turning payroll into amounts to pay is paused. What was proposed stays.', { reason: 'ERP_DECLARATION_PAYMENTS_PAUSED' });
    }
}

/** One command makes at most one amount under each key, so a replay finds its own. */
export const rowCommandId = (commandId: string, sourceKey: string): string => `payroll-pay:${erpFingerprint({ commandId, sourceKey })}`;

export function assertSameCommand(before: { readonly commandHash: string }, commandHash: string): void {
    if (before.commandHash !== commandHash) throw new ConflictError('That command id was used for another amount to pay.', { reason: 'ERP_PAYMENT_OBLIGATION_COMMAND_REUSED' });
}

/** The most typed amounts one registration is compared with. */
const TYPED_MAX = 1000;

/** Live amounts somebody typed in, of these figures and payees, due between two days. */
export async function typedAmountsInTx(
    db: PrismaTx, ctx: RequestContext,
    q: { readonly bookId: string; readonly obligationKinds: readonly string[]; readonly payeeIds: readonly string[]; readonly amountsMinor: readonly number[]; readonly from: Date; readonly to: Date },
) {
    if (q.payeeIds.length === 0 || q.amountsMinor.length === 0) return [];
    const rows = await db.erpPaymentObligation.findMany({
        where: {
            tenantId: ctx.tenantId, bookId: q.bookId, obligationSource: MANUAL_PAYMENT_SOURCE, obligationKind: { in: [...q.obligationKinds] }, currency: 'EUR',
            obligationStatus: { in: ['PROPOSED', 'APPROVED'] }, payeeId: { in: [...new Set(q.payeeIds)] }, amountMinor: { in: [...new Set(q.amountsMinor)] }, dueDay: { gte: q.from, lte: q.to },
        },
        select: { id: true, payeeId: true, amountMinor: true, dueDay: true }, orderBy: { id: 'asc' }, take: TYPED_MAX + 1,
    });
    if (rows.length > TYPED_MAX) throw new ConflictError('Too many typed amounts could be the same. Withdraw the ones not needed first.', { reason: 'ERP_PAYMENT_OBLIGATION_DUPLICATES_UNREAD' });
    return rows;
}
