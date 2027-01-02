/**
 * Request schemas for a company's year end (Inflect Business P35). Strict: a
 * status, a hash or an approver in a body is a 400, never ignored. Figures of
 * the activity report are whole thousands as text, every other amount is
 * whole cents as text.
 */
import { z } from 'zod';
import { INVENTORY_AREAS, INVENTORY_OUTCOMES, LOSS_ALLOCATIONS, PROFIT_ALLOCATIONS } from '@/lib/erp/year-end/rules';

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const id = z.string().min(1).max(64);
const commandId = z.string().min(8).max(200);
const expectedVersion = z.number().int().min(1);
const fiscalYear = z.number().int().min(2000).max(2100);
const proof = z.object({ evidenceReference: z.string().min(1).max(120), sha256: z.string().regex(/^[0-9a-f]{64}$/) }).strict();
const minor = z.string().regex(/^-?\d{1,15}$/);
const thousands = z.string().max(13);

export const ErpYearEndQuery = z.object({ fiscalYear: z.coerce.number().int().min(2000).max(2100) }).strict();
export const ErpYearEndFileQuery = z.object({ lang: z.enum(['bg', 'en']).default('bg') }).strict();
export const ErpYearEndVersionBody = z.object({ expectedVersion }).strict();

export const ErpActivityReportBody = z
    .object({
        commandId, fiscalYear, corrects: id.optional(),
        details: z.record(z.string().regex(/^\d{4,6}$/), z.object({ now: thousands.optional(), before: thousands.optional() }).strict()),
    })
    .strict();
const filing = { incomingNumber: z.string().min(1).max(60), filedOn: day, proof };
export const ErpActivityNumberBody = z.object({ commandId, fiscalYear, corrects: id.optional(), ...filing }).strict();
export const ErpActivityFiledBody = z.object({ expectedVersion, ...filing }).strict();
export const ErpActivityDecisionBody = z.discriminatedUnion('decision', [
    z.object({ expectedVersion, decision: z.literal('APPROVE') }).strict(),
    z.object({ expectedVersion, decision: z.literal('RETURN'), code: z.enum(['FIGURES_WRONG', 'DETAIL_WRONG', 'OTHER']) }).strict(),
]);
export const ErpActivityWithdrawBody = z.object({ expectedVersion, code: z.enum(['PREPARED_IN_ERROR', 'RECORDED_IN_ERROR']) }).strict();
export const ErpActivityKeepBody = z.object({ expectedVersion, code: z.enum(['NO_FIGURE_CHANGED', 'CORRECTION_WINDOW_CLOSED']) }).strict();

export const ErpYearInventoryBody = z.discriminatedUnion('kind', [
    z
        .object({
            kind: z.literal('COUNTED'), commandId, fiscalYear, proof, countedOn: day,
            areas: z.array(z.object({ area: z.enum(INVENTORY_AREAS), outcome: z.enum(INVENTORY_OUTCOMES), adjustedMinor: minor.nullish() }).strict()).length(INVENTORY_AREAS.length),
        })
        .strict(),
    z.object({ kind: z.literal('EXEMPT_SMALL'), commandId, fiscalYear, proof }).strict(),
]);
export const ErpInventoryDecisionBody = z.object({ expectedVersion, decision: z.enum(['APPROVE', 'DECLINE']) }).strict();

export const ErpOwnerDecisionBody = z
    .object({
        commandId, fiscalYear, decidedOn: day, proof,
        allocations: z.array(z.object({ code: z.enum([...PROFIT_ALLOCATIONS, ...LOSS_ALLOCATIONS]), minor: z.string().regex(/^\d{1,15}$/) }).strict()).max(PROFIT_ALLOCATIONS.length),
    })
    .strict();
