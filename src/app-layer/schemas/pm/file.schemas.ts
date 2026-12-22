/**
 * Request schemas for the PM module's files (Islestone module A31a; Islestone's
 * `src/lib/schemas/files.ts`, sub-phase 4.4a, same licensor). A limit is a whole
 * number of bytes or `null` for the deployment's ceiling; the usecase holds each
 * at or below the ceiling read when it is written.
 */
import { z } from 'zod';

const Bytes = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);

export const FileSettingsSchema = z.object({ maxFileBytes: Bytes.nullable(), maxWorkspaceBytes: Bytes.nullable(), attachmentsOn: z.boolean() }).strict();
export type FileSettingsInput = z.infer<typeof FileSettingsSchema>;

/** A tus creation's `Upload-Metadata`: the file's name and what it is attached to. */
export const UploadMetadataSchema = z.object({ filename: z.string().min(1).max(1024), parent: z.enum(['WORK_ITEM', 'COMMENT']), workItemId: z.string().min(1).max(64) });
