import { z } from 'zod';
import { CRM_MIGRATION_KINDS } from '@/lib/crm/migration';

/** One page of the CRM migration export (P13.1a): a kind, a cursor and a page size. */
export const CrmMigrationExportQuery = z
    .object({
        kind: z.enum(CRM_MIGRATION_KINDS),
        cursor: z.string().min(1).max(64).optional(),
        take: z.coerce.number().int().min(1).max(500).default(200),
    })
    .strict();
export type CrmMigrationExportQuery = z.infer<typeof CrmMigrationExportQuery>;
