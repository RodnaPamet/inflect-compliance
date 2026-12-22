import { NotificationPreferencesView } from '@/components/pm/inbox/NotificationPreferencesView';
import { notificationPreferencesPageContext } from '@/lib/pm/server/inbox-pages.server';

export const dynamic = 'force-dynamic';

/**
 * The person's own notification preferences in the PM module (Islestone module
 * A12e; Islestone's `/inbox/preferences`, sub-phase 2.7c). The last segment is
 * not `preferences`: a module's own admin and settings pages live in the admin
 * console, and the guard that says so reads the segment.
 *
 * Under them, the person's own calendar connections (A18c), where the deployment
 * opened calendar sync; `?calendar=` is what connecting one ended with. Then the
 * way to their linked accounts (A38d), where it opened Slack.
 */
export default async function PmNotificationPreferencesPage({
    params,
    searchParams,
}: {
    params: Promise<{ tenantSlug: string }>;
    searchParams: Promise<{ calendar?: string | string[] }>;
}) {
    const { tenantSlug } = await params;
    const { calendar } = await searchParams;
    const { preferences, calendarSync, linkedAccounts } = await notificationPreferencesPageContext(tenantSlug);
    return <NotificationPreferencesView initial={preferences} calendarSync={calendarSync ? { outcome: typeof calendar === 'string' ? calendar : null } : null} linkedAccounts={linkedAccounts} back={{ smart: true }} />;
}
