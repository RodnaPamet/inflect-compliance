/**
 * What the object store holds for an upload in pieces, letting it go, and
 * asking for a sealed one to be finished.
 *
 * @module app-layer/services/stored-upload-store
 */
import type { StoredUpload } from '@prisma/client';
import { withTenantDb } from '@/lib/db-context';
import { failureCode } from '@/lib/errors/failure-code';
import { logger } from '@/lib/observability/logger';
import { deleteStoredObject, getProviderByName, type StorageProviderType } from '@/lib/storage';
import { enqueue } from '../jobs/queue';

/** What letting go of an upload's bytes reads of its row. */
export const UPLOAD_BYTES_SELECT = { id: true, tenantId: true, pathKey: true, storageProvider: true, storeUploadRef: true } as const;
export type UploadBytes = Pick<StoredUpload, keyof typeof UPLOAD_BYTES_SELECT>;

/** The store that took the pieces, whatever store new files go to today. */
export function storeNamed(storageProvider: StoredUpload['storageProvider']) {
    return getProviderByName(storageProvider as StorageProviderType);
}

/**
 * Delete whatever an ended upload left at the store, and say so on its row.
 * Bytes a record names are never touched. False when the store refused: the
 * row then keeps `storeClearedAt` empty and the daily sweep tries again.
 */
export async function clearUploadBytes(upload: UploadBytes): Promise<boolean> {
    try {
        const held = await withTenantDb(upload.tenantId, (db) =>
            db.fileRecord.count({ where: { tenantId: upload.tenantId, pathKey: upload.pathKey } }));
        if (held === 0) {
            if (upload.storeUploadRef) await storeNamed(upload.storageProvider).dropParts({ pathKey: upload.pathKey, ref: upload.storeUploadRef });
            // From every store: a joined file may have been copied to the bucket meanwhile.
            await deleteStoredObject(upload.pathKey, upload.storageProvider as StorageProviderType);
        }
        await withTenantDb(upload.tenantId, (db) => db.storedUpload.updateMany({
            where: { id: upload.id, tenantId: upload.tenantId, endedAt: { not: null }, storeClearedAt: null },
            data: { storeClearedAt: new Date() },
        }));
        return true;
    } catch (err) {
        logger.warn('An ended upload could not be removed from the store; the daily sweep tries again', {
            component: 'stored-upload', uploadId: upload.id, code: failureCode(err),
        });
        return false;
    }
}

/** The upload's own job, so a second ask while one waits or runs adds none. */
export function finishJobId(uploadId: string): string {
    return `stored-upload-finish-${uploadId}`;
}

/**
 * Queue the finishing job, one at a time per upload. A queue that cannot be
 * reached loses nothing: the upload is sealed, and the next look at it, or the
 * daily sweep, asks again.
 */
export async function askToFinish(upload: Pick<StoredUpload, 'id' | 'tenantId'>): Promise<void> {
    try {
        await enqueue('stored-upload-finish', { tenantId: upload.tenantId, uploadId: upload.id }, { jobId: finishJobId(upload.id) });
    } catch (err) {
        logger.warn('A received upload could not be queued for finishing', {
            component: 'stored-upload', uploadId: upload.id, code: failureCode(err),
        });
    }
}
