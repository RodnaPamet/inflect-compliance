/**
 * What the payment and cash usecases share (Inflect Business P21): the
 * database's own refusals as typed errors, the audit shape and the refusal of
 * a person deciding what they prepared.
 *
 * @module app-layer/usecases/erp/payment-guards
 */
import type { RequestContext } from '@/app-layer/types';
import { ConflictError, badRequest, forbidden } from '@/lib/errors/types';
import { journalTriggerReason } from './journals';
import { recordErpDenial } from './policy';

const CONFLICTS: ReadonlySet<string> = new Set([
    'ERP_PAYEE_FIXED', 'ERP_PAYEE_NOT_VERIFIED', 'ERP_PAYMENT_LIMIT_FIXED', 'ERP_PAYMENT_OBLIGATION_FIXED', 'ERP_PAYMENT_OBLIGATION_IN_BATCH',
    'ERP_PAYMENT_BATCH_FIXED', 'ERP_PAYMENT_BATCH_TOTALS', 'ERP_PAYMENT_NOT_APPROVED', 'ERP_PAYMENT_LINE_FIXED', 'ERP_PAYMENT_EXCEEDS',
    'ERP_PAYMENT_RETRY_INVALID', 'ERP_PAYMENT_NOT_RELEASED', 'ERP_PAYMENT_SETTLEMENT_UNPROVEN', 'ERP_PAYMENT_APPROVAL_FIXED', 'ERP_PAYMENT_APPROVAL_STALE',
    'ERP_PAYMENT_DISPATCH_FIXED', 'ERP_PAYMENT_NOTICE_FIXED', 'ERP_CASH_BOX_FIXED', 'ERP_CASH_VOUCHER_FIXED', 'ERP_CASH_VOUCHER_JOURNAL',
    'ERP_CASH_COUNT_FIXED', 'ERP_CASH_COUNT_JOURNAL', 'ERP_PAYMENT_OBLIGATION_SOURCE', 'ERP_PAYMENT_FILE_TAX_UNCONFIRMED', 'ERP_DECLARATION_PAYMENT_EXCEEDS',
    'ERP_DECLARATION_DISPUTED', 'ERP_PAYROLL_INSTRUCTION_GONE', 'ERP_PAYROLL_INSTRUCTION_IN_PAYMENT',
]);
const DUTIES: ReadonlySet<string> = new Set(['ERP_PAYMENT_SELF_APPROVAL', 'ERP_CASH_COUNT_NOT_INDEPENDENT']);

/** A trigger's refusal, by its reason; anything else as it was thrown. */
export function rethrowPaymentGuard(err: unknown): never {
    const reason = journalTriggerReason(err);
    if (reason && DUTIES.has(reason)) throw forbidden('This is decided by somebody who did not prepare it.', { reason });
    if (reason === 'ERP_PAYMENT_ITEM_INVALID') throw badRequest('This cannot be paid by this batch.', { reason });
    if (reason && CONFLICTS.has(reason)) throw new ConflictError('The payment records refused this change. Read it again.', { reason });
    throw err;
}

/** An audit row's details: ids, codes and amounts, never a name or an account. */
export function paymentAudit(event: string, more: Record<string, unknown> = {}) {
    return { category: 'custom' as const, event, ...more };
}

/** Refuse a person deciding what they prepared, recorded. */
export async function refuseOwnPayment(ctx: RequestContext, entity: string, entityId: string, reason = 'ERP_PAYMENT_SELF_APPROVAL'): Promise<never> {
    await recordErpDenial(ctx, entity, entityId, reason);
    throw forbidden('This is decided by somebody who did not prepare it.', { reason });
}
