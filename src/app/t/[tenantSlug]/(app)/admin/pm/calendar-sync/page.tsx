/**
 * The PM module's settings → Calendar sync (Islestone module A18c; decision
 * 822): the workspace's switch. Gated before anything is read: the module gate
 * in the section's layout, then `pm_admin.view` here. Whether the person may
 * change it (`pm_integrations.manage`), whether the deployment opened it and
 * whether they may open Admin → Integrations, where Microsoft 365 is
 * authorised, are asked here.
 */
import { mayManageCalendarSync } from '@/app-layer/policies/pm/calendar-sync';
import { CalendarSyncSettings } from '@/components/pm/settings/CalendarSyncSettings';
import { isPmCalendarSyncOpen } from '@/lib/pm/calendar-sync/switch';
import { gateAdminPage } from '../../_lib/admin-page-gate';
import { admitsAdminPage } from '../../_lib/admin-page-requirements';

export const dynamic = 'force-dynamic';

export default async function Page({ params }: { params: Promise<{ tenantSlug: string }> }) {
    const gate = await gateAdminPage('/admin/pm/calendar-sync', params);
    if (!gate.allowed) return gate.forbidden;
    return (
        <CalendarSyncSettings
            canManage={mayManageCalendarSync(gate.ctx)}
            open={isPmCalendarSyncOpen()}
            integrations={admitsAdminPage(gate.ctx, { keys: ['admin.view'] })}
            back={{ smart: true }}
        />
    );
}
