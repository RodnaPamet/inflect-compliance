/**
 * The PM module's settings → Webhooks (Islestone module A37d; decision 822):
 * the workspace's webhooks. Gated before anything is read: the module gate in
 * the section's layout, then `pm_admin.view` here. Whether the viewer manages
 * them is the predicate the usecases assert, asked here.
 */
import { mayManageWebhooks } from '@/app-layer/policies/pm/webhook';
import { WebhooksSettings } from '@/components/pm/webhooks/WebhooksSettings';
import { gateAdminPage } from '../../_lib/admin-page-gate';

export const dynamic = 'force-dynamic';

export default async function Page({ params }: { params: Promise<{ tenantSlug: string }> }) {
    const gate = await gateAdminPage('/admin/pm/webhooks', params);
    if (!gate.allowed) return gate.forbidden;
    return <WebhooksSettings canManage={mayManageWebhooks(gate.ctx)} back={{ smart: true }} />;
}
