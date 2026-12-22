/**
 * What the PM module's notification pages read on the server (Islestone module
 * A12e, A12f): the request context (`getTenantCtx`: membership, the workspace MFA
 * gate and the module gate the API asks) and the person's own rows. Anybody
 * without a role in the module gets a 404.
 */
import { getTenantCtx } from '@/app-layer/context';
import { getMyPmNotificationPreferences } from '@/app-layer/usecases/pm/notification-preferences';
import { assertPm } from '@/app-layer/usecases/pm/policy';
import { isPreferenceType, type PreferenceType, type PreferencesData } from '@/lib/modules/pm/notification-preferences';

import { orNotFound } from './work-item-pages.server';

export async function notificationPreferencesPageContext(tenantSlug: string): Promise<{ preferences: PreferencesData }> {
    return orNotFound(async () => ({ preferences: await getMyPmNotificationPreferences(await getTenantCtx({ tenantSlug })) }));
}

/** The Inbox: the kind its address names, or none. Its rows are read by the browser. */
export async function inboxPageContext(tenantSlug: string, type: string | string[] | undefined): Promise<{ initialType: PreferenceType | null }> {
    return orNotFound(async () => {
        await assertPm(await getTenantCtx({ tenantSlug }), ['pm', 'view'], 'Notification');
        return { initialType: typeof type === 'string' && isPreferenceType(type) ? type : null };
    });
}
