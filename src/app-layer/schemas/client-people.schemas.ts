/**
 * Request bodies of the Client people section (Infleqt Audit 2c, #6233).
 * The level is read from the one rule set's list, never from the generated
 * enum, so a level the rules do not know is a 400.
 */
import { z } from 'zod';
import { CLIENT_FILE_RETENTION_MAX_YEARS, CLIENT_FILE_RETENTION_MIN_YEARS } from '@/lib/client/file-retention';
import { CLIENT_LEVELS } from '@/lib/client/scope-rules';

export const InviteClientSchema = z
    .object({
        email: z.string().trim().email('Valid email required').max(320),
        level: z.enum(CLIENT_LEVELS),
    })
    .strict();

export const SetClientLevelSchema = z
    .object({
        level: z.enum(CLIENT_LEVELS),
    })
    .strict();

const retentionYears = z.number().int().min(CLIENT_FILE_RETENTION_MIN_YEARS).max(CLIENT_FILE_RETENTION_MAX_YEARS);

/** `?years=N` asks how many files are already past that period. */
export const ClientFileRetentionQuerySchema = z
    .object({ years: z.string().regex(/^\d{1,2}$/).transform(Number).pipe(retentionYears).optional() })
    .strict();

export const SetClientFileRetentionSchema = z
    .object({
        years: retentionYears.nullable(),
        /** The period the person was shown. */
        expectedYears: z.number().int().nullable(),
        /** The numbers they confirmed, when files are already past the new period. */
        confirmed: z
            .object({ requestFiles: z.number().int().min(0), evidenceFiles: z.number().int().min(0) })
            .strict()
            .optional(),
    })
    .strict();
