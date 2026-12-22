/**
 * The PM module's settings → Workload (Islestone module A21c; decision 822):
 * the default weekly hours, each member's capacity with its changes, and any
 * member's time off with its types. Gated before anything is read: the module
 * gate in the section's layout, then `pm_admin.view` here. The writes the page
 * offers are the predicates the usecases assert (`workloadAffordances`), asked
 * here.
 */
import { workloadAffordances } from '@/app-layer/policies/pm/workload';
import { getWorkloadToday } from '@/app-layer/usecases/pm/workload';
import { WorkloadSettings } from '@/components/pm/settings/WorkloadSettings';
import { orNotFound } from '@/lib/pm/server/work-item-pages.server';
import { gateAdminPage } from '../../_lib/admin-page-gate';

export const dynamic = 'force-dynamic';

export default async function Page({ params }: { params: Promise<{ tenantSlug: string }> }) {
    const gate = await gateAdminPage('/admin/pm/workload', params);
    if (!gate.allowed) return gate.forbidden;
    const today = await orNotFound(() => getWorkloadToday(gate.ctx));
    return <WorkloadSettings affordances={workloadAffordances(gate.ctx)} today={today} back={{ smart: true }} />;
}
