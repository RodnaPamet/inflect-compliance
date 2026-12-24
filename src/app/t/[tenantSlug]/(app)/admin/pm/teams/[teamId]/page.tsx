/**
 * The PM module's settings → a team's workflow (Islestone module A4a; decision 822).
 * Gated before anything is read: the module gate in the section's layout,
 * then `pm_admin.view` here. The writes the page offers are the
 * predicates the usecases assert (`workConfigAffordances`), asked here.
 */
import { workConfigAffordances } from '@/app-layer/policies/pm/work-config';
import { WorkflowStatesSettings } from '@/components/pm/settings/WorkflowStatesSettings';
import { gateAdminPage } from '../../../_lib/admin-page-gate';

export const dynamic = 'force-dynamic';

export default async function Page({ params }: { params: Promise<{ tenantSlug: string; teamId: string }> }) {
    const gate = await gateAdminPage('/admin/pm/teams/[teamId]', params);
    if (!gate.allowed) return gate.forbidden;
    const { teamId } = await params;
    return <WorkflowStatesSettings teamId={teamId} affordances={workConfigAffordances(gate.ctx)} back={{ smart: true }} />;
}
