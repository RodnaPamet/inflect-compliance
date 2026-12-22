/**
 * Request schemas for ERP reorder rules and proposals (Inflect Business
 * P25.1c). Strict: a `status`, `suggestedQuantity`, `availableQuantity` or
 * `tenantId` in a body is a 400, never ignored. Quantities are decimal text,
 * never a JSON number.
 */
import { z } from 'zod';
import { ERP_REORDER_DISMISS_CODES, ERP_REORDER_PROPOSAL_STATUSES } from '@/lib/erp/reorder';

const id = z.string().min(1).max(64);
const quantity = z.string().min(1).max(24);
const version = z.number().int().min(1);
const page = { cursor: z.string().max(64).optional(), limit: z.coerce.number().int().min(1).max(100).optional() };

export const ErpReorderRuleCreateBody = z
    .object({ warehouseId: id, itemId: id, supplierId: id, reorderPoint: quantity, reorderQuantity: quantity })
    .strict();

export const ErpReorderRuleUpdateBody = z
    .object({
        expectedVersion: version,
        supplierId: id.optional(),
        reorderPoint: quantity.optional(),
        reorderQuantity: quantity.optional(),
        active: z.boolean().optional(),
    })
    .strict();

export const ErpReorderRuleListQuery = z
    .object({
        warehouseId: id.optional(),
        itemId: id.optional(),
        supplierId: id.optional(),
        active: z.enum(['true', 'false']).optional(),
        ...page,
    })
    .strict();

export const ErpReorderProposalRequestBody = z
    .object({
        warehouseId: id,
        /** The person who asks, when absent. */
        buyerUserId: id.nullable().optional(),
    })
    .strict();

export const ErpReorderProposalDismissBody = z
    .object({ expectedVersion: version, dismissCode: z.enum(ERP_REORDER_DISMISS_CODES) })
    .strict();

export const ErpReorderProposalOrderBody = z
    .object({
        expectedVersion: version,
        /** Today plus the supplier's lead time when absent. */
        expectedDay: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
    })
    .strict();

export const ErpReorderProposalListQuery = z
    .object({
        status: z.enum(ERP_REORDER_PROPOSAL_STATUSES).optional(),
        warehouseId: id.optional(),
        itemId: id.optional(),
        supplierId: id.optional(),
        ...page,
    })
    .strict();
