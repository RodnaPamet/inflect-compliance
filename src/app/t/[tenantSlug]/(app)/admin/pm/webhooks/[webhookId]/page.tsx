/**
 * The PM module's settings → a webhook's delivery log (Islestone module A37d;
 * decision 822). Gated before anything is read: the module gate in the
 * section's layout, then `pm_admin.view` here. Whether the viewer reads the log
 * is the predicate the usecases assert, asked here.
 */
import { mayManageWebhooks } from '@/app-layer/policies/pm/webhook';
import { WebhookDeliveryLog } from '@/components/pm/webhooks/WebhookDeliveryLog';
import { gateAdminPage } from '../../../_lib/admin-page-gate';

export const dynamic = 'force-dynamic';

export default async function Page({ params }: { params: Promise<{ tenantSlug: string; webhookId: string }> }) {
    const gate = await gateAdminPage('/admin/pm/webhooks/[webhookId]', params);
    if (!gate.allowed) return gate.forbidden;
    const { webhookId } = await params;
    return <WebhookDeliveryLog webhookId={webhookId} canManage={mayManageWebhooks(gate.ctx)} back={{ smart: true }} />;
}
