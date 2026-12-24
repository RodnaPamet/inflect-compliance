/**
 * Request schemas for ERP purchase orders (Inflect Business P25.1b). Strict:
 * a `status`, `contentHash`, `orderNumber`, `receivedQuantity` or `tenantId`
 * in a body is a 400, never ignored. Quantities and prices are decimal text,
 * never a JSON number.
 */
import { z } from 'zod';
import {
    ERP_PURCHASE_CANCEL_CODES,
    ERP_PURCHASE_CLOSE_CODES,
    ERP_PURCHASE_LINES_MAX,
    ERP_PURCHASE_ORDER_STATUSES,
    ERP_PURCHASE_RETURN_CODES,
} from '@/lib/erp/purchasing';

const id = z.string().min(1).max(64);
const decimal = z.string().min(1).max(30);
const version = z.number().int().min(1);

const content = {
    supplierId: id,
    warehouseId: id,
    /** The supplier's currency when absent. */
    currency: z.string().length(3).nullable().optional(),
    expectedDay: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    lines: z
        .array(
            z
                .object({
                    itemId: id,
                    quantity: decimal,
                    /** The supplier's purchase unit, else the item's own, when absent. */
                    unitId: id.nullable().optional(),
                    /** The supplier's own price when absent. */
                    unitPrice: decimal.nullable().optional(),
                    /** The item's rate when absent. */
                    vatRateBp: z.number().int().min(0).max(10_000).nullable().optional(),
                })
                .strict(),
        )
        .min(1)
        .max(ERP_PURCHASE_LINES_MAX),
};

export const ErpPurchaseOrderCreateBody = z.object({ commandId: z.string().min(8).max(200), ...content }).strict();
export const ErpPurchaseOrderUpdateBody = z.object({ expectedVersion: version, ...content }).strict();

export const ErpPurchaseOrderSubmitBody = z.object({ expectedVersion: version, approverUserId: id }).strict();

export const ErpPurchaseOrderApproveBody = z
    .object({ expectedVersion: version, expectedContentHash: z.string().regex(/^[0-9a-f]{64}$/) })
    .strict();

export const ErpPurchaseOrderReturnBody = z
    .object({ expectedVersion: version, decisionCode: z.enum(ERP_PURCHASE_RETURN_CODES) })
    .strict();

export const ErpPurchaseOrderCancelBody = z
    .object({ expectedVersion: version, cancelCode: z.enum(ERP_PURCHASE_CANCEL_CODES) })
    .strict();

export const ErpPurchaseOrderCloseBody = z
    .object({ expectedVersion: version, closeCode: z.enum(ERP_PURCHASE_CLOSE_CODES) })
    .strict();

// ─── Receiving and sending back (P25.2a2) ─────────────────────────────────

const code = z.string().min(1).max(64);
const LINES_MAX = 1000;
const delivery = {
    /** The waybill or the delivery note. */
    documentRef: z.string().max(100).optional(),
    occurredAt: z.string().datetime({ offset: true }).optional(),
    commandId: z.string().min(8).max(200),
};
const moved = {
    orderLineId: id,
    binId: id,
    /** In `unitId`, else in the item's own unit. Left out for serial numbers. */
    quantity: z.string().min(1).max(24).optional(),
    unitId: id.optional(),
    lotCode: code.optional(),
    serialCodes: z.array(code).min(1).max(LINES_MAX).optional(),
};

export const ErpPurchaseReceiptBody = z
    .object({
        lines: z.array(z.object({ ...moved, expiryDay: z.string().max(10).optional() }).strict()).min(1).max(LINES_MAX),
        ...delivery,
    })
    .strict();

export const ErpSupplierReturnBody = z
    .object({ lines: z.array(z.object(moved).strict()).min(1).max(LINES_MAX), ...delivery })
    .strict();

export const ErpPurchaseOrderListQuery = z
    .object({
        status: z.enum(ERP_PURCHASE_ORDER_STATUSES).optional(),
        supplierId: id.optional(),
        warehouseId: id.optional(),
        limit: z.coerce.number().int().min(1).max(100).optional(),
        cursor: z.string().max(64).optional(),
    })
    .strict();
