import { ChatAccounts } from '@/components/pm/chat/ChatAccounts';
import { linkedAccountsPageContext } from '@/lib/pm/server/inbox-pages.server';

export const dynamic = 'force-dynamic';

/**
 * The person's own linked accounts in the PM module (Islestone module A38d;
 * Islestone's `/account/chat`, sub-phase 5.4a): their Slack users in the Slack
 * workspaces this workspace connected. `?slack=` is how signing in with Slack
 * ended (`/api/pm-chat/slack/identity-callback`).
 */
export default async function PmLinkedAccountsPage({
    params,
    searchParams,
}: {
    params: Promise<{ tenantSlug: string }>;
    searchParams: Promise<{ slack?: string | string[] }>;
}) {
    const { tenantSlug } = await params;
    const { slack } = await searchParams;
    const { open } = await linkedAccountsPageContext(tenantSlug);
    return <ChatAccounts open={open} outcome={typeof slack === 'string' ? slack : null} back={{ smart: true }} />;
}
