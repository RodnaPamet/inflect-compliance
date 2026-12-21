/**
 * Request schemas for ERP books, fiscal periods and accounting policies
 * (Inflect Business P14.2). Strict: a `tenantId`, `contentHash` on a draft,
 * `revision` or `status` in a body is a 400, never ignored.
 */
import { z } from 'zod';

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const periodCode = z.string().regex(/^\d{4}-\d{2}$/);

export const ErpBookCreateBody = z
    .object({
        code: z.string().max(20),
        entityLabel: z.string().max(300),
        taxpayerId: z.string().max(20),
        vatNumber: z.string().max(20).nullable().optional(),
        timeZone: z.string().max(64).optional(),
        openingPeriod: periodCode,
    })
    .strict();

export const ErpPeriodOpenBody = z.object({ periodCode }).strict();

export const ErpPeriodCloseBody = z.object({ expectedVersion: z.number().int().min(1) }).strict();

export const ErpPolicyDraftBody = z
    .object({
        effectiveFrom: day,
        vatStatus: z.enum(['REGISTERED', 'NOT_REGISTERED']),
        documentSeries: z
            .array(z.object({ documentKind: z.string().max(32), prefix: z.string().max(10), nextNumber: z.number().int() }).strict())
            .min(1)
            .max(20),
        timeZone: z.string().max(64).optional(),
    })
    .strict();

export const ErpPolicyDecisionBody = z
    .object({
        decision: z.enum(['APPROVE', 'REJECT']),
        contentHash: z.string().regex(/^[0-9a-f]{64}$/),
        rejectionCode: z.enum(['WRONG_VAT_STATUS', 'WRONG_SERIES', 'WRONG_DATE', 'OTHER']).optional(),
    })
    .strict();
