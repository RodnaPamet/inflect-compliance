/**
 * Putting a CHECK back the way the database held it (#6757).
 *
 * A suite that must make a row the CHECK forbids drops it, and cannot always do
 * so inside a rolled-back transaction. Adding it back from the migration that
 * first created it is wrong as soon as a later migration has widened it: every
 * suite after it on the same database then runs under the older, weaker rule.
 * So read the CHECK first, and add back what was read.
 */
import type { PrismaClient } from '@prisma/client';

type Raw = Pick<PrismaClient, '$queryRawUnsafe'>;

/** What the database holds for a CHECK now: its definition, without `NOT VALID`. */
export async function checkDefinition(db: Raw, table: string, name: string): Promise<string> {
    const rows = await db.$queryRawUnsafe<Array<{ def: string }>>(
        `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
          WHERE conname = $1 AND contype = 'c' AND conrelid = format('public.%I', $2::text)::regclass`,
        name,
        table,
    );
    if (rows.length !== 1) throw new Error(`no CHECK ${name} on ${table}`);
    return rows[0].def.replace(/ NOT VALID$/, '');
}

/** The statement that adds that CHECK back, unvalidated: a legacy row may still be there. */
export function addCheckStatement(table: string, name: string, definition: string): string {
    return `ALTER TABLE "${table}" ADD CONSTRAINT "${name}" ${definition} NOT VALID`;
}
