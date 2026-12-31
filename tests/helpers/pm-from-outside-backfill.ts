/**
 * What the migrations of 6.3e2 say of the items that were there before the mark
 * (`WorkItem.fromOutside`), run again on a test's own rows. Read from the
 * migration, so that what is tried is what ships.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';

import type { PrismaClient } from '@prisma/client';

import { REPO_ROOT } from './repo-files';

const MIGRATION = path.join(REPO_ROOT, 'prisma/migrations/20270402100000_pm_item_from_outside/migration.sql');

/** The two statements that mark, in their order: what came by a request or an import, then what a repeat copied of it. */
export function backfillStatements(): string[] {
    const code = readFileSync(MIGRATION, 'utf8').replace(/^--.*$/gm, '');
    return code.split(/;\s*(?:\n|$)/).map((s) => s.trim()).filter((s) => /\bSET "fromOutside" = true\b/.test(s));
}

/** Mark what is here now, as the release that adds the column does. */
export async function markFromOutside(prisma: PrismaClient): Promise<void> {
    const statements = backfillStatements();
    if (statements.length !== 2) throw new Error(`expected the migration's two statements, found ${statements.length}`);
    for (const statement of statements) await prisma.$executeRawUnsafe(statement);
}
