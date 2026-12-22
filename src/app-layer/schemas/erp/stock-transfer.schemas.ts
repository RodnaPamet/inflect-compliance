/**
 * Request schemas for ERP's transfers between warehouses, missing units and a
 * warehouse's freeze (Inflect Business P25.2b). Strict: a `tenantId`, a
 * transfer number or a status in a body is a 400. Quantities are decimal
 * TEXT, never a JSON number, and every value is checked again in the usecases.
 */
import { z } from 'zod';
import {
    ERP_STOCK_EXCEPTION_RESOLUTIONS,
    ERP_STOCK_EXCEPTION_STATES,
    ERP_STOCK_TRANSFER_STATUSES,
    ERP_WAREHOUSE_FREEZE_CODES,
} from '@/lib/erp/stock-transfers';

const LINES_MAX = 1000;
const id = z.string().min(1).max(64);
const code = z.string().min(1).max(64);
const quantity = z.string().min(1).max(24);
const reference = z.string().max(100);
const instant = z.string().datetime({ offset: true });
const commandId = z.string().min(8).max(200);
const expectedVersion = z.number().int().min(1);
const page = { cursor: id.optional(), limit: z.coerce.number().int().min(1).max(100).optional() };

export const ErpStockTransferBody = z
    .object({
        fromWarehouseId: id,
        toWarehouseId: id,
        lines: z
            .array(
                z
                    .object({
                        itemId: id,
                        quantity: quantity.optional(),
                        unitId: id.optional(),
                        binId: id.optional(),
                        lotCode: code.optional(),
                        serialCodes: z.array(code).min(1).max(LINES_MAX).optional(),
                    })
                    .strict(),
            )
            .min(1)
            .max(LINES_MAX),
        documentRef: reference.optional(),
        occurredAt: instant.optional(),
        commandId,
    })
    .strict();

export const ErpStockTransferReceiptBody = z
    .object({
        lines: z
            .array(z.object({ transferLineId: id, binId: id, quantity: quantity.optional(), unitId: id.optional() }).strict())
            .min(1)
            .max(LINES_MAX),
        documentRef: reference.optional(),
        occurredAt: instant.optional(),
        commandId,
    })
    .strict();

export const ErpStockExceptionBody = z
    .object({ transferId: id, transferLineId: id, quantity: quantity.optional(), unitId: id.optional(), assigneeUserId: id.optional(), commandId })
    .strict();
export const ErpStockExceptionResolutionBody = z.object({ outcome: z.enum(ERP_STOCK_EXCEPTION_RESOLUTIONS), binId: id, commandId }).strict();

export const ErpWarehouseFreezeBody = z.object({ expectedVersion, freezeCode: z.enum(ERP_WAREHOUSE_FREEZE_CODES) }).strict();
export const ErpWarehouseUnfreezeBody = z.object({ expectedVersion }).strict();

export const ErpStockTransferListQuery = z
    .object({
        warehouseId: id.optional(), itemId: id.optional(), status: z.enum(ERP_STOCK_TRANSFER_STATUSES).optional(),
        open: z.enum(['true', 'false']).transform((v) => v === 'true').optional(), ...page,
    })
    .strip();
export const ErpStockExceptionListQuery = z
    .object({ warehouseId: id.optional(), transferId: id.optional(), itemId: id.optional(), state: z.enum(ERP_STOCK_EXCEPTION_STATES).optional(), ...page })
    .strip();
export const ErpStockConservationQuery = z.object({ itemId: id.optional(), ...page }).strip();
