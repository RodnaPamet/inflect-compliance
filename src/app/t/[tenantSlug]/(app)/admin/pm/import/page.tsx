/**
 * The PM module's settings → Import (Islestone module A39b; decision 822): the
 * workspace's imports. Gated before anything is read: the module gate in the
 * section's layout, then `pm_admin.view` here. Whether the person may import and
 * whether the deployment opens imports, Jira's (A39e) and Linear's (A40b) are asked here.
 */
import { mayImport } from '@/app-layer/policies/pm/import';
import { ImportSettings } from '@/components/pm/import/ImportSettings';
import { isPmImportsOpen, isPmJiraImportOpen, isPmLinearImportOpen } from '@/lib/pm/import/switch';
import { gateAdminPage } from '../../_lib/admin-page-gate';

export const dynamic = 'force-dynamic';

export default async function Page({ params }: { params: Promise<{ tenantSlug: string }> }) {
    const gate = await gateAdminPage('/admin/pm/import', params);
    if (!gate.allowed) return gate.forbidden;
    return <ImportSettings canImport={mayImport(gate.ctx)} open={isPmImportsOpen()} jiraOpen={isPmJiraImportOpen()} linearOpen={isPmLinearImportOpen()} back={{ smart: true }} />;
}
