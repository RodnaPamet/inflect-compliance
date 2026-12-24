/**
 * The PM module's settings → Time tracking (Islestone module A20c; decision
 * 822): whether weeks need approval, who is told of a submitted one, and the
 * billable rates. Gated before anything is read: the module gate in the
 * section's layout, then `pm_admin.view` here. Whether the viewer sees rates is
 * the predicate the usecases assert, asked here.
 */
import { mayManageRates } from '@/app-layer/policies/pm/time';
import { TimeTrackingSettings } from '@/components/pm/settings/TimeTrackingSettings';
import { gateAdminPage } from '../../_lib/admin-page-gate';

export const dynamic = 'force-dynamic';

export default async function Page({ params }: { params: Promise<{ tenantSlug: string }> }) {
    const gate = await gateAdminPage('/admin/pm/time-tracking', params);
    if (!gate.allowed) return gate.forbidden;
    return <TimeTrackingSettings rates={mayManageRates(gate.ctx)} back={{ smart: true }} />;
}
