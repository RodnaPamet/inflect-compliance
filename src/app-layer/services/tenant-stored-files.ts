/**
 * Delete every stored object of a tenant whose rows have been purged.
 *
 * By PREFIX, not by record: every object a tenant owns is written under
 * `tenants/<tenantId>/` (`buildTenantObjectKey`), and several kinds have no
 * `FileRecord` at all (generated exports, report runs, import snapshots). The
 * rows that named the others are gone by the time this runs. A person's avatar
 * is under `avatars/<userId>` and stays theirs. The originals of the supplier
 * bills in an ERP book are under `statutory/<tenantId>/`
 * (`buildStatutoryObjectKey`) and stay with the retained books.
 *
 * The caller runs it AFTER its transaction commits, so a purge that rolls back
 * deletes no file, and never inside one, so no lock waits on the network. It
 * never throws: what it could not delete is counted and logged, and the next
 * daily run asks again, because the tombstone is selected again every day and
 * the prefix needs no row to be known.
 *
 * That same selection reaches the workspaces purged before this existed, whose
 * files were left behind: the first run deletes those too (owner decision,
 * 2026-12-22).
 *
 * @module app-layer/services/tenant-stored-files
 */
import { getProviderByName, storageProvidersInReach, tenantObjectPrefix } from '@/lib/storage/index';
import type { PrefixDeleteResult } from '@/lib/storage/types';
import { logger } from '@/lib/observability/logger';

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
