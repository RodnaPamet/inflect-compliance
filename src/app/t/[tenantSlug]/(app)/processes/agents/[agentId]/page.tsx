/**
 * `/t/:slug/processes/agents/:agentId` — one agent on the process canvas,
 * read-only (Phase 2 of `docs/ai-architecture/langflow.md`).
 *
 * Inside the processes segment on purpose (D-L2-3): its layout answers
 * `notFound()` where the tenant does not have the process-canvas module, and
 * the licensed editor ships only in this segment's chunk, so the module guard
 * needs no exception.
 *
 * The page reads exactly what the agent page reads first — the inventory read
 * — and refuses the same way before anything renders. Every further layer is
 * gated by the usecase that owns it (`projectAgentForCanvas`).
 *
 * `?version=<id>` draws that profile version. `?version=<id>&compare=<id>` is
 * the approver's diff (Phase 2.4): both versions are projected by the same
 * usecase, under the same gates, and compared by the pure `buildAgentViewDiff`.
 * A comparison that cannot be drawn (no profile layer for this reader, or a
 * version that is not this agent's) is said on the page, never drawn as "no
 * changes".
 *
 * `?run=<id>` replays one of this agent's runs (Phase 5.4; owner decisions
 * 2026-12-11) on the version THE RUN pinned: its flow when it has one, the
 * hub-and-spoke view otherwise. Reading a run takes what the run page takes
 * (`mayReadAgentActivity`); a run this reader may not read, that does not
 * exist, or that is another agent's is said on the page and not drawn.
 */
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';

import { getTenantCtx } from '@/app-layer/context';
import type { RequestContext } from '@/app-layer/types';
import { projectAgentForCanvas } from '@/app-layer/usecases/agent-canvas-projection';
import { getAgentFlowLayout } from '@/app-layer/usecases/agent-profile-flow-layout';
import { readRunDeferralView } from '@/app-layer/usecases/workflow-run-deferral-views';
import { getWorkflowRun } from '@/app-layer/usecases/workflow-runs';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { profileRunLabel } from '@/lib/agentic/agent-profile';
import { isLiveRunStatus, projectRunSteps } from '@/lib/agentic/run-step-projection';
import { getWorkflowDefinition } from '@/lib/agentic/workflow-registry';
import { localizedWorkflowName } from '@/lib/agentic/workflow-labels';
import { NotFoundError } from '@/lib/errors/types';
import { mayReadAgentActivity, mayReadAgentInventory } from '@/lib/permissions';
import { buildAgentViewDiff } from '@/lib/processes/agent-view/agent-canvas-diff';
import { replayableStepOf } from '@/lib/processes/agent-view/agent-run-replay';

import { AgentCanvasClient, type ReplayUnavailable } from './AgentCanvasClient';
import type { AgentRunReplayInput } from './AgentRunReplay';

type ReadRun = Awaited<ReturnType<typeof getWorkflowRun>>;

/** The run to replay, or why it cannot be. */
async function readReplayRun(
    ctx: RequestContext,
    agentId: string,
    runId: string,
): Promise<{ run: ReadRun } | { unavailable: ReplayUnavailable }> {
    if (!mayReadAgentActivity(ctx.appPermissions.admin)) return { unavailable: 'NOT_PERMITTED' };
    let run: ReadRun;
    try {
        run = await getWorkflowRun(ctx, runId);
    } catch (err) {
        if (err instanceof NotFoundError) return { unavailable: 'NOT_FOUND' };
        throw err;
    }
    if (run.agentId !== agentId) return { unavailable: 'NOT_THIS_AGENT' };
    return { run };
}

export const dynamic = 'force-dynamic';

