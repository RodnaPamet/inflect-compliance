import { NotificationPreferencesView } from '@/components/pm/inbox/NotificationPreferencesView';
import { notificationPreferencesPageContext } from '@/lib/pm/server/inbox-pages.server';

export const dynamic = 'force-dynamic';

/**
 * The person's own notification preferences in the PM module (Islestone module
 * A12e; Islestone's `/inbox/preferences`, sub-phase 2.7c). The last segment is
 * not `preferences`: a module's own admin and settings pages live in the admin
 * console, and the guard that says so reads the segment.
 */
export default async function PmNotificationPreferencesPage({ params }: { params: Promise<{ tenantSlug: string }> }) {
    const { tenantSlug } = await params;
    const { preferences } = await notificationPreferencesPageContext(tenantSlug);
    return <NotificationPreferencesView initial={preferences} back={{ smart: true }} />;
}
