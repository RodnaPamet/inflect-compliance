/**
 * The PM module's settings → Export everything (Islestone module 8.3a). Gated before
 * anything is read: the module gate in the section's layout, then `pm.export` here,
 * which only the module's Owners hold. Whether the deployment lets exports out is
 * asked here.
 */
import { WorkspaceExport } from '@/components/pm/settings/WorkspaceExport';
import { isWorkspaceExportOpen } from '@/lib/pm/export/switch';
import { gateAdminPage } from '../../_lib/admin-page-gate';

export const dynamic = 'force-dynamic';

export default async function Page({ params }: { params: Promise<{ tenantSlug: string }> }) {
    const gate = await gateAdminPage('/admin/pm/export', params);
    if (!gate.allowed) return gate.forbidden;
    return <WorkspaceExport open={isWorkspaceExportOpen()} back={{ smart: true }} />;
}
