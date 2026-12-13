/**
 * Request shapes of CRM's CSV import (Inflect Business P03.3). Every body is
 * strict: a member the route does not take is a 400, never ignored, so a
 * request cannot name a workspace, a creator or a row's plan. What each value
 * means is the usecases' to decide; these only say what may be sent.
 *
 * Enum values are spelled out rather than read from the generated client, so
 * a request never depends on which build of the client is running.
 */
import { z } from 'zod';
import { CRM_IMPORT_KINDS } from '@/lib/crm/import-fields';
import { CRM_IMPORT_DELIMITERS, CRM_IMPORT_ENCODINGS, CRM_IMPORT_LIMITS } from '@/lib/crm/import-file';

const id = z.string().min(1).max(64);
const version = z.number().int().min(1);
const ROW_STATUSES = ['STAGED', 'REJECTED', 'READY', 'NEEDS_REVIEW', 'SKIPPED', 'COMMITTED'] as const;

/**
 * The text fields sent beside the file. Multipart fields are strings, so
 * nothing is coerced: a field the route does not take is refused.
 */
export const CrmImportStageFields = z
    .object({
        kind: z.enum(CRM_IMPORT_KINDS),
        importKey: z.string().min(1).max(200),
        sourceCode: z.string().min(1).max(40),
        encoding: z.enum(CRM_IMPORT_ENCODINGS).optional(),
        delimiter: z.enum(CRM_IMPORT_DELIMITERS).optional(),
    })
    .strict();

/** The most a staging request may declare: the file cap and room for the form around it. */
export const CRM_IMPORT_UPLOAD_MAX_BYTES = CRM_IMPORT_LIMITS.maxBytes + 64 * 1024;

export const CrmImportListQuery = z
    .object({ limit: z.coerce.number().int().min(1).max(100).optional(), cursor: id.optional() })
    .strip();

export const CrmImportMappingBody = z
    .object({
        expectedVersion: version,
        mapping: z.record(z.string().max(40), z.number().int().min(0).max(CRM_IMPORT_LIMITS.maxColumns - 1)),
        defaultJurisdiction: z.string().max(8).nullable().optional(),
    })
    .strict();

export const CrmImportRowListQuery = z
    .object({
        status: z.enum(ROW_STATUSES).optional(),
        limit: z.coerce.number().int().min(1).max(200).optional(),
        cursor: z.coerce.number().int().min(0).optional(),
    })
    .strip();

export const CrmImportDecisionBody = z.discriminatedUnion('decision', [
    z.object({ decision: z.literal('CREATE') }).strict(),
    z.object({ decision: z.literal('MERGE'), targetId: id }).strict(),
    z.object({ decision: z.literal('SAME_AS_LINE'), lineNumber: z.number().int().min(1) }).strict(),
    z.object({ decision: z.literal('SKIP') }).strict(),
]);

export const CrmImportCommitBody = z
    .object({ maxRows: z.number().int().min(1).max(CRM_IMPORT_LIMITS.maxRows).optional() })
    .strict();

/** Pause a commit, or resume one paused. */
export const CrmImportStatusBody = z
    .object({ action: z.enum(['PAUSE', 'RESUME']), expectedVersion: version })
    .strict();

export const CrmImportReversalBody = z.object({ expectedVersion: version }).strict();

export const CrmImportKeptQuery = z
    .object({ limit: z.coerce.number().int().min(1).max(500).optional() })
    .strip();
