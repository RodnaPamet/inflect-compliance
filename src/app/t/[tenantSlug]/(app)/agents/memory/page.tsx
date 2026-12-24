import { getTranslations } from 'next-intl/server';

import { getTenantCtx } from '@/app-layer/context';
import { listAgentsWithMemories, listStartingFactsTargets } from '@/app-layer/usecases/agent-memory';
import { oversightReadsFor, readAgentOversightSettings } from '@/app-layer/usecases/agent-oversight-settings';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { mayReadAgentActivity } from '@/lib/permissions';
import { viewerAgentMemoryAffordances } from '@/lib/agentic/viewer-agent-memory';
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
 * The page asks what its routes ask, through `agentMemoryAffordances`:
 * `agent_memory.view` to open, `agent_memory.manage` for the delete controls and
 * for starting facts (D-MEM-12), and the edge's verdict for each, which reads the built-in membership role: a
 * custom role on another membership opens nothing here. No editing (D-MEM-4).
 */
export default async function AgentMemoryPage({ params }: { params: Promise<{ tenantSlug: string }> }) {
    const { tenantSlug } = await params;
    const ctx = await getTenantCtx({ tenantSlug });

    const memory = await viewerAgentMemoryAffordances(ctx, tenantSlug);

    if (!memory.canRead) {
        const t = await getTranslations('agents');
        return <ForbiddenPage title={t('memory.forbiddenTitle')} message={t('memory.forbiddenMessage')} />;
    }

    const [index, reads, oversight, starting] = await Promise.all([
        listAgentsWithMemories(ctx),
        oversightReadsFor(ctx),
        readAgentOversightSettings(ctx),
        // Asks the manage key itself, so it is read only for a holder.
        memory.canAdd ? listStartingFactsTargets(ctx) : null,
    ]);

    return (
        <MemoryClient
            tenantSlug={tenantSlug}
            initialAgents={index.agents.map((a) => ({
                ...a,
                lastRememberedAt: a.lastRememberedAt ? a.lastRememberedAt.toISOString() : null,
            }))}
            truncated={index.truncated}
            // The owner's switch: off, nothing listed here reaches a run.
            memoryEnabled={oversight.agentMemoryEnabled}
            canManage={memory.canManage}
            canAdd={memory.canAdd}
            startingFactsTargets={starting?.targets}
            startingFactsTruncated={starting?.truncated}
            canReviewProposals={mayReadAgentActivity(ctx.appPermissions.admin)}
            canCompose={ctx.appPermissions.admin.view}
            canInvestigate={ctx.appPermissions.admin.agent_registry}
            oversightReads={reads}
            canSetOrphanPass={Boolean(ctx.appPermissions?.admin?.tenant_lifecycle)}
        />
    );
}
