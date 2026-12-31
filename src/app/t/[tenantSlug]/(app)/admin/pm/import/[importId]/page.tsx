/**
 * One import of the PM module (Islestone module A39b; decision 822). Gated
 * before anything is read: the module gate in the section's layout, then
 * `pm_admin.view` here; the import itself is read under `pm_admin.manage`, as
 * its route asks. Whether the deployment opens imports is asked here.
 */
import { ImportView } from '@/components/pm/import/ImportView';
import { isPmImportsOpen } from '@/lib/pm/import/switch';
import { gateAdminPage } from '../../../_lib/admin-page-gate';

export const dynamic = 'force-dynamic';

export default async function Page({ params }: { params: Promise<{ tenantSlug: string; importId: string }> }) {
    const gate = await gateAdminPage('/admin/pm/import/[importId]', params);
    if (!gate.allowed) return gate.forbidden;
    return <ImportView importId={(await params).importId} open={isPmImportsOpen()} back={{ smart: true }} />;
}
