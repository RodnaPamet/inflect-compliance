/**
 * The daily tidying of ZIP imports, over every workspace: end what an erased
 * person left, ask again for imports whose job was lost, end the ones that
 * could not be finished in a week, remove a leftover object the store did not
 * let go of, and drop old rows.
 *
 * @module app-layer/services/archive-import-sweep
 */
import { prisma } from '@/lib/prisma';
import { dropUnpackedObject, endImport } from './archive-import-end';
import { askToImport } from './archive-import-start';

const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;
/** An import nobody worked on for this long has lost its job. */
const SILENT_AFTER_MS = HOUR_MS;
/** An import that has not ended this long after it was started is ended. */
const GIVE_UP_AFTER_MS = 7 * DAY_MS;
/** How long the row of an ended import is kept. */
const KEEP_ENDED_ROWS_MS = 30 * DAY_MS;
const BATCH = 500;

export interface ArchiveImportSweepResult {
    /** Imports of erased people, ended if they had not been, and removed. */
    withoutStarter: number;
    askedAgain: number;
    givenUp: number;
    cleared: number;
    rowsDeleted: number;
}

/**
 * End and forget the imports whose starter's account was erased: their rows
 * name the files of an archive. Run right after an erasure and by the daily
 * sweep. A row that still names an object at the store waits for it to go.
 */
export async function removeImportsWithoutStarter(scope: { tenantId?: string } = {}): Promise<number> {
    const orphaned = { ...scope, startedByUserId: null };
    const active = await prisma.archiveImport.findMany({
        where: { ...orphaned, endedAt: null }, orderBy: { id: 'asc' }, take: BATCH, select: { id: true, tenantId: true },
    });
    for (const row of active) await endImport(row, 'STARTER_LEFT');
    const { count } = await prisma.archiveImport.deleteMany({ where: { ...orphaned, endedAt: { not: null }, entryPathKey: null } });
    return count;
}

export async function sweepArchiveImports({ tenantId, now = new Date() }: { tenantId?: string; now?: Date } = {}): Promise<ArchiveImportSweepResult> {
    const scope = tenantId ? { tenantId } : {};
    const before = (ms: number) => new Date(now.getTime() - ms);
    const result: ArchiveImportSweepResult = { withoutStarter: await removeImportsWithoutStarter(scope), askedAgain: 0, givenUp: 0, cleared: 0, rowsDeleted: 0 };

    const silent = await prisma.archiveImport.findMany({
        where: {
            ...scope, endedAt: null, updatedAt: { lte: before(SILENT_AFTER_MS) },
            OR: [{ workingUntil: null }, { workingUntil: { lte: now } }],
        },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take: BATCH,
    });
    for (const row of silent) {
        if (row.createdAt <= before(GIVE_UP_AFTER_MS)) {
            if (await endImport(row, 'IMPORT_FAILED')) result.givenUp++;
        } else {
            await askToImport(row);
            result.askedAgain++;
        }
    }

    const uncleared = await prisma.archiveImport.findMany({
        where: { ...scope, endedAt: { not: null }, entryPathKey: { not: null } }, orderBy: [{ endedAt: 'desc' }, { id: 'asc' }], take: BATCH,
    });
    for (const row of uncleared) if (await dropUnpackedObject(row)) result.cleared++;

    ({ count: result.rowsDeleted } = await prisma.archiveImport.deleteMany({
        where: { ...scope, endedAt: { lte: before(KEEP_ENDED_ROWS_MS) }, entryPathKey: null },
    }));
    return result;
}
