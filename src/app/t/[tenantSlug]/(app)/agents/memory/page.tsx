import { getTranslations } from 'next-intl/server';

import { getTenantCtx } from '@/app-layer/context';
import { listAgentsWithMemories } from '@/app-layer/usecases/agent-memory';
import { oversightReadsFor } from '@/app-layer/usecases/agent-oversight-settings';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { mayReadAgentActivity } from '@/lib/permissions';
import { MemoryClient } from './MemoryClient';

export const dynamic = 'force-dynamic';

/**
 * THE MEMORY PAGE (agent memory, Step 9; `docs/agent-memory-design.md`, D-MEM-4).
 *
 * What each registered agent remembers between runs. The index (which agents
 * hold memories, and how many) is read here, through the usecase, because it
 * carries counts only. One agent's memories are read by the sheet through
 * `GET …/admin/agents/:agentId/memories`, which audits every read
 * (`AGENT_MEMORIES_READ`, ids and a count): the text can name people.
 *
 * The page asks what its routes ask: `agent_memory.view` to open, and the
 * delete controls only for `agent_memory.manage`. No editing (D-MEM-4).
 */
export default async function AgentMemoryPage({ params }: { params: Promise<{ tenantSlug: string }> }) {
    const { tenantSlug } = await params;
    const ctx = await getTenantCtx({ tenantSlug });

    if (ctx.appPermissions.agent_memory?.view !== true) {
        const t = await getTranslations('agents');
        return <ForbiddenPage title={t('memory.forbiddenTitle')} message={t('memory.forbiddenMessage')} />;
    }

    const [index, reads] = await Promise.all([listAgentsWithMemories(ctx), oversightReadsFor(ctx)]);

    return (
        <MemoryClient
            tenantSlug={tenantSlug}
            initialAgents={index.agents.map((a) => ({
                ...a,
                lastRememberedAt: a.lastRememberedAt ? a.lastRememberedAt.toISOString() : null,
            }))}
            truncated={index.truncated}
            canManage={ctx.appPermissions.agent_memory?.manage === true}
            canReviewProposals={mayReadAgentActivity(ctx.appPermissions.admin)}
            canCompose={ctx.appPermissions.admin.view}
            canInvestigate={ctx.appPermissions.admin.agent_registry}
            oversightReads={reads}
            canSetOrphanPass={Boolean(ctx.appPermissions?.admin?.tenant_lifecycle)}
        />
    );
}
