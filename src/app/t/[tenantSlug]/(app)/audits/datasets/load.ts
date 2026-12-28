/**
 * WHO OPENS THE PAGES OF CLIENT DATA (Infleqt Audit 6b), decided on the server
 * before one renders: the usecase refuses whoever may not see them, and every
 * workspace outside the audit edition.
 */
import { getTenantCtx } from '@/app-layer/context';
import { getDatasetAccess } from '@/app-layer/usecases/audit-datasets';
import { ForbiddenError } from '@/lib/errors/types';

/** What the pages offer this person, or null: they may not open them. */
export async function loadDatasetAccess(tenantSlug: string): Promise<{ mayImport: boolean } | null> {
    const ctx = await getTenantCtx({ tenantSlug });
    try {
        return await getDatasetAccess(ctx);
    } catch (err) {
        if (err instanceof ForbiddenError) return null;
        throw err;
    }
}
