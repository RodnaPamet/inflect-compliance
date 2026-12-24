/**
 * `/t/:slug/processes/agents/:agentId/flow` — the agent-flow canvas editor
 * (Phases 3 and 4 of `docs/ai-architecture/langflow.md`).
 *
 * Inside the processes segment (D-L2-3): its layout answers `notFound()` where
 * the tenant does not have the process-canvas module, and the licensed editor
 * ships only in this segment's chunk.
 *
 * Every read is a usecase's, under that usecase's gate, and the profile gate
 * comes first: `getAgentProfile` answers 404 when agent profiles are off for
 * the workspace (before it asks for any permission) and 403 without
 * `admin.agent_registry`. So an EDITOR, or anybody without the register key,
 * opens nothing here, and there is nothing here to save with: the editor's one
 * governed write is the existing version route, and the layout of its boxes
 * (Phase 3.2) is saved through `saveAgentFlowLayout`; both ask the same key again.
 *
 * It opens the profile's NEWEST version, the one a save follows. `?version=<id>`
 * opens another one of `getAgentProfile`'s versions to read (Phase 3.1's
 * history); the newest one's own id is this page without the parameter, and an id
 * that is not one of them opens the newest and says so.
 */
import { notFound, redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';

import { getTenantCtx } from '@/app-layer/context';
import { projectAgentForCanvas } from '@/app-layer/usecases/agent-canvas-projection';
import { getAgentProfile, type AgentProfileVersionView } from '@/app-layer/usecases/agent-profiles';
import { getAgentFlowLayout } from '@/app-layer/usecases/agent-profile-flow-layout';
import { previewProfileRunMessage } from '@/app-layer/usecases/agent-profile-runs';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { agentFlowHref } from '@/lib/processes/agent-view/agent-canvas-link';
import { AppError, NotFoundError } from '@/lib/errors/types';
import { mayReadAgentInventory } from '@/lib/permissions';

import { AgentFlowClient } from './AgentFlowClient';

export const dynamic = 'force-dynamic';

export default async function AgentFlowPage({
    params,
    searchParams,
}: {
    params: Promise<{ tenantSlug: string; agentId: string }>;
    searchParams: Promise<{ version?: string | string[] }>;
}) {
    const { tenantSlug, agentId } = await params;
    const { version: askedParam } = await searchParams;
    const asked = Array.isArray(askedParam) ? askedParam[0] : askedParam;
    const ctx = await getTenantCtx({ tenantSlug });
    const t = await getTranslations('agentFlow');

    if (!mayReadAgentInventory(ctx.appPermissions.admin)) {
        return <ForbiddenPage title={t('forbiddenTitle')} message={t('forbiddenMessage')} />;
    }

    let view: Awaited<ReturnType<typeof getAgentProfile>>;
    let projection: Awaited<ReturnType<typeof projectAgentForCanvas>>;
    let opened: AgentProfileVersionView | null;
    try {
        view = await getAgentProfile(ctx, agentId);
        opened = (asked ? view.versions.find((v) => v.id === asked) : undefined) ?? view.versions[0] ?? null;
        // The projection of the version the editor opens: its tool states are
        // `offerToolSet`'s, against the run that version can have.
        projection = await projectAgentForCanvas(ctx, agentId, { versionId: opened?.id });
    } catch (err) {
        if (err instanceof NotFoundError) notFound();
        // Profiles off for this workspace: the surface does not exist.
        if (err instanceof AppError && err.status === 404) notFound();
        if (err instanceof AppError && err.status === 403) {
            return <ForbiddenPage title={t('forbiddenTitle')} message={t('forbiddenMessage')} />;
        }
        throw err;
    }

    // The newest version is this page without the parameter: a save made at its own
    // id would refresh onto it as an older version.
    if (asked && asked === view.versions[0]?.id) redirect(agentFlowHref(tenantSlug, agentId));

    if (!view.profile || !opened) {
        return <AgentFlowClient tenantSlug={tenantSlug} agentId={agentId} agentName={projection.agent.name} editor={null} />;
    }

    const current = view.profile.currentApprovedVersion;
    const inForceRow = current !== null && current !== opened.version ? view.versions.find((v) => v.version === current) : undefined;
    const [preview, savedLayout] = await Promise.all([
        previewProfileRunMessage(ctx, agentId, opened.version),
        getAgentFlowLayout(ctx, agentId),
    ]);

    return (
        <AgentFlowClient
            tenantSlug={tenantSlug}
            agentId={agentId}
            agentName={projection.agent.name}
            editor={{
                tenantSlug,
                agentId,
                opened: {
                    version: opened.version,
                    status: opened.status,
                    flow: opened.flow,
                    instructions: opened.instructions,
                    skillRefs: opened.skillRefs,
                    modelTier: opened.modelTier,
                    effort: opened.effort,
                    maxTurns: opened.maxTurns,
                    outputKind: opened.outputKind,
                    allowedTriggers: opened.allowedTriggers,
                    compactionThresholdTokens: opened.compactionThresholdTokens,
                    deferredToolNames: opened.deferredToolNames,
                    memory: opened.memory,
                    subagents: opened.subagents,
                },
                inForce: inForceRow ? { version: inForceRow.version, flow: inForceRow.flow } : null,
                grants: view.options.tools,
                preview,
                toolStates: projection.profile.state === 'SHOWN' ? projection.profile.tools : null,
                savedLayout,
                // What the history panel shows, and nothing more of an older version.
                history: view.versions.map((v) => ({
                    id: v.id,
                    version: v.version,
                    status: v.status,
                    author: v.author,
                    createdAt: v.createdAt,
                    decidedBy: v.decidedBy,
                    decidedAt: v.decidedAt,
                })),
                askedVersionMissing: asked !== undefined && asked !== '' && asked !== opened.id,
            }}
        />
    );
}
