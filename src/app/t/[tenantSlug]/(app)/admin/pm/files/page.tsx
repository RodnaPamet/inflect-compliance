/**
 * The PM module's settings → Files (Islestone module A31c; decision 822): the
 * storage used, the two limits and the workspace's switch. Gated before
 * anything is read: the module gate in the section's layout, then
 * `pm_admin.view` here. Whether the person may change them and whether the
 * deployment opened attachments are asked here.
 */
import { mayManageFileSettings } from '@/app-layer/policies/pm/file';
import { FileSettings } from '@/components/pm/settings/FileSettings';
import { isPmFilesOpen } from '@/lib/pm/files/config';
import { gateAdminPage } from '../../_lib/admin-page-gate';

export const dynamic = 'force-dynamic';

export default async function Page({ params }: { params: Promise<{ tenantSlug: string }> }) {
    const gate = await gateAdminPage('/admin/pm/files', params);
    if (!gate.allowed) return gate.forbidden;
    return <FileSettings canManage={mayManageFileSettings(gate.ctx)} open={isPmFilesOpen()} back={{ smart: true }} />;
}
