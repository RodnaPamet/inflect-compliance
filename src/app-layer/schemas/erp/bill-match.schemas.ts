/**
 * HTTP contracts of matching supplier bills to purchase orders (Inflect
 * Business P25.3b). Bodies are strict: a tolerance, a received quantity or a
 * state in a body is a 400, never ignored. Quantities and amounts are decimal
 * text, never a JSON number.
 */
import { z } from 'zod';
import { ERP_BILL_MATCH_ACCEPT_CODES, ERP_BILL_MATCH_DISPUTE_CODES, ERP_BILL_MATCH_STATES } from '@/lib/erp/bill-match';
import { ERP_PURCHASE_LINES_MAX } from '@/lib/erp/purchasing';

const id = z.string().min(1).max(64);

export const ErpBillMatchProposeBody = z
    .object({
        billId: id,
        purchaseOrderId: id,
        /** The bill's latest match that was read, 0 when it has none. */
        expectedRevision: z.number().int().min(0),
        lines: z
            .array(z.object({ purchaseOrderLineId: id, quantity: z.string().min(1).max(30), net: z.string().min(1).max(30) }).strict())
            .min(1)
            .max(ERP_PURCHASE_LINES_MAX),
        reviewerUserId: id.nullish(),
        commandId: z.string().min(8).max(200),
    })
    .strict();

const expectedVersion = z.number().int().min(1);

export const ErpBillMatchDecisionBody = z.discriminatedUnion('decision', [
    z.object({ decision: z.literal('ACCEPT'), expectedVersion, reviewCode: z.enum(ERP_BILL_MATCH_ACCEPT_CODES) }).strict(),
    z.object({ decision: z.literal('DISPUTE'), expectedVersion, reviewCode: z.enum(ERP_BILL_MATCH_DISPUTE_CODES) }).strict(),
]);

export const ErpBillMatchListQuery = z
    .object({
        billId: id.optional(),
        purchaseOrderId: id.optional(),
        state: z.enum(ERP_BILL_MATCH_STATES).optional(),
        includeReplaced: z.enum(['true', 'false']).transform((v) => v === 'true').optional(),
        limit: z.coerce.number().int().min(1).max(100).optional(),
        cursor: z.string().max(64).optional(),
    })
    .strict();