export default async function AgentCanvasPage({
    params,
    searchParams,
}: {
    params: Promise<{ tenantSlug: string; agentId: string }>;
    searchParams: Promise<{ version?: string | string[]; compare?: string | string[]; run?: string | string[] }>;
}) {
    const { tenantSlug, agentId } = await params;
    const { version, compare, run: runParam } = await searchParams;
    const one = (v: string | string[] | undefined) => (typeof v === 'string' && v.length > 0 ? v : undefined);
    const runId = one(runParam);
    // A replay draws the version the run pinned; a version or a comparison
    // named beside it is not drawn.
    const versionParam = runId === undefined ? one(version) : undefined;
    // A diff needs the version under review named: comparing against the
    // default would draw whatever happens to be in force against itself.
    const compareId = versionParam !== undefined ? one(compare) : undefined;
    const ctx = await getTenantCtx({ tenantSlug });

    if (!mayReadAgentInventory(ctx.appPermissions.admin)) {
        const t = await getTranslations('agentCanvas');
        return <ForbiddenPage title={t('forbiddenTitle')} message={t('forbiddenMessage')} />;
    }

    const replayRead = runId !== undefined ? await readReplayRun(ctx, agentId, runId) : null;
    const replayRun = replayRead !== null && 'run' in replayRead ? replayRead.run : null;
    const versionId = replayRun ? replayRun.profileVersionId ?? undefined : versionParam;

    let projection: Awaited<ReturnType<typeof projectAgentForCanvas>>;
    let base: Awaited<ReturnType<typeof projectAgentForCanvas>> | null = null;
    try {
        [projection, base] = await Promise.all([
            projectAgentForCanvas(ctx, agentId, { versionId }),
            compareId !== undefined ? projectAgentForCanvas(ctx, agentId, { versionId: compareId }) : null,
        ]);
    } catch (err) {
        // Narrowed to the register's 404, as on the agent page: a refusal or a
        // read failure is not "no such agent", and goes to the error boundary.
        if (err instanceof NotFoundError) notFound();
        throw err;
    }

    const diff = base !== null ? buildAgentViewDiff(base, projection) : null;
    const replay = replayRun ? await replayInputOf(ctx, agentId, replayRun, projection) : null;

    return (
        <AgentCanvasClient
            tenantSlug={tenantSlug}
            projection={projection}
            diff={diff}
            compareUnavailable={base !== null && diff === null}
            replay={replay}
            replayUnavailable={replayRead !== null && 'unavailable' in replayRead ? replayRead.unavailable : null}
        />
    );
}

/** What the replay is drawn from: the ledger cut to what it reads, and the run's wait. */
async function replayInputOf(
    ctx: RequestContext,
    agentId: string,
    run: ReadRun,
    projection: Awaited<ReturnType<typeof projectAgentForCanvas>>,
): Promise<AgentRunReplayInput> {
    const def = getWorkflowDefinition(run.workflowKey);
    const tAgents = await getTranslations('agents');
    const tWorkflows = await getTranslations('agentWorkflows');
    const profileRun = def ? null : profileRunLabel(run.workflowKey);
    const steps = projectRunSteps(def?.steps, run.steps, run.proposals).map(replayableStepOf);
    // A failed read shows no wait rather than failing the page, as on the run page.
    const deferral = await readRunDeferralView(ctx, run.id).catch(() => null);
    const waiting = deferral?.status === 'WAITING' && run.status === 'AWAITING_APPROVAL';
    // The boxes where the editor left them, for a reader the flow is drawn for.
    const savedLayout =
        projection.profile.state === 'SHOWN' && projection.profile.flow
            ? await getAgentFlowLayout(ctx, agentId).catch(() => ({}))
            : {};
    return {
        run: {
            id: run.id,
            status: run.status,
            live: isLiveRunStatus(run.status),
            workflowName: def
                ? localizedWorkflowName(run.workflowKey, def.name, tWorkflows)
                : profileRun
                  ? tAgents(profileRun.key, profileRun.values)
                  : run.workflowKey,
        },
        steps,
        cursor: steps.length > 0 ? Math.max(...run.steps.map((s) => s.seq)) : -1,
        waitsAtCheckpoint: waiting && deferral?.kind === 'CHECKPOINT',
        waitsOnProposalId: waiting && deferral?.kind !== 'CHECKPOINT' ? deferral?.proposalId ?? null : null,
        canOperate: ctx.permissions?.canWrite === true,
        savedLayout,
    };
}
