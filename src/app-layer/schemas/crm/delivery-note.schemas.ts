/**
 * Request shapes of CRM's delivery-note templates and delivery notes
 * (Inflect Business P10.3). Every body is strict: a member the route does
 * not take is a 400, never ignored, so a body cannot name a note number, a
 * checksum, a delivery date, an order or a workspace. A template's
 * definition is held to its shape here and to its rules by the pure parser
 * (`src/lib/crm/delivery-note/fields.ts`), which names the member it refuses.
 */
import { z } from 'zod';
import { CRM_QUOTE_DOCUMENT_LOCALE_VALUES } from './quote.schemas';

const id = z.string().min(1).max(64);
const commandKey = z.string().max(200);
const labelText = z.string().max(400);

const DeliveryFieldChoiceShape = z
    .object({
        value: z.string().max(80),
        labelEn: labelText,
        labelBg: labelText,
    })
    .strict();

const DeliveryFieldShape = z
    .object({
        key: z.string().max(80),
        kind: z.string().max(20),
        required: z.boolean(),
        labelEn: labelText,
        labelBg: labelText,
        maxLength: z.number().int().optional(),
        choices: z.array(DeliveryFieldChoiceShape).max(40).optional(),
    })
    .strict();

/** A template's custom fields, closing lines and what its lines show. */
export const DeliveryTemplateDefinitionShape = z
    .object({
        fields: z.array(DeliveryFieldShape).max(20),
        closingLineEn: z.string().max(600).nullable(),
        closingLineBg: z.string().max(600).nullable(),
        showWarehouse: z.boolean(),
        showLot: z.boolean(),
    })
    .strict();

/** Add a template: its label and its first version. */
export const CrmDeliveryNoteTemplateCreateBody = z
    .object({
        templateLabel: labelText,
        definition: DeliveryTemplateDefinitionShape,
    })
    .strict();

/** Rename a template or retire it for good, naming the version read. */
export const CrmDeliveryNoteTemplateUpdateBody = z
    .object({
        expectedVersion: z.number().int().min(1),
        templateLabel: labelText.optional(),
        retired: z.boolean().optional(),
    })
    .strict()
    .refine((b) => b.templateLabel !== undefined || b.retired !== undefined, { message: 'Name a change.' });

/** A new version of a template's definition, naming the template version read. */
export const CrmDeliveryNoteTemplateVersionBody = z
    .object({
        expectedVersion: z.number().int().min(1),
        definition: DeliveryTemplateDefinitionShape,
    })
    .strict();

/** A template version laid out over a made-up delivery: the language, and a version (its latest when left out). */
export const CrmDeliveryNoteTemplatePreviewQuery = z
    .object({
        locale: z.enum(CRM_QUOTE_DOCUMENT_LOCALE_VALUES),
        version: z.coerce.number().int().min(1).optional(),
    })
    .strict();

/** A page of confirmed orders for fulfilment, optionally of one status. */
export const CrmFulfilmentOrderListQuery = z
    .object({
        status: z.string().max(40).optional(),
        cursor: z.string().max(100).optional(),
        limit: z.coerce.number().int().min(1).max(100).optional(),
    })
    .strip();

/**
 * What a delivery's note says: the template and the version the person
 * filled in, the language, where it went (the buyer's billing address when
 * left out) and the template's field values.
 */
const DeliveryNoteDraftShape = {
    templateId: id,
    templateVersion: z.number().int().min(1),
    locale: z.enum(CRM_QUOTE_DOCUMENT_LOCALE_VALUES),
    deliverToAddress: z.string().max(600).nullable().optional(),
    /** By field key: text, a number (or its decimal text), a date as `YYYY-MM-DD`, a choice's value; null leaves an optional field empty. */
    fieldValues: z.record(z.string().max(80), z.union([z.string().max(400), z.number(), z.null()])).optional(),
};

/** The note as a draft: unnumbered, watermarked, not stored. */
export const CrmDeliveryNotePreviewBody = z.object(DeliveryNoteDraftShape).strict();

/** Issue the note: once per delivery, under a command id (or the `Idempotency-Key` header). */
export const CrmDeliveryNoteIssueBody = z
    .object({
        ...DeliveryNoteDraftShape,
        commandId: commandKey.optional(),
    })
    .strict();
