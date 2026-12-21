/**
 * The PM module's settings → Working calendars (Islestone module A14c; decision 822).
 * Gated before anything is read: the module gate in the section's layout,
 * then `pm_admin.view` here. The writes the page offers are the
 * predicates the usecases assert (`workConfigAffordances`), asked here.
 */
import { workConfigAffordances } from '@/app-layer/policies/pm/work-config';
import { WorkingCalendarsSettings } from '@/components/pm/settings/WorkingCalendarSettings';
import { gateAdminPage } from '../../_lib/admin-page-gate';

export const dynamic = 'force-dynamic';

export default async function Page({ params }: { params: Promise<{ tenantSlug: string }> }) {
    const gate = await gateAdminPage('/admin/pm/working-calendars', params);
    if (!gate.allowed) return gate.forbidden;
    return <WorkingCalendarsSettings affordances={workConfigAffordances(gate.ctx)} back={{ smart: true }} />;
}
