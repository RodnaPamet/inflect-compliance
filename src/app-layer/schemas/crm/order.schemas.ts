/**
 * Request shapes of CRM's sales orders and order policy (Inflect Business
 * P10.1). Every body is strict: a member the route does not take is a 400,
 * never ignored, so a body cannot name an amount, a line, a status or a
 * workspace. An order names its revision only; the server copies its terms.
 */
import { z } from 'zod';
import type { CrmOrderPolicy, CrmSalesOrderStatus } from '@prisma/client';

const id = z.string().min(1).max(64);
const commandKey = z.string().max(200);

/** Spelled out so a request never depends on which build of the client runs; a unit test holds them to the enum and the CHECK. */
export const CRM_SALES_ORDER_STATUS_VALUES = ['DRAFT', 'CONFIRMED', 'PARTIALLY_FULFILLED', 'FULFILLED', 'CANCELLED'] as const satisfies readonly CrmSalesOrderStatus[];
export const CRM_ORDER_POLICY_VALUES = ['DIRECT', 'ORDER_REQUIRED'] as const satisfies readonly CrmOrderPolicy[];
export const CRM_ORDER_CONFIRMATION_CHANNEL_VALUES = ['EMAIL', 'PHONE', 'IN_PERSON', 'SIGNED_DOCUMENT', 'PURCHASE_ORDER'] as const;
export const CRM_ORDER_CANCEL_REASON_VALUES = ['CUSTOMER_REQUEST', 'NOT_CONFIRMED', 'PRICE_ERROR', 'DUPLICATE', 'OTHER'] as const;

/** Open a sales order for an accepted revision. */
export const CrmSalesOrderCreateBody = z
    .object({
        revisionId: id,
        /** The customer's own order reference (a purchase order number), one line. */
        customerReference: z.string().max(400).optional(),
        /** The shop or sales point it was taken at, one line. */
        shopReference: z.string().max(400).optional(),
        note: z.string().max(4000).optional(),
        /** Or the `Idempotency-Key` header. */
        createKey: commandKey.optional(),
    })
    .strict();

/** The orders' filters and page. */
export const CrmSalesOrderListQuery = z
    .object({
        status: z.enum(CRM_SALES_ORDER_STATUS_VALUES).optional(),
        dealId: id.optional(),
        revisionId: id.optional(),
        limit: z.coerce.number().int().min(1).max(100).optional(),
        cursor: z.string().max(100).optional(),
    })
    .strip();

/** Record the customer's confirmation of a draft order. */
export const CrmSalesOrderConfirmBody = z
    .object({
        channel: z.enum(CRM_ORDER_CONFIRMATION_CHANNEL_VALUES),
        /** When the customer confirmed (ISO time), not in the future. */
        confirmedAt: z.string().max(40),
        note: z.string().max(4000).optional(),
        expectedVersion: z.number().int().min(1),
        /** Or the `Idempotency-Key` header. */
        commandId: commandKey.optional(),
    })
    .strict();

/** Cancel a draft or confirmed order with a closed reason (`OTHER` needs a note). */
export const CrmSalesOrderCancelBody = z
    .object({
        reasonCode: z.enum(CRM_ORDER_CANCEL_REASON_VALUES),
        note: z.string().max(4000).optional(),
        expectedVersion: z.number().int().min(1),
        /** Or the `Idempotency-Key` header. */
        commandId: commandKey.optional(),
    })
    .strict();

/** Change the workspace's order policy, naming the version read and the open orders reviewed. */
export const CrmOrderSettingsBody = z
    .object({
        orderPolicy: z.enum(CRM_ORDER_POLICY_VALUES),
        expectedVersion: z.number().int().min(1),
        reviewedOpenOrders: z.number().int().min(0),
    })
    .strict();
