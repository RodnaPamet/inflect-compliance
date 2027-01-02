/**
 * Request schemas for posting ERP documents to the ledger (Inflect Business
 * P16.3a). Strict: a `journalId`, `lines`, `status` or `tenantId` in a body is
 * a 400, never ignored. The accounts are named; the amounts are the
 * document's own.
 */
import { z } from 'zod';

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const version = z.number().int().min(1);
const account = z.string().min(2).max(30);
const rate = z.string().max(24);

export const ErpSalesPostingBody = z
    .object({
        expectedVersion: version,
        receivableAccount: account,
        revenueAccount: account,
        vatAccount: account.nullable().optional(),
        accrualAccount: account.nullable().optional(),
        recognitionDay: day.optional(),
        rate: rate.optional(),
    })
    .strict();

export const ErpBillPostingBody = z
    .object({
        expectedVersion: version,
        payableAccount: account,
        vatAccount: account.nullable().optional(),
        vatRecoverable: z.boolean().optional(),
        rate: rate.optional(),
    })
    .strict();

/** The amount on the person's screen, in cents; the server works out its own and refuses another one. */
export const ErpBillTaxToCostBody = z
    .object({
        expectedAmountMinor: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
        costAccount: account.nullable().optional(),
    })
    .strict();
