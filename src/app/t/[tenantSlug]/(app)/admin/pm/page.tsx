/**
 * The PM module's settings landing page (Islestone module A4a; decision 822).
 * Gated before anything is read: the module gate in the section's layout,
 * then `pm_admin.view` here. The writes the page offers are the
 * predicates the usecases assert (`workConfigAffordances`), asked here.
 */
import { mayExportWorkspace } from '@/app-layer/policies/pm/export';
import { workConfigAffordances } from '@/app-layer/policies/pm/work-config';
import { SettingsOverview } from '@/components/pm/settings/SettingsOverview';
import { gateAdminPage } from '../_lib/admin-page-gate';

export const dynamic = 'force-dynamic';

export default async function Page({ params }: { params: Promise<{ tenantSlug: string }> }) {
    const gate = await gateAdminPage('/admin/pm', params);
    if (!gate.allowed) return gate.forbidden;
    return <SettingsOverview affordances={workConfigAffordances(gate.ctx)} canExport={mayExportWorkspace(gate.ctx)} back={{ smart: true }} />;
}
