/**
 * Ending a ZIP import: its last word on its row, what its kind records of the
 * end, and the archive removed. Asked by the job, the daily sweep and an erasure.
 *
 * @module app-layer/services/archive-import-end
 */
import type { ArchiveImport } from '@prisma/client';
import { withTenantDb } from '@/lib/db-context';
import { failureCode } from '@/lib/errors/failure-code';
import { logger } from '@/lib/observability/logger';
import type { ArchiveImportFailure, ArchiveImportKind } from '@/lib/upload/archive-import';
import { ENDING_IMPORT_SELECT } from './archive-import-kind';
import { ARCHIVE_IMPORT_RULES } from './archive-import-rules';
import { claimUnheldFiles, releaseClaimedFiles } from './stored-file-release';
import { storeNamed } from './stored-upload-store';

/**
 * End an import that has not ended yet; false when it had, or when it is not
 * the asking run's (`leaseHolder`) any more. The archive goes with it, unless
 * something else came to hold the same stored file.
 */
export async function endImport(
    { id, tenantId, leaseHolder }: Pick<ArchiveImport, 'id' | 'tenantId'> & { leaseHolder?: string }, failure: ArchiveImportFailure | null,
): Promise<boolean> {
    const claim = await withTenantDb(tenantId, async (db) => {
        const where = { id, tenantId, endedAt: null, ...(leaseHolder && { leaseHolder }) };
        const row = await db.archiveImport.findFirst({ where, select: ENDING_IMPORT_SELECT });
        const { count } = await db.archiveImport.updateMany({
            where,
            data: { status: failure ? 'FAILED' : 'DONE', failureCode: failure, endedAt: new Date(), workingUntil: null, archiveFileRecordId: null },
        });
        if (!row || count === 0) return null;
        await ARCHIVE_IMPORT_RULES[row.importKind as ArchiveImportKind].ended(db, row, failure);
        return claimUnheldFiles(db, { tenantId, fileRecordIds: [row.archiveFileRecordId], removing: { ArchiveImport: [id] } });
    });
    if (!claim) return false;
    await releaseClaimedFiles(claim);
    const left = await withTenantDb(tenantId, (db) => db.archiveImport.findFirst({
        where: { id, tenantId, entryPathKey: { not: null } }, select: UNPACKED_OBJECT_SELECT,
    }));
    // One the store does not let go of stays named, and the daily sweep tries again.
    if (left) await dropUnpackedObject(left);
    return true;
}

/** What removing an unpacked object reads of its import's row. */
export const UNPACKED_OBJECT_SELECT = { id: true, tenantId: true, entryPathKey: true, entryStorage: true } as const;

/**
 * Remove the object of an entry that became no record, whole or half written.
 * False when the store refused.
 *
 * Asked only once nobody can record it any more: by the run that holds the
 * import, whose lease shut the earlier ones out, or when the import is over.
 * The row's lock waits for a record that was committing, and an object some
 * record names is never touched, whatever the row says.
 */
export async function dropUnpackedObject({ id, tenantId, entryPathKey, entryStorage }: Pick<ArchiveImport, keyof typeof UNPACKED_OBJECT_SELECT>): Promise<boolean> {
    if (!entryPathKey || !entryStorage) return true;
    try {
        const held = await withTenantDb(tenantId, async (db) => {
            await db.$queryRaw`SELECT "id" FROM "ArchiveImport" WHERE "id" = ${id} AND "tenantId" = ${tenantId} FOR UPDATE`;
            return db.fileRecord.count({ where: { tenantId, pathKey: entryPathKey } });
        });
        if (held === 0) {
            const store = storeNamed(entryStorage);
            await store.delete(entryPathKey);
            await store.dropUnfinishedWrite(entryPathKey);
        }
        await withTenantDb(tenantId, (db) => db.archiveImport.updateMany({
            where: { id, tenantId, entryPathKey }, data: { entryPathKey: null, entryStorage: null },
        }));
        return true;
    } catch (err) {
        logger.warn('An unpacked object could not be removed from the store', { component: 'archive-import', importId: id, code: failureCode(err) });
        return false;
    }
}
