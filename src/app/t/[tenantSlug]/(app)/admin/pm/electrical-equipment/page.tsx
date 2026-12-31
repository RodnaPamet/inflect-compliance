/**
 * The PM module's settings → Equipment library (Islestone module A34c; decision
 * 822): the workspace's equipment and its datasheet values. Gated before
 * anything is read: the module gate in the section's layout, then
 * `pm_admin.view` here. Whether the person may change the library is asked here.
 */
import { mayManageEquipmentLibrary } from '@/app-layer/policies/pm/electrical';
import { ElectricalEquipmentSettings } from '@/components/pm/settings/ElectricalEquipmentSettings';
import { gateAdminPage } from '../../_lib/admin-page-gate';

export const dynamic = 'force-dynamic';

export default async function Page({ params }: { params: Promise<{ tenantSlug: string }> }) {
    const gate = await gateAdminPage('/admin/pm/electrical-equipment', params);
    if (!gate.allowed) return gate.forbidden;
    return <ElectricalEquipmentSettings canManage={mayManageEquipmentLibrary(gate.ctx)} back={{ smart: true }} />;
}
