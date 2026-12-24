/**
 * The files of a purged workspace (Islestone module A31a), as Platform's tenant
 * purge runs it. Islestone deletes a workspace by its own request and drains the
 * removal queue with the job every workspace shares; here the sweep visits live
 * workspaces only, so the purge itself has to delete the bytes:
 *
 *   - before its rows go, the staged chunks of the uploads they name, and the
 *     CSV files its imports have not read yet (A39a);
 *   - after, the objects the trigger queued as each stored file was deleted,
 *     then those queue rows. One the store refuses keeps its row, and the next
 *     purge run tries it again.
 *
 * Read and written as the purge is, in the global context: the workspace is
 * gone from every tenant client by now, and each query names its id.
 */
import { FILE_REMOVAL_PAGE, FileRepository } from '@/app-layer/repositories/pm/FileRepository';
import { WorkImportRepository } from '@/app-layer/repositories/pm/ImportRepository';
import type { TenantPurgeHook } from '@/app-layer/usecases/tenant-purge-hooks';
import { runInGlobalContext } from '@/lib/db-context';

import { deleteQueuedObjects } from './file-sweep';
import { removeStagedUpload } from './file-upload';
import { deleteCsvFile } from './import-csv-source';

/** Imports of one workspace still waiting for their dry run, at most: each is a file a person uploaded within 30 days. */
const WAITING_FILES = 10_000;

export const pmTenantPurgeHook: TenantPurgeHook = {
    drains: ['pm.StoredFileRemoval'],

    async beforePurge(tenantId) {
        const uploads = await runInGlobalContext((db) => FileRepository.uploadIdsOfWorkspace(db, tenantId));
        for (const id of uploads) await removeStagedUpload(id);
        const files = await runInGlobalContext((db) => WorkImportRepository.waitingFileIds(db, { tenantId }, WAITING_FILES));
        for (const id of files) await deleteCsvFile(id);
    },

    async afterPurge(tenantId) {
        for (;;) {
            // guardrail-allow: n+1 — a batched drain: each pass is one bounded read, its objects and one delete.
            const rows = await runInGlobalContext((db) => FileRepository.removalPage(db, tenantId));
            const done = await deleteQueuedObjects(tenantId, rows);
            if (done.length > 0) await runInGlobalContext((db) => FileRepository.deleteRemovals(db, tenantId, done));
            if (done.length < rows.length || rows.length < FILE_REMOVAL_PAGE) return;
        }
    },
};
