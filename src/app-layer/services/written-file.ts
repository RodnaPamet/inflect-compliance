/**
 * Bytes an upload has stored before any record names them.
 *
 * The bytes reach the object store first, and the transaction that records them
 * comes after. Deleting a file that already has a record is
 * `stored-file-release`'s work.
 *
 * @module app-layer/services/written-file
 */
import type { RequestContext } from '../types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import type { StorageProvider } from '@/lib/storage/types';

/** Bytes this call has just stored, under a key nobody else has been given. */
export interface WrittenFile {
    readonly storage: Pick<StorageProvider, 'delete'>;
    readonly pathKey: string;
}

/** A file whose bytes are stored and hashed, and which no record names yet. */
export interface StoredBytes {
    readonly pathKey: string;
    readonly originalName: string;
    readonly mimeType: string;
    readonly sizeBytes: number;
    readonly sha256: string;
    readonly storageProvider: string;
}

/**
 * Run the transaction that decides about bytes the caller has just stored, and
 * drop them when its work throws: nothing was committed, so no row names them.
 * Once the work has run to its end the commit is on its way, and a failure then
 * does not say whether the row exists, so the bytes stay for the workspace's
 * purge.
 */
export async function runWithWrittenFile<T>(ctx: RequestContext, file: WrittenFile, work: (db: PrismaTx) => Promise<T>): Promise<T> {
    let workDone = false;
    try {
        return await runInTenantContext(ctx, async (db) => {
            const result = await work(db);
            workDone = true;
            return result;
        });
    } catch (err) {
        if (!workDone) {
            // Best-effort: a failed delete leaves the bytes where they were.
            try { await file.storage.delete(file.pathKey); } catch { /* the refusal is what the caller must see */ }
        }
        throw err;
    }
}
