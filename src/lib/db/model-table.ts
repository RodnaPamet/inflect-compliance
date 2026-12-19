/**
 * A Prisma model's table, named with its Postgres schema (`"pm"."WorkItem"`),
 * for the raw SQL that walks models by name: the two key-rotation sweeps and
 * the encryption backfill. The datasource names two schemas since the
 * Islestone module (owner decision 808), and an unqualified `"WorkItem"`
 * resolves through the search path to `public`, where no such table exists,
 * so a sweep over the encryption manifest failed on the first `pm` model.
 *
 * Read from Prisma's own model metadata, so a model added to either schema
 * needs nothing here. An unknown model throws rather than guessing `public`.
 */
import { Prisma } from '@prisma/client';

const TABLES: ReadonlyMap<string, string> = new Map(
    Prisma.dmmf.datamodel.models.map((m) => {
        const schema = (m as { schema?: string | null }).schema ?? 'public';
        return [m.name, `"${schema}"."${m.dbName ?? m.name}"`] as const;
    }),
);

export function modelTable(model: string): string {
    const table = TABLES.get(model);
    if (!table) throw new Error(`Unknown Prisma model: ${model}`);
    return table;
}
