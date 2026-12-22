/**
 * What the PM module's notification pages read on the server (Islestone module
 * A12e): the request context (`getTenantCtx`: membership, the workspace MFA
 * gate and the module gate the API asks) and the person's own rows. Anybody
 * without a role in the module gets a 404.
 */
import { getTenantCtx } from '@/app-layer/context';
import { getMyPmNotificationPreferences } from '@/app-layer/usecases/pm/notification-preferences';
import type { PreferencesData } from '@/lib/modules/pm/notification-preferences';

import { orNotFound } from './work-item-pages.server';

export async function notificationPreferencesPageContext(tenantSlug: string): Promise<{ preferences: PreferencesData }> {
    return orNotFound(async () => ({ preferences: await getMyPmNotificationPreferences(await getTenantCtx({ tenantSlug })) }));
}
