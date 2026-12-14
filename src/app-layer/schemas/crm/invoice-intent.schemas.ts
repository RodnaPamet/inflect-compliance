/**
 * Request shapes of CRM's finance queue (Inflect Business P06.3b). Every body
 * is strict: a member the route does not take is a 400, never ignored, so a
 * body cannot name an amount, a digest, a status or a workspace. An offer
 * names revisions only; the server copies their figures.
 */
import { z } from 'zod';
import type { CrmInvoiceIntentStatus } from '@prisma/client';

const id = z.string().min(1).max(64);
const commandKey = z.string().max(200);

/** Spelled out so a request never depends on which build of the client runs; a unit test holds them to the enum and the CHECK. */
export const CRM_INVOICE_INTENT_STATUS_VALUES = ['QUEUED', 'HELD'] as const satisfies readonly CrmInvoiceIntentStatus[];
export const CRM_INVOICE_INTENT_HOLD_REASON_VALUES = ['PRICE_ERROR', 'TAX_ERROR', 'BUYER_DETAILS', 'DUPLICATE', 'CUSTOMER_CHANGE', 'OTHER'] as const;

/** Offer 1 to 20 accepted revisions to finance; the PDF language stored with them if none is yet. */
export const CrmInvoiceIntentOfferBody = z
    .object({
        revisionIds: z.array(id).min(1).max(20),
        documentLocale: z.enum(['bg', 'en']).optional(),
    })
    .strict();

/** The finance queue's filters and page. */
export const CrmInvoiceIntentListQuery = z
    .object({
        status: z.enum(CRM_INVOICE_INTENT_STATUS_VALUES).optional(),
        currency: z.string().max(3).optional(),
        limit: z.coerce.number().int().min(1).max(100).optional(),
        cursor: z.string().max(100).optional(),
    })
    .strip();

/** Hold a queued entry for review, with a closed reason (`OTHER` needs a note). */
export const CrmInvoiceIntentHoldBody = z
    .object({
        reasonCode: z.enum(CRM_INVOICE_INTENT_HOLD_REASON_VALUES),
        note: z.string().max(4000).optional(),
        expectedVersion: z.number().int().min(1),
        /** Or the `Idempotency-Key` header. */
        commandId: commandKey.optional(),
    })
    .strict();

/** Release a held entry back to the queue (finance only). */
export const CrmInvoiceIntentReleaseBody = z
    .object({
        note: z.string().max(4000).optional(),
        expectedVersion: z.number().int().min(1),
        /** Or the `Idempotency-Key` header. */
        commandId: commandKey.optional(),
    })
    .strict();
