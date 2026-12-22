/**
 * Request schemas for the ERP stock journal (Inflect Business P25.2a).
 * Strict: a `tenantId`, a movement number or a balance in a body is a 400.
 * Quantities are decimal TEXT, never a JSON number, and every value is
 * checked again in the usecases.
 */
import { z } from 'zod';
import { ERP_STOCK_CORRECTION_REASONS, ERP_STOCK_MOVEMENT_KINDS } from '@/lib/erp/stock';

const LINES_MAX = 1000;
const id = z.string().min(1).max(64);
const code = z.string().min(1).max(64);
const quantity = z.string().min(1).max(24);
const day = z.string().max(10);
const reference = z.string().max(100);
const instant = z.string().datetime({ offset: true });
const commandId = z.string().min(8).max(200);
const page = { cursor: id.optional(), limit: z.coerce.number().int().min(1).max(100).optional() };

const allocation = z
    .object({
        itemId: id,
        quantity: quantity.optional(),
        unitId: id.optional(),
        binId: id.optional(),
        lotCode: code.optional(),
        serialCodes: z.array(code).min(1).max(LINES_MAX).optional(),
    })
    .strict();

const reservationUse = z.object({ reservationId: id, quantity: quantity.optional() }).strict();
const uses = z.array(reservationUse).min(1).max(LINES_MAX);

export const ErpStockReceiveBody = z
    .object({
        warehouseId: id,
        lines: z
            .array(
                z
                    .object({
                        itemId: id,
                        binId: id,
                        quantity: quantity.optional(),
                        unitId: id.optional(),
                        lotCode: code.optional(),
                        expiryDay: day.optional(),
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

export const ErpStockReserveBody = z
    .object({ warehouseId: id, lines: z.array(allocation).min(1).max(LINES_MAX), orderReference: reference.optional(), commandId })
    .strict();

export const ErpStockReleaseBody = z.object({ warehouseId: id, reservations: uses, commandId }).strict();

export const ErpStockDispatchBody = z
    .object({
        warehouseId: id,
        reservations: uses.optional(),
        lines: z.array(allocation).min(1).max(LINES_MAX).optional(),
        orderReference: reference.optional(),
        documentRef: reference.optional(),
        occurredAt: instant.optional(),
        commandId,
    })
    .strict();

export const ErpStockRelocateBody = z
    .object({
        warehouseId: id,
        lines: z
            .array(
                z
                    .object({
                        itemId: id,
                        fromBinId: id,
                        toBinId: id,
                        quantity: quantity.optional(),
                        unitId: id.optional(),
                        lotCode: code.optional(),
                        serialCodes: z.array(code).min(1).max(LINES_MAX).optional(),
                    })
                    .strict(),
            )
            .min(1)
            .max(LINES_MAX / 2),
        commandId,
    })
    .strict();

export const ErpStockActivationBody = z
    .object({
        warehouseId: id,
        cutoverAt: instant,
        lines: z
            .array(
                z
                    .object({
                        itemId: id,
                        binId: id,
                        quantity: quantity.optional(),
                        unitId: id.optional(),
                        lotCode: code.optional(),
                        expiryDay: day.optional(),
                        serialCode: code.optional(),
                        externalReserved: quantity.optional(),
                    })
                    .strict(),
            )
            .max(LINES_MAX),
        emptyOpening: z.boolean().optional(),
        externalOutstandingRef: reference.optional(),
        commandId,
    })
    .strict();

const decision = { decision: z.enum(['APPROVE', 'REJECT']), contentHash: z.string().regex(/^[0-9a-f]{64}$/) };

export const ErpStockActivationDecisionBody = z
    .object({ ...decision, acknowledgedLines: z.array(z.number().int().min(1).max(LINES_MAX)).max(LINES_MAX).optional() })
    .strict();

export const ErpStockHandBackBody = z.object({ authorityId: id, externalSystem: z.string().max(80).optional() }).strict();

const prepared = { supportRef: reference.optional(), occurredAt: instant.optional(), commandId };

export const ErpStockCorrectionBody = z
    .object({
        warehouseId: id,
        reasonCode: z.enum(ERP_STOCK_CORRECTION_REASONS),
        lines: z
            .array(
                z
                    .object({
                        itemId: id,
                        binId: id,
                        direction: z.enum(['IN', 'OUT']),
                        quantity: quantity.optional(),
                        unitId: id.optional(),
                        lotCode: code.optional(),
                        expiryDay: day.optional(),
                        serialCode: code.optional(),
                    })
                    .strict(),
            )
            .min(1)
            .max(LINES_MAX),
        ...prepared,
    })
    .strict();

export const ErpStockReversalBody = z.object(prepared).strict();
export const ErpStockCorrectionDecisionBody = z.object(decision).strict();

export const ErpStockDecisionListQuery = z
    .object({ warehouseId: id.optional(), status: z.enum(['PREPARED', 'APPROVED', 'REJECTED']).optional(), ...page })
    .strip();
export const ErpStockBalanceListQuery = z.object({ warehouseId: id.optional(), binId: id.optional(), itemId: id.optional(), ...page }).strip();
export const ErpStockReservationListQuery = z.object({ warehouseId: id.optional(), itemId: id.optional(), sourceId: id.optional(), ...page }).strip();
export const ErpStockOverviewQuery = z.object({ warehouseId: id.optional(), q: z.string().max(200).optional(), ...page }).strip();
export const ErpStockAvailabilityQuery = z.object({ itemId: id, warehouseId: id.optional() }).strip();
export const ErpStockMovementListQuery = z
    .object({ warehouseId: id.optional(), itemId: id.optional(), kind: z.enum(ERP_STOCK_MOVEMENT_KINDS).optional(), sourceId: id.optional(), ...page })
    .strip();
export const ErpWarehouseJournalQuery = z.object({ itemId: id.optional(), ...page }).strip();
