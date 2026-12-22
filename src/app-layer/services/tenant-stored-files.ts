/**
 * Delete every stored object of a tenant whose rows have been purged.
 *
 * By PREFIX, not by record: every object a tenant owns is written under
 * `tenants/<tenantId>/` (`buildTenantObjectKey`), and several kinds have no
 * `FileRecord` at all (generated exports, report runs, import snapshots). The
 * rows that named the others are gone by the time this runs. A person's avatar
 * is under `avatars/<userId>` and stays theirs.
 *
 * The caller runs it AFTER its transaction commits, so a purge that rolls back
 * deletes no file, and never inside one, so no lock waits on the network. It
 * never throws: what it could not delete is counted and logged, and the next
 * daily run asks again, because the tombstone is selected again every day and
 * the prefix needs no row to be known.
 *
 * Workspaces purged BEFORE this existed kept their files, and a deleted file does
 * not come back, so the sweep does not reach back to them by itself: see
 * `STORED_FILES_PURGED_FROM`.
 *
 * @module app-layer/services/tenant-stored-files
 */
import { getProviderByName, storageProvidersInReach, tenantObjectPrefix } from '@/lib/storage/index';
import type { PrefixDeleteResult } from '@/lib/storage/types';
import { logger } from '@/lib/observability/logger';

/**
 * The first day whose purges take the stored files too.
 *
 * Every tombstone is selected every day, those of workspaces purged long ago
 * included, so without a start date the first run after the deploy would delete
 * the files all of them left behind, before anybody had seen the list. A
 * workspace whose purge fell due earlier keeps its files and is named in the log
 * each day. Moving this date back is what deletes them: a reviewed change, once
 * somebody has decided it.
 */
export const STORED_FILES_PURGED_FROM = new Date('2026-12-26T00:00:00Z');

/** Whether a workspace deleted then, and purged after `graceDays`, takes its files with it. */
export function purgeTakesStoredFiles(deletedAt: Date | null, graceDays: number): boolean {
    if (!deletedAt) return true;
    return deletedAt.getTime() + graceDays * 86_400_000 >= STORED_FILES_PURGED_FROM.getTime();
}

export async function deleteTenantStoredFiles(tenantId: string): Promise<PrefixDeleteResult> {
    const total: PrefixDeleteResult = { deleted: 0, failed: 0 };
    for (const name of storageProvidersInReach()) {
        try {
            const result = await getProviderByName(name).deletePrefix(tenantObjectPrefix(tenantId));
            total.deleted += result.deleted;
            total.failed += result.failed;
            if (result.failed > 0) {
                logger.error('tenant purge: stored files remain and will be tried again', {
                    component: 'tenant-stored-files', tenantId, provider: name, ...result,
                });
            }
        } catch (err) {
            total.failed += 1;
            logger.error('tenant purge: stored files could not be deleted and will be tried again', {
                component: 'tenant-stored-files', tenantId, provider: name,
                err: err instanceof Error ? err : new Error(String(err)),
            });
        }
    }
    return total;
}
