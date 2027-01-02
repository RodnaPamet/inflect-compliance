/**
 * Request schemas for the move to ERP and for ERP held after a restore
 * (Inflect Business P27). Strict: a status, a hash ERP works out, a user id of
 * the caller or a `tenantId` in a body is a 400, never ignored.
 */
import { z } from 'zod';
import { ERP_AREAS } from '@/lib/erp/cutover/areas';
import {
    ERP_AREA_RETURN_CODES,
    ERP_CUTOVER_ABANDON_CODES,
    ERP_CUTOVER_CAPACITIES,
    ERP_LAST_NUMBER_MAX,
} from '@/lib/erp/cutover/plan';
import { ERP_CUTOVER_SETUP_KINDS } from '@/lib/erp/cutover/setup-kinds';
import {
    ERP_LOST_DOCUMENT_KINDS,
    ERP_LOST_DOCUMENT_VOIDS,
    ERP_LOST_EFFECT_KINDS,
    ERP_LOST_EFFECT_SETTLEMENTS,
    ERP_NUMBER_MAX,
} from '@/lib/erp/restore-hold';
import { ErpSalesPostingBody } from './posting.schemas';
import { ErpSaleLineBody, ErpSalesInvoiceBody, ErpSalesNoteBody } from './sales.schemas';

const id = z.string().min(1).max(64);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const version = z.number().int().min(1);
const page = { limit: z.coerce.number().int().min(1).max(200).optional(), cursor: id.optional() };

export const ErpCutoverAreaParam = z.enum(ERP_AREAS);
export const ErpCutoverVersionBody = z.object({ expectedVersion: version }).strict();
/** Both sign-offs are asked for by the usecase, so a missing one is refused by name. */
export const ErpRestoreReleaseBody = z.object({ expectedVersion: version, cashSignOff: z.string().max(200).optional(), stockSignOff: z.string().max(200).optional() }).strict();
export const ErpCutoverListQuery = z.object(page).strict();

export const ErpCutoverPlanBody = z
    .object({
        cutoverDay: day,
        areas: z.array(z.enum(ERP_AREAS)).min(1).max(ERP_AREAS.length),
        formerSystemLabel: z.string().trim().min(1).max(80).nullable().optional(),
        withCrm: z.boolean(),
        setupKind: z.enum(ERP_CUTOVER_SETUP_KINDS).optional(),
        commandId: z.string().min(8).max(200),
    })
    .strict();

export const ErpCutoverAbandonBody = z.object({ abandonCode: z.enum(ERP_CUTOVER_ABANDON_CODES), expectedVersion: version }).strict();
export const ErpCutoverAreaReturnBody = z.object({ returnedCode: z.enum(ERP_AREA_RETURN_CODES), expectedVersion: version }).strict();
export const ErpCutoverSignBody = z.object({ capacity: z.enum(ERP_CUTOVER_CAPACITIES), freezeHash: z.string().regex(/^[0-9a-f]{64}$/) }).strict();

export const ErpCutoverAnswerBody = z
    .object({
        answer: z.enum(['DONE', 'NOT_NEEDED', 'OPEN']),
        evidenceReference: z.string().max(200).optional(),
        validUntil: day.optional(),
        ownerUserId: id.optional(),
        backupUserId: id.optional(),
        lastNumber: z.number().int().min(0).max(ERP_LAST_NUMBER_MAX).optional(),
        expectedVersion: version,
    })
    .strict();

export const ErpLostEffectListQuery = z.object({ ...page, holdId: id.optional(), state: z.enum(['OPEN', 'SETTLED']).optional() }).strict();

/** The usecase's own parser decides what a line needs; a hash or an amount only the operator's manifest gives. */
export const ErpLostEffectRecordBody = z
    .object({
        kind: z.enum(ERP_LOST_EFFECT_KINDS),
        bookId: id,
        reference: z.string().min(1).max(80),
        sourceReference: z.string().min(1).max(80),
        day,
        documentNumber: z.number().int().min(1).max(ERP_NUMBER_MAX).optional(),
        documentKind: z.enum(ERP_LOST_DOCUMENT_KINDS).optional(),
        voidCode: z.enum(ERP_LOST_DOCUMENT_VOIDS).optional(),
    })
    .strict();

export const ErpLostEffectSettleBody = z
    .object({
        settlement: z.enum(ERP_LOST_EFFECT_SETTLEMENTS),
        targetId: id.nullable().optional(),
        evidenceReference: z.string().max(200).nullable().optional(),
        expectedVersion: version,
    })
    .strict();

/** A document from before lines had a quantity, a unit and a unit price has none; the usecase takes all three or none. */
const lostLines = z.array(ErpSaleLineBody.partial({ quantity: true, unit: true, unitPrice: true })).min(1).max(200);

/** What a lost document said. Its number and its issue day are the lost line's, never the caller's. */
const lostDocument = z.union([
    ErpSalesInvoiceBody.omit({ commandId: true, issueDay: true, routedSourceId: true })
        .extend({ kind: z.literal('INVOICE'), lines: lostLines, routedSourceId: z.string().max(64).optional(), taxPointDay: day.optional(), currency: z.string().length(3).optional() }).strict(),
    ErpSalesNoteBody.omit({ commandId: true, issueDay: true }).extend({ invoiceId: z.string().max(64), lines: lostLines }).strict(),
]);

export const ErpLostDocumentRecoverBody = z
    .object({
        expectedVersion: version,
        document: lostDocument.optional(),
        posting: ErpSalesPostingBody.omit({ expectedVersion: true }).strict().optional(),
        voidCode: z.enum(ERP_LOST_DOCUMENT_VOIDS).optional(),
    })
    .strict();
