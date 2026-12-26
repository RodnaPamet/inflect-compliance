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
import { ARCHIVE_IMPORT_RULES } from './archive-import-rules';
import { claimUnheldFiles, releaseClaimedFiles } from './stored-file-release';
import { storeNamed } from './stored-upload-store';

/**
 * End an import that has not ended yet; false when it had. The archive goes
 * with it, unless something else came to hold the same stored file.
 */
export async function endImport({ id, tenantId }: Pick<ArchiveImport, 'id' | 'tenantId'>, failure: ArchiveImportFailure | null): Promise<boolean> {
    const claim = await withTenantDb(tenantId, async (db) => {
        const row = await db.archiveImport.findFirst({ where: { id, tenantId, endedAt: null } });
        const { count } = await db.archiveImport.updateMany({
            where: { id, tenantId, endedAt: null },
            data: { status: failure ? 'FAILED' : 'DONE', failureCode: failure, endedAt: new Date(), workingUntil: null, archiveFileRecordId: null },
        });
        if (!row || count === 0) return null;
        await ARCHIVE_IMPORT_RULES[row.importKind as ArchiveImportKind].ended(db, row, failure);
        return claimUnheldFiles(db, { tenantId, fileRecordIds: [row.archiveFileRecordId], removing: { ArchiveImport: [id] } });
    });
    if (!claim) return false;
    await releaseClaimedFiles(claim);
    const left = await withTenantDb(tenantId, (db) => db.archiveImport.findFirst({ where: { id, tenantId, entryPathKey: { not: null } } }));
    // One the store does not let go of stays named, and the daily sweep tries again.
    if (left) await dropUnpackedObject(left);
    return true;
}

/**
 * Remove the object of an entry that became no record, whole or half written.
 * One that is a record's file is never named here: recording it takes the name
 * off the row in the same commit. False when the store refused.
 */
export async function dropUnpackedObject({ id, tenantId, entryPathKey, entryStorage }: Pick<ArchiveImport, 'id' | 'tenantId' | 'entryPathKey' | 'entryStorage'>): Promise<boolean> {
    if (!entryPathKey || !entryStorage) return true;
    try {
        const store = storeNamed(entryStorage);
        await store.delete(entryPathKey);
        await store.dropUnfinishedWrite(entryPathKey);
        await withTenantDb(tenantId, (db) => db.archiveImport.updateMany({
            where: { id, tenantId, entryPathKey }, data: { entryPathKey: null, entryStorage: null },
        }));
        return true;
    } catch (err) {
        logger.warn('An unpacked object could not be removed from the store', { component: 'archive-import', importId: id, code: failureCode(err) });
        return false;
    }
}
