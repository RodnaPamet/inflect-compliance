/**
 * WHO OPENS THE PROFITABILITY PAGES (Infleqt Audit 8a), decided on the server before they
 * render: whoever may open the inventory work, which the usecase refuses to everybody else
 * and to every workspace outside the audit edition.
 */
import { getTenantCtx } from '@/app-layer/context';
import { assertInventoryAccess } from '@/app-layer/usecases/audit-inventory';
import { ForbiddenError } from '@/lib/errors/types';

export async function mayOpenProfitability(tenantSlug: string): Promise<boolean> {
    const ctx = await getTenantCtx({ tenantSlug });
    try {
        await assertInventoryAccess(ctx);
        return true;
    } catch (err) {
        if (err instanceof ForbiddenError) return false;
        throw err;
    }
}
