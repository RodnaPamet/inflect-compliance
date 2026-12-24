/**
 * The import routes' inputs (Islestone module A39a; Islestone's
 * `src/lib/schemas/imports.ts`, sub-phase 5.5a, same licensor). The mapping's
 * own schema is `@/lib/pm/import/csv-mapping` (`CsvMappingSchema`), shared with
 * the browser; Jira's (A39d) is `@/lib/pm/import/jira-mapping`.
 */
import { z } from 'zod';

import { CsvMappingSchema } from '@/lib/pm/import/csv-mapping';
import { JiraMappingSchema } from '@/lib/pm/import/jira-mapping';

const id = z.string().min(1).max(64);

/** The upload's query: the file's name, and the import this one imports again. */
export const ImportCsvUploadQuerySchema = z
    .object({
        name: z.string().max(200).default('import.csv'),
        previousImportId: id.optional(),
    })
    .strict();

/** Who each person of the source is: a member, or nobody. */
export const ImportPeopleSchema = z
    .object({
        people: z.array(z.object({ sourceUserId: z.string().min(1).max(200), userId: id.nullable() }).strict()).max(5_000),
    })
    .strict();

/** "Undo import" asks for the project's key prefix, typed. */
export const ImportUndoSchema = z.object({ confirmation: z.string().max(20) }).strict();

export const ImportEntitiesQuerySchema = z
    .object({
        outcome: z.enum(['PLANNED_REFUSED', 'CREATED', 'UPDATED', 'RESTORED', 'UNCHANGED', 'KEPT_EDITED', 'SKIPPED', 'REFUSED', 'FAILED']),
        after: z.coerce.number().int().min(-1).max(2_000_000).optional(),
    })
    .strict();

/** A saved mapping: a file's columns, or a Jira project's statuses, types and link types. */
export const ImportMappingSchema = z.union([JiraMappingSchema, CsvMappingSchema]);

/** Connect a Jira Cloud site (A39d): its address, an Atlassian account's email and an API token. */
export const ConnectJiraSourceSchema = z
    .object({
        kind: z.literal('JIRA'),
        site: z.string().trim().min(1).max(300),
        email: z.string().trim().min(3).max(320).email(),
        token: z.string().trim().min(8).max(2_000),
        label: z.string().trim().max(100).nullable().optional(),
    })
    .strict();

/** A new Jira import: a connected source, one of its projects and a JQL filter. */
export const CreateJiraImportSchema = z
    .object({
        sourceId: id,
        projectKey: z.string().regex(/^[A-Z][A-Z0-9_]{0,63}$/),
        jql: z.string().max(2_000).nullable().optional(),
        previousImportId: id.nullable().optional(),
    })
    .strict();

/** "Start a dry run", or "Start a new dry run" (`fresh`: a Jira import reads its source again). */
export const ImportDryRunSchema = z.object({ fresh: z.boolean().optional() }).strict();

export const ImportedChangesQuerySchema = z.object({ after: z.string().max(200).optional() }).strict();
