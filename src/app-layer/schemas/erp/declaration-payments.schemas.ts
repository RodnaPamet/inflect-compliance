/** What a declared month's payments, a run's salary payments and a dispute take (Inflect Business P24). */
import { z } from 'zod';
import { DECLARATION_KINDS, DISPUTE_CLOSE_CODES, DISPUTE_OPEN_CODES } from '@/lib/erp/declarations/contract';

const id = z.string().min(1).max(40);
const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
/** Left out, the `Idempotency-Key` header is it. */
const commandId = z.string().min(1).max(200).optional();
const acknowledgedDuplicates = z.array(id).max(200).optional();

export const DeclarationPaymentsBody = z
    .object({
        payeeId: id.optional(),
        payees: z.object({ STATE_INSURANCE: id, SUPPLEMENTARY_PENSION: id, PROFESSIONAL_PENSION: id, HEALTH_INSURANCE: id, INCOME_TAX: id }).partial().strict().optional(),
        acknowledgedDuplicates, commandId,
    })
    .strict();

export const SalaryPaymentsBody = z
    .object({ instructionKeys: z.array(z.string().min(1).max(200)).min(1).max(1000).optional(), acknowledgedDuplicates, commandId })
    .strict();

export const DisputesQuery = z
    .object({ bookId: id, declarationKind: z.enum(DECLARATION_KINDS).optional(), periodLabel: month.optional(), state: z.enum(['OPEN', 'CLOSED']).optional() })
    .strict();

export const DisputeOpenBody = z.object({ bookId: id, declarationKind: z.enum(DECLARATION_KINDS), periodLabel: month, openCode: z.enum(DISPUTE_OPEN_CODES) }).strict();

export const DisputeCloseBody = z.object({ expectedVersion: z.number().int().min(1), closeCode: z.enum(DISPUTE_CLOSE_CODES), note: z.string().min(1).max(2000) }).strict();
