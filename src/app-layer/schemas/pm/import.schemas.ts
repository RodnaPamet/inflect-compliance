/**
 * The import routes' inputs (Islestone module A39a; Islestone's
 * `src/lib/schemas/imports.ts`, sub-phase 5.5a, same licensor). The mapping's
 * own schema is `@/lib/pm/import/csv-mapping` (`CsvMappingSchema`), shared with
 * the browser.
 */
import { z } from 'zod';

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
