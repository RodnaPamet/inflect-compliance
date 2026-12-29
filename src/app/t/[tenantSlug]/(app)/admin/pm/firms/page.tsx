/**
 * The PM module's settings → Firms (Islestone module 8.4h): the firms people of the
 * workspace come from. Gated before anything is read: the module gate in the section's
 * layout, then `pm_admin.view` here. Whether the person may change them comes with the list.
 */
import { FirmsSettings } from '@/components/pm/settings/FirmsSettings';
import { gateAdminPage } from '../../_lib/admin-page-gate';

export const dynamic = 'force-dynamic';

export default async function Page({ params }: { params: Promise<{ tenantSlug: string }> }) {
    const gate = await gateAdminPage('/admin/pm/firms', params);
    if (!gate.allowed) return gate.forbidden;
    return <FirmsSettings back={{ smart: true }} />;
}
