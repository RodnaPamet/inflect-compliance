/**
 * Request shapes of CRM's stock connection, item links, order availability
 * and the delivery mirror (Inflect Business P10.2). Every body is strict: a
 * member the route does not take is a 400, never ignored, so a body cannot
 * name a quantity, a movement, a status or a workspace. CRM writes nothing to
 * the stock system, so no shape here carries a stock figure.
 */
import { z } from 'zod';
import type { CrmStockProvider } from '@prisma/client';

const id = z.string().min(1).max(64);
const commandKey = z.string().max(200);

/** Spelled out so a request never depends on which build of the client runs; a unit test holds it to the enum. */
export const CRM_STOCK_PROVIDER_VALUES = ['SYNTHETIC', 'ERP_INVENTORY'] as const satisfies readonly CrmStockProvider[];

/** Connect the stock system: a provider and a label. */
export const CrmStockConnectionCreateBody = z
    .object({
        provider: z.enum(CRM_STOCK_PROVIDER_VALUES),
        connectionLabel: z.string().max(400),
    })
    .strict();

/** Rename a connection, stop using it or use it again, naming the version read. */
export const CrmStockConnectionUpdateBody = z
    .object({
        expectedVersion: z.number().int().min(1),
        connectionLabel: z.string().max(400).optional(),
        disabled: z.boolean().optional(),
    })
    .strict()
    .refine((b) => b.connectionLabel !== undefined || b.disabled !== undefined, { message: 'Name a change.' });

/** A page of the connection's links, or one product's effective link. */
export const CrmStockLinkListQuery = z
    .object({
        limit: z.coerce.number().int().min(1).max(100).optional(),
        cursor: z.string().max(100).optional(),
        productId: z.string().max(64).optional(),
    })
    .strip();

/** A page of the provider's items, optionally searched. */
export const CrmStockItemListQuery = z
    .object({
        search: z.string().max(80).optional(),
        cursor: z.string().max(200).optional(),
    })
    .strip();

/**
 * Link a product to an item (`externalItemId`), or unlink it (null), naming
 * the effective link replaced (null: none).
 */
export const CrmStockLinkSetBody = z
    .object({
        productId: id,
        externalItemId: z.string().max(64).nullable(),
        expectedLinkId: id.nullable(),
        /** Or the `Idempotency-Key` header. */
        commandId: commandKey.optional(),
    })
    .strict();

/** Read the stock system's deliveries and returns now: no member. */
export const CrmStockRefreshBody = z.object({}).strict();
