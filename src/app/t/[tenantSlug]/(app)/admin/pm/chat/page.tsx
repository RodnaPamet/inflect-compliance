/**
 * The PM module's settings → Chat (Islestone module A38d; decision 822): the
 * workspace's Slack workspaces. Gated before anything is read: the module gate in
 * the section's layout, then `pm_admin.view` here. Whether the viewer manages
 * them is the predicate the usecases assert, asked here, beside the deployment's
 * switch. `?slack=` is how an install ended (`/api/pm-chat/slack/callback`).
 */
import { mayManageChatConnections } from '@/app-layer/policies/pm/chat';
import { ChatSettings } from '@/components/pm/chat/ChatSettings';
import { isPmSlackAvailable } from '@/lib/pm/chat/switch';
import { gateAdminPage } from '../../_lib/admin-page-gate';

export const dynamic = 'force-dynamic';

export default async function Page({ params, searchParams }: { params: Promise<{ tenantSlug: string }>; searchParams: Promise<{ slack?: string | string[] }> }) {
    const gate = await gateAdminPage('/admin/pm/chat', params);
    if (!gate.allowed) return gate.forbidden;
    const { slack } = await searchParams;
    return <ChatSettings canManage={mayManageChatConnections(gate.ctx)} open={isPmSlackAvailable()} outcome={typeof slack === 'string' ? slack : null} back={{ smart: true }} />;
}
