/**
 * Request bodies of an upload in pieces, and the fields that travel with an
 * evidence file on every way it is uploaded.
 */
import { z } from 'zod';

import { EVIDENCE_DESCRIPTION_MAX } from '@/lib/evidence-description';
import { MAX_OBJECT_BYTES } from '@/lib/storage/part-size';
import { PARTS_PER_REQUEST } from '@/lib/upload/stored-upload';

const id = z.string().min(1).max(64);

/** What a person says about a file besides sending it. */
export const EVIDENCE_UPLOAD_FIELDS = {
    title: z.string().max(500).optional(),
    taskId: id.optional(),
    riskId: id.optional(),
    assetId: id.optional(),
    category: z.string().max(200).optional(),
    // #5018 — what the evidence shows; the same cap as the JSON create.
    description: z.string().max(EVIDENCE_DESCRIPTION_MAX).optional(),
    folder: z.string().max(120).optional(),
    owner: z.string().max(200).optional(),
    reviewCycle: z.enum(['MONTHLY', 'QUARTERLY', 'SEMI_ANNUALLY', 'ANNUALLY']).optional(),
    nextReviewDate: z.string().refine((d) => !Number.isNaN(Date.parse(d)), 'Invalid date').optional(),
    // Set with the record, because the page that sent the file may be closed by then.
    retentionUntil: z.string().datetime().optional(),
};

export const EvidenceFileDetailsSchema = z.object({ ...EVIDENCE_UPLOAD_FIELDS, controlIds: z.array(id).max(200).optional() }).strict();
export const ControlEvidenceDetailsSchema = z.object(EVIDENCE_UPLOAD_FIELDS).strict();
/** What every file of an imported archive is given. */
export const EvidenceArchiveDetailsSchema = z.object({
    controlId: id.optional(),
    category: EVIDENCE_UPLOAD_FIELDS.category,
    folder: EVIDENCE_UPLOAD_FIELDS.folder,
    retentionUntil: EVIDENCE_UPLOAD_FIELDS.nextReviewDate,
}).strict();
export type EvidenceArchiveDetails = z.infer<typeof EvidenceArchiveDetailsSchema>;

/** The evidence of a test count: the one number of it the file belongs to, or all of it (Infleqt Audit 7b). */
export const InventoryCountEvidenceDetailsSchema = z.object({ entryId: id.optional() }).strict();

/** What a Client says about a file; the usecase cleans it and holds its own lengths. */
export const ClientRequestFileDetailsSchema = z.object({ title: z.string().max(500).optional(), description: z.string().max(2000).optional() }).strict();

const file = {
    fileName: z.string().min(1).max(1000),
    /** As the browser reports it; empty when it knows none. */
    mimeType: z.string().max(255),
    sizeBytes: z.number().int().min(1).max(MAX_OBJECT_BYTES),
    /** The file's own modification time in milliseconds, to recognise it on resume. */
    fileModifiedAt: z.number().int().min(0).max(8.64e15).optional(),
};

/** What the staff routes take. Each other door has a schema and routes of its own. */
export const StartStoredUploadSchema = z.discriminatedUnion('purpose', [
    z.object({ purpose: z.literal('EVIDENCE_FILE'), ...file, details: EvidenceFileDetailsSchema.default({}) }).strict(),
    z.object({ purpose: z.literal('EVIDENCE_ARCHIVE'), ...file, details: EvidenceArchiveDetailsSchema.default({}) }).strict(),
    z.object({ purpose: z.literal('CONTROL_EVIDENCE'), targetId: id, ...file, details: ControlEvidenceDetailsSchema.default({}) }).strict(),
    z.object({ purpose: z.literal('INVENTORY_COUNT_EVIDENCE'), targetId: id, ...file, details: InventoryCountEvidenceDetailsSchema.default({}) }).strict(),
    z.object({ purpose: z.literal('EVIDENCE_REPLACEMENT'), targetId: id, ...file }).strict(),
    z.object({ purpose: z.literal('NIS2_EXTERNAL_FILE'), targetId: id, ...file }).strict(),
    z.object({ purpose: z.literal('NIS2_EXTERNAL_ARCHIVE'), targetId: id, ...file }).strict(),
]);

/** What a Client's routes take: a file for an evidence request, and nothing else. */
export const StartClientUploadSchema = z
    .object({ purpose: z.literal('CLIENT_REQUEST_FILE'), targetId: id, ...file, details: ClientRequestFileDetailsSchema.default({}) })
    .strict();

/** What the template routes take. */
export const StartRequestTemplateUploadSchema = z.object({ purpose: z.literal('REQUEST_TEMPLATE_FILE'), targetId: id, ...file }).strict();

export type StartStoredUploadInput = z.infer<typeof StartStoredUploadSchema>;

export const StoredUploadPartsSchema = z.object({
    partNumbers: z.array(z.number().int().min(1).max(10_000)).min(1).max(PARTS_PER_REQUEST),
}).strict();
