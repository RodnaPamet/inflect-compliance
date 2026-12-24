/**
 * The PM module's settings → Intake (Islestone module A8; decision 822).
 * Gated before anything is read: the module gate in the section's layout,
 * then `pm_admin.view` here. The writes the page offers are the predicates
 * the usecases assert (`intakeAffordances`), asked here.
 */
import { intakeAffordances } from '@/app-layer/policies/pm/intake';
import { IntakeSettings } from '@/components/pm/settings/IntakeSettings';
import { gateAdminPage } from '../../_lib/admin-page-gate';

export const dynamic = 'force-dynamic';

export default async function Page({ params }: { params: Promise<{ tenantSlug: string }> }) {
    const gate = await gateAdminPage('/admin/pm/intake', params);
    if (!gate.allowed) return gate.forbidden;
    return <IntakeSettings affordances={intakeAffordances(gate.ctx)} back={{ smart: true }} />;
}
