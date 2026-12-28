/**
 * What the PM module's notification pages read on the server (Islestone module
 * A12e, A12f, A38d): the request context (`getTenantCtx`: membership, the workspace MFA
 * gate and the module gate the API asks) and the person's own rows. Anybody
 * without a role in the module gets a 404.
 */
import { getTenantCtx } from '@/app-layer/context';
import { mayConnectCalendar } from '@/app-layer/policies/pm/calendar-sync';
import { assertCanLinkChatAccount, mayLinkChatAccount } from '@/app-layer/policies/pm/chat';
import { getMyPmNotificationPreferences } from '@/app-layer/usecases/pm/notification-preferences';
import { assertPm } from '@/app-layer/usecases/pm/policy';
import { isPmCalendarSyncOpen } from '@/lib/pm/calendar-sync/switch';
import { isPmSlackAvailable } from '@/lib/pm/chat/switch';
import { isPreferenceType, type PreferenceType, type PreferencesData } from '@/lib/modules/pm/notification-preferences';

import { orNotFound } from './work-item-pages.server';

/**
 * The preferences, and whether the person may connect a calendar (A18c) or link
 * a Slack account (A38d) of their own: the deployment's switch, then
 * `pm_work_items.view`.
 */
export async function notificationPreferencesPageContext(tenantSlug: string): Promise<{ preferences: PreferencesData; calendarSync: boolean; linkedAccounts: boolean }> {
    return orNotFound(async () => {
        const ctx = await getTenantCtx({ tenantSlug });
        const preferences = await getMyPmNotificationPreferences(ctx);
        // A guest connects nothing of theirs to the workspace: those routes are not on their list (8.4g).
        if (ctx.projectGuest) return { preferences, calendarSync: false, linkedAccounts: false };
        return { preferences, calendarSync: isPmCalendarSyncOpen() && mayConnectCalendar(ctx), linkedAccounts: isPmSlackAvailable() && mayLinkChatAccount(ctx) };
    });
}

/** The person's linked accounts (A38d): `pm_work_items.view`, for oneself, and whether the deployment opened Slack. Its rows are read by the browser. */
export async function linkedAccountsPageContext(tenantSlug: string): Promise<{ open: boolean }> {
    return orNotFound(async () => {
        await assertCanLinkChatAccount(await getTenantCtx({ tenantSlug }));
        return { open: isPmSlackAvailable() };
    });
}

/** The Inbox: the kind its address names, or none. Its rows are read by the browser. */
export async function inboxPageContext(tenantSlug: string, type: string | string[] | undefined): Promise<{ initialType: PreferenceType | null }> {
    return orNotFound(async () => {
        await assertPm(await getTenantCtx({ tenantSlug }), ['pm', 'view'], 'Notification');
        return { initialType: typeof type === 'string' && isPreferenceType(type) ? type : null };
    });
}
