/**
 * Request schemas for payees, payment limits and amounts to pay (Inflect
 * Business P21). Strict: anything not named here is a 400, never ignored.
 * Amounts are decimal text.
 */
import { z } from 'zod';
import { NAP_PAYMENT_CODES } from '@/lib/erp/nap-payments';
import {
    ERP_OBLIGATION_KINDS, ERP_OBLIGATION_STATUSES, ERP_PAYEE_KINDS, ERP_PAYEE_REJECT_CODES, ERP_PAYEE_RETIRE_CODES, ERP_PAYEE_STATUSES, ERP_PAYEE_VERIFY_METHODS,
} from '@/lib/erp/payments';

const id = z.string().min(1).max(64);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const commandId = z.string().min(8).max(200);
const version = z.number().int().min(1);
const amount = z.string().min(1).max(24);
const paging = { limit: z.coerce.number().int().min(1).max(100).optional(), cursor: id.optional() };

export const ErpPayeeBody = z
    .object({
        payeeKind: z.enum(ERP_PAYEE_KINDS), supplierId: id.optional(), legalName: z.string().min(1).max(200), iban: z.string().min(15).max(64), bic: z.string().min(8).max(20),
        commandId,
    })
    .strict();
export const ErpPayeesQuery = z
    .object({ status: z.enum(ERP_PAYEE_STATUSES).optional(), payeeKind: z.enum(ERP_PAYEE_KINDS).optional(), supplierId: id.optional(), ...paging })
    .strict();
export const ErpPayeeDecisionBody = z
    .object({
        expectedVersion: version, decision: z.enum(['VERIFY', 'REJECT']), verifyMethod: z.enum(ERP_PAYEE_VERIFY_METHODS).optional(),
        verifyEvidenceRef: z.string().min(1).max(200).optional(), rejectCode: z.enum(ERP_PAYEE_REJECT_CODES).optional(),
    })
    .strict();
export const ErpPayeeRetireBody = z.object({ expectedVersion: version, retireCode: z.enum(ERP_PAYEE_RETIRE_CODES) }).strict();

export const ErpPaymentLimitBody = z
    .object({
        bankAccountId: id, debtorBic: z.string().min(8).max(20), instructionMax: amount, batchMax: amount, dayMax: amount, secondApproverFrom: amount.nullable().optional(),
        approvalDays: z.number().int().min(1).max(30), commandId,
    })
    .strict();
export const ErpPaymentLimitsQuery = z
    .object({ bankAccountId: id.optional(), status: z.enum(['PROPOSED', 'IN_FORCE', 'SUPERSEDED', 'REJECTED', 'WITHDRAWN']).optional(), ...paging })
    .strict();
export const ErpPaymentLimitDecisionBody = z.object({ expectedVersion: version, decision: z.enum(['IN_FORCE', 'REJECTED']) }).strict();
export const ErpPaymentLimitWithdrawBody = z.object({ expectedVersion: version }).strict();

export const ErpPaymentObligationBody = z
    .object({
        obligationKind: z.enum(ERP_OBLIGATION_KINDS), sourceKey: z.string().min(1).max(80), sourceRevision: z.number().int().min(1).max(100_000), label: z.string().min(1).max(140),
        payeeId: id, ledgerAccountId: id, amount, currency: z.string().length(3), dueDay: day, filingId: id.optional(), napPaymentCode: z.enum(NAP_PAYMENT_CODES).optional(), commandId,
    })
    .strict();
export const ErpPaymentObligationsQuery = z
    .object({ obligationKind: z.enum(ERP_OBLIGATION_KINDS).optional(), status: z.enum(ERP_OBLIGATION_STATUSES).optional(), ...paging })
    .strict();
export const ErpPaymentObligationDecisionBody = z.object({ expectedVersion: version, decision: z.enum(['APPROVE', 'REJECT']) }).strict();
export const ErpPaymentObligationWithdrawBody = z.object({ expectedVersion: version }).strict();
