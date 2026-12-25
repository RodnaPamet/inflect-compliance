/**
 * Request schemas for the PM module's files (Islestone modules A31 and A32; Islestone's
 * `src/lib/schemas/files.ts`, sub-phase 4.4a, same licensor). A limit is a whole
 * number of bytes or `null` for the deployment's ceiling; the usecase holds each
 * at or below the ceiling read when it is written.
 */
import { z } from 'zod';

import { ALLOW_REASON_MAX, FILE_READS, PAGE_UPLOAD_TARGETS } from '@/lib/pm/files/attachments';

const Bytes = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);

export const FileSettingsSchema = z.object({ maxFileBytes: Bytes.nullable(), maxWorkspaceBytes: Bytes.nullable(), attachmentsOn: z.boolean() }).strict();
export type FileSettingsInput = z.infer<typeof FileSettingsSchema>;

/** `GET /pm/files/:id` (A31b). */
export const FileReadQuerySchema = z.object({ as: z.enum(FILE_READS).default('download') });

/** `GET /pm/files/:id/content` (A31b): the token the download redirect wrote. */
export const FileContentQuerySchema = z.object({ token: z.string().min(1).max(128) });

/** `POST …/allow` (A32b): the usecase holds the length once the text is sanitised. */
export const AllowFileSchema = z.object({ reason: z.string().min(1).max(ALLOW_REASON_MAX * 4) }).strict();

/** A tus creation's `Upload-Metadata`: the file's name and what it is attached to. */
export const UploadMetadataSchema = z.object({ filename: z.string().min(1).max(1024), parent: z.enum(['WORK_ITEM', 'COMMENT']), workItemId: z.string().min(1).max(64) });

/** The same on a page's own route (A32a): the page is the path's, so the metadata says which of its places. */
export const PageUploadMetadataSchema = z.object({ filename: z.string().min(1).max(1024), target: z.enum(PAGE_UPLOAD_TARGETS) });

/** A check result's evidence (A32d): the record and the check are the path's. */
export const EvidenceUploadMetadataSchema = z.object({ filename: z.string().min(1).max(1024) });
