/**
 * The PM module's settings → Recipient lists (Islestone module A12g2; decision
 * 822): the workspace's lists. Gated before anything is read: the module gate
 * in the section's layout, then `pm_admin.view` here. Whether the viewer
 * changes them is the predicate the usecases assert, asked here.
 */
import { recipientListAffordances } from '@/app-layer/policies/pm/recipient-list';
import { RecipientListsView } from '@/components/pm/recipient-lists/RecipientListsView';
import { gateAdminPage } from '../../_lib/admin-page-gate';

export const dynamic = 'force-dynamic';

export default async function Page({ params }: { params: Promise<{ tenantSlug: string }> }) {
    const gate = await gateAdminPage('/admin/pm/recipient-lists', params);
    if (!gate.allowed) return gate.forbidden;
    return <RecipientListsView project={null} canManage={recipientListAffordances(gate.ctx).manageWorkspaceLists} back={{ smart: true }} />;
}
