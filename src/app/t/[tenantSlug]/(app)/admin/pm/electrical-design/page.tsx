/**
 * The PM module's settings → Electrical design (Islestone module A34e; decision
 * 822): whether the workspace is offered electrical design canvases. Gated before
 * anything is read: the module gate in the section's layout, then `pm_admin.view`
 * here. Whether the person may change the setting is asked here.
 */
import { mayManageElectricalDesignSettings } from '@/app-layer/policies/pm/electrical';
import { ElectricalDesignSettings } from '@/components/pm/settings/ElectricalDesignSettings';
import { gateAdminPage } from '../../_lib/admin-page-gate';

export const dynamic = 'force-dynamic';

export default async function Page({ params }: { params: Promise<{ tenantSlug: string }> }) {
    const gate = await gateAdminPage('/admin/pm/electrical-design', params);
    if (!gate.allowed) return gate.forbidden;
    return <ElectricalDesignSettings canManage={mayManageElectricalDesignSettings(gate.ctx)} back={{ smart: true }} />;
}
