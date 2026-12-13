/**
 * Whether the caller may reach the ERP module right now (Inflect Business
 * P01.2). The module's `access` route answers it, behind the same gate as
 * every other route of the module; the module frame asks it before showing a
 * page the browser restored from a cache, so a withdrawn module's content
 * never reappears. Answers only the module's id, nothing of its data.
 */
import type { RequestContext } from '@/app-layer/types';
import { assertCanRead } from '@/app-layer/policies/common';
import { assertTenantHoldsModule } from '@/lib/modules/tenant-modules';

export function confirmErpAccess(ctx: RequestContext): { module: 'ERP' } {
    assertCanRead(ctx);
    assertTenantHoldsModule(ctx, 'ERP');
    return { module: 'ERP' };
}
