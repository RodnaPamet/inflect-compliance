/**
 * WHO OPENS THE INVENTORY PAGE (Infleqt Audit 7a), decided on the server before it
 * renders: the usecase refuses whoever may not see it, and every workspace outside
 * the audit edition.
 */
import { getTenantCtx } from '@/app-layer/context';
import { assertInventoryAccess } from '@/app-layer/usecases/audit-inventory';
import { ForbiddenError } from '@/lib/errors/types';

export async function mayOpenInventory(tenantSlug: string): Promise<boolean> {
    const ctx = await getTenantCtx({ tenantSlug });
    try {
        await assertInventoryAccess(ctx);
        return true;
    } catch (err) {
        if (err instanceof ForbiddenError) return false;
        throw err;
    }
}
