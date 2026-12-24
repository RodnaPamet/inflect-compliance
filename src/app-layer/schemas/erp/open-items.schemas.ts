/**
 * Request schemas for keeping open items: allocations, aging, statements,
 * due reminders and disputes (Inflect Business P16.3b). Strict: anything
 * not named here is a 400, never ignored. Amounts are decimal text.
 */
import { z } from 'zod';

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const id = z.string().min(1).max(64);
const amount = z.string().min(1).max(24);
const commandId = z.string().min(8).max(200);
const version = z.number().int().min(1);
const counterparty = z.enum(['CUSTOMER', 'SUPPLIER']);

export const ErpOpenItemsQuery = z
    .object({
        counterparty,
        counterpartyId: id.optional(),
        asOfDay: day.optional(),
        includeSettled: z.enum(['true', 'false']).transform((v) => v === 'true').optional(),
    })
    .strict();

export const ErpAgingQuery = z.object({ counterparty, asOfDay: day.optional() }).strict();

export const ErpStatementQuery = z
    .object({ counterparty, counterpartyId: id, fromDay: day, toDay: day })
    .strict();

export const ErpAllocationBody = z
    .object({ debitItemId: id, creditItemId: id, amount, allocationDay: day, commandId })
    .strict();

export const ErpAllocationReversalBody = z
    .object({ expectedVersion: version, reversalCode: z.enum(['ENTERED_IN_ERROR', 'WRONG_ITEM', 'WRONG_AMOUNT', 'SOURCE_REVERSED']) })
    .strict();

export const ErpDisputeBody = z
    .object({
        amount,
        disputeCode: z.enum(['PRICE', 'QUANTITY', 'NOT_DELIVERED', 'QUALITY', 'DUPLICATE', 'OTHER']),
        commandId,
    })
    .strict();

export const ErpDisputeResolutionBody = z
    .object({ expectedVersion: version, resolutionCode: z.enum(['UPHELD', 'WITHDRAWN', 'CREDITED']) })
    .strict();

export const ErpDueRemindersBody = z.object({ asOfDay: day }).strict();
