/**
 * Request schemas for ERP outlets, sales orders and their stock (Inflect
 * Business P25.3a). Strict: a `status`, `orderNumber`, `dispatchedQuantity`
 * or `tenantId` in a body is a 400, never ignored. Quantities and prices are
 * decimal text, never a JSON number.
 */
import { z } from 'zod';
import { ERP_DELIVERY_OUTCOMES, ERP_SALES_CANCEL_CODES, ERP_SALES_CLOSE_CODES, ERP_SALES_CLOSING_NOTE_MAX, ERP_SALES_LINES_MAX, ERP_SALES_ORDER_STATUSES } from '@/lib/erp/sales-orders';

const STOCK_LINES_MAX = 1000;
const id = z.string().min(1).max(64);
const decimal = z.string().min(1).max(30);
const version = z.number().int().min(1);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const commandId = z.string().min(8).max(200);
const reference = z.string().max(200).nullable().optional();
const instant = z.string().datetime({ offset: true }).nullable().optional();
const code = z.string().min(1).max(64);
const page = { limit: z.coerce.number().int().min(1).max(100).optional(), cursor: z.string().max(64).optional() };

// ─── Outlets ──────────────────────────────────────────────────────────────

const outletFields = {
    shopId: z.string().min(1).max(60).nullable().optional(),
    alternativeRegimeFrom: day.nullable().optional(),
    alternativeRegimeTo: day.nullable().optional(),
};
const label = z.string().min(1).max(200);

export const ErpOutletCreateBody = z.object({ outletRef: z.string().min(1).max(100), outletLabel: label, ...outletFields }).strict();
export const ErpOutletUpdateBody = z
    .object({ expectedVersion: version, outletLabel: label.optional(), status: z.enum(['ACTIVE', 'ARCHIVED']).optional(), ...outletFields })
    .strict();
export const ErpOutletListQuery = z.object({ status: z.enum(['ACTIVE', 'ARCHIVED']).optional(), ...page }).strict();
export const ErpDeliveryAttributionQuery = z.object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/) }).strict();

// ─── Sales orders ─────────────────────────────────────────────────────────

/** What an order says, written whole: by a draft and by every edit of one. */
const orderContent = {
    customerId: id,
    warehouseId: id,
    /** The buyer's own order number, or a CRM order's. */
    customerOrderRef: reference,
    outletId: id.nullable().optional(),
    orderedDay: day,
    /** The customer's currency when absent. */
    currency: z.string().length(3).nullable().optional(),
    lines: z
        .array(
            z
                .object({
                    itemId: id,
                    quantity: decimal,
                    /** The item's own unit when absent. */
                    unitId: id.nullable().optional(),
                    /** The item's list price when absent. */
                    unitPrice: decimal.nullable().optional(),
                    /** The item's rate when absent. */
                    vatRateBp: z.number().int().min(0).max(10_000).nullable().optional(),
                })
                .strict(),
        )
        .min(1)
        .max(ERP_SALES_LINES_MAX),
};

export const ErpSalesOrderCreateBody = z.object({ commandId, ...orderContent }).strict();
export const ErpSalesOrderUpdateBody = z.object({ expectedVersion: version, ...orderContent }).strict();
export const ErpSalesOrderConfirmBody = z.object({ expectedVersion: version }).strict();
export const ErpSalesOrderCancelBody = z.object({ expectedVersion: version, cancelCode: z.enum(ERP_SALES_CANCEL_CODES) }).strict();
/** `note` is required for OTHER; the usecase says so. */
export const ErpSalesOrderCloseBody = z
    .object({ expectedVersion: version, closeCode: z.enum(ERP_SALES_CLOSE_CODES), note: z.string().max(ERP_SALES_CLOSING_NOTE_MAX).nullable().optional(), commandId })
    .strict();

export const ErpSalesOrderListQuery = z
    .object({
        status: z.enum(ERP_SALES_ORDER_STATUSES).optional(),
        customerId: id.optional(),
        warehouseId: id.optional(),
        outletId: id.optional(),
        customerOrderRef: z.string().min(1).max(100).optional(),
        ...page,
    })
    .strict();

// ─── The stock of an order ────────────────────────────────────────────────

const uses = z.array(z.object({ reservationId: id, quantity: decimal.nullable().optional() }).strict()).min(1).max(STOCK_LINES_MAX).optional();
const lineAsk = { lineId: id, quantity: decimal.nullable().optional(), unitId: id.nullable().optional() };
const which = { lotCode: code.nullable().optional(), serialCodes: z.array(code).min(1).max(STOCK_LINES_MAX).nullable().optional() };

/** The lines named, or everything the order still needs. */
export const ErpSalesOrderReserveBody = z
    .object({ commandId, lines: z.array(z.object({ ...lineAsk, ...which, binId: id.nullable().optional() }).strict()).min(1).max(STOCK_LINES_MAX).optional() })
    .strict();

/** The reservations named, or everything the order holds. */
export const ErpSalesOrderReleaseBody = z.object({ commandId, reservations: uses }).strict();

/** The reservations or the lines named, not both, or everything the order holds. */
export const ErpSalesOrderDispatchBody = z
    .object({
        commandId,
        reservations: uses,
        lines: z.array(z.object(lineAsk).strict()).min(1).max(ERP_SALES_LINES_MAX).optional(),
        documentRef: reference,
        occurredAt: instant,
    })
    .strict();

/** One body for both returns: what tells them apart is the route. */
export const ErpSalesOrderReturnBody = z
    .object({
        commandId,
        lines: z.array(z.object({ ...lineAsk, ...which, binId: id }).strict()).min(1).max(STOCK_LINES_MAX),
        documentRef: reference,
        occurredAt: instant,
    })
    .strict();

export const ErpDeliveryOutcomeBody = z
    .object({ commandId, movementId: id, outcome: z.enum(ERP_DELIVERY_OUTCOMES), outcomeDay: day.nullable().optional() })
    .strict();
