/**
 * Request schemas for ERP's stock master data and purchasing set-up (Inflect
 * Business P25.1a). Strict: a `tenantId`, a writer window or a freeze in a
 * body is a 400, never ignored. Quantities and prices are decimal TEXT, never
 * a JSON number. Values are normalised and checked again in the usecases.
 */
import { z } from 'zod';

const id = z.string().min(1).max(64);
const decimal = z.string().max(24);
const version = z.number().int().min(1);
/** 0 names "none written yet" for a record that is set rather than created. */
const versionOrNone = z.number().int().min(0);
const page = { cursor: id.optional(), limit: z.coerce.number().int().min(1).max(100).optional() };
const boundedInt = (max: number) => z.number().int().min(0).max(max);

export const ErpWarehouseListQuery = z.object({ status: z.enum(['ACTIVE', 'FROZEN', 'ARCHIVED']).optional(), ...page }).strip();

export const ErpWarehouseCreateBody = z
    .object({ warehouseCode: z.string().max(20), warehouseLabel: z.string().max(120), externalSystem: z.string().max(80).nullable().optional() })
    .strict();

export const ErpWarehouseUpdateBody = z
    .object({ expectedVersion: version, warehouseLabel: z.string().max(120).optional(), status: z.enum(['ACTIVE', 'ARCHIVED']).optional() })
    .strict();

export const ErpBinCreateBody = z.object({ binCode: z.string().max(30), binUse: z.enum(['STORAGE', 'QUARANTINE']).optional() }).strict();

export const ErpBinUpdateBody = z.object({ expectedVersion: version, active: z.boolean() }).strict();

export const ErpStockItemListQuery = z
    .object({
        q: z.string().max(200).optional(),
        status: z.enum(['ACTIVE', 'ARCHIVED']).optional(),
        /** Named items, separated by commas: a page's worth, for a screen that holds ids and needs names. */
        ids: z.string().max(6500).transform((v) => v.split(',')).pipe(z.array(id).min(1).max(100)).optional(),
        ...page,
    })
    .strip();

export const ErpItemStockRuleBody = z
    .object({ expectedVersion: versionOrNone, tracking: z.enum(['NONE', 'LOT', 'SERIAL']), expiryTracked: z.boolean().optional() })
    .strict();

export const ErpItemConversionBody = z
    .object({ unitId: id, numerator: z.number().int().min(1).max(1_000_000), denominator: z.number().int().min(1).max(1_000_000).optional() })
    .strict();

export const ErpItemBarcodeBody = z.object({ barcode: z.string().min(1).max(80), unitId: id.optional() }).strict();

export const ErpSupplierTermListQuery = z
    .object({ supplierId: id.optional(), itemId: id.optional(), active: z.enum(['true', 'false']).optional(), ...page })
    .strip();

const termValues = {
    supplierSku: z.string().max(60).nullable().optional(),
    purchaseUnitId: id.optional(),
    minQuantity: decimal.optional(),
    leadTimeDays: boundedInt(730).optional(),
    currency: z.string().max(8).optional(),
};

export const ErpSupplierTermCreateBody = z.object({ supplierId: id, itemId: id, unitPrice: decimal, ...termValues }).strict();

export const ErpSupplierTermUpdateBody = z
    .object({ expectedVersion: version, unitPrice: decimal.optional(), active: z.boolean().optional(), ...termValues })
    .strict();

export const ErpPurchasingPolicyBody = z
    .object({
        expectedVersion: versionOrNone,
        quantityToleranceBp: boundedInt(10_000),
        priceToleranceBp: boundedInt(10_000),
        amountToleranceMinor: boundedInt(2_000_000_000),
        /** Kept as it is when absent. */
        salesOrderSecondPerson: z.boolean().optional(),
    })
    .strict();
