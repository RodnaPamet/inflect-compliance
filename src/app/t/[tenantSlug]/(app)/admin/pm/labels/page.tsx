/**
 * The PM module's settings → Labels (Islestone module A4a; decision 822).
 * Gated before anything is read: the module gate in the section's layout,
 * then `pm_admin.view` here. The writes the page offers are the
 * predicates the usecases assert (`workConfigAffordances`), asked here.
 */
import { workConfigAffordances } from '@/app-layer/policies/pm/work-config';
import { LabelsSettings } from '@/components/pm/settings/LabelsSettings';
import { gateAdminPage } from '../../_lib/admin-page-gate';

export const dynamic = 'force-dynamic';

export default async function Page({ params }: { params: Promise<{ tenantSlug: string }> }) {
    const gate = await gateAdminPage('/admin/pm/labels', params);
    if (!gate.allowed) return gate.forbidden;
    return <LabelsSettings affordances={workConfigAffordances(gate.ctx)} back={{ smart: true }} />;
}
