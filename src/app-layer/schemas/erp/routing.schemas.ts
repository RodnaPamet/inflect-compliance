/**
 * Request schemas for ERP issuer routing (Inflect Business P14.3). Strict: a
 * `tenantId`, `routeId`, `issuer` on a source, `sourceHash` or `status` in a
 * body is a 400, never ignored. The route and the hash are ERP's to decide.
 */
import { z } from 'zod';

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const version = z.number().int().min(1);
const line = z
    .object({ label: z.string().max(200), netMinor: z.number().int(), vatRateBp: z.number().int() })
    .strict();

export const ErpRouteCreateBody = z.object({ issuer: z.enum(['EXTERNAL_HANDOFF', 'NATIVE_ERP']), effectiveFrom: day }).strict();

export const ErpSourceBindBody = z
    .object({
        bookId: z.string().max(40),
        eventId: z.string().max(100),
        sourceKind: z.enum(['NATIVE_ORDER', 'MANUAL_ENTRY', 'CRM_INVOICE_REQUEST']),
        sourceRef: z.string().max(64),
        sourceRevision: z.number().int().min(1),
        contractVersion: z.string().max(40),
        documentDay: day,
        currency: z.enum(['BGN', 'EUR']),
        lines: z.array(line).min(1).max(200),
    })
    .strict();

export const ErpRoutedSourceListQuery = z
    .object({
        bookId: z.string().max(40).optional(),
        status: z.enum(['ROUTED', 'EXTERNAL_CONFIRMED', 'HELD_FOR_REVIEW', 'REVIEWED']).optional(),
    })
    .strict();

export const ErpExternalResultBody = z
    .object({ outcome: z.enum(['ISSUED', 'UNRESOLVED']), externalDocumentRef: z.string().max(120).optional(), expectedVersion: version })
    .strict();

export const ErpRoutingReviewBody = z.object({ decision: z.enum(['CONFIRMED', 'VOIDED']), expectedVersion: version }).strict();

/** Turning the second approver on is permanent, and the body says it is understood. */
export const ErpCorrectionApprovalBody = z.object({ permanent: z.literal(true) }).strict();

export const ErpSalePreviewBody = z.object({ documentDay: day, lines: z.array(line).min(1).max(200) }).strict();
