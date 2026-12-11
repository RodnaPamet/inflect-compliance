'use client';

/**
 * ONE RUN, REPLAYED ON THE AGENT'S DRAWING (Phase 5.4 of
 * `docs/ai-architecture/langflow.md`; owner decisions 2026-12-11).
 *
 * The page opens with `?run=<id>` from the run page or the agent's Runs tab.
 * It draws the run's OWN version: its flow when it has one (each step the run
 * reached marked, a step it went back to called out of order), and the
 * hub-and-spoke view otherwise (each tool and skill it called marked). Beside
 * the drawing, every call is listed in ledger order with the node it lit, so
 * the replay is readable without the drawing.
 *
 * ═══ LIVE ═══
 *
 * While the run can still produce steps, the page reads the step feed every
 * few seconds from the cursor it holds (`GET /agent-runs/:id/steps`, the run
 * page's own route and gate), and appends. When the run's status moves, the
 * server page is re-read, so a run that parks at a flow checkpoint shows its
 * Resume and Abort here: the same routes the run page posts to, under the
 * same `canWrite`. A run waiting on a proposal is decided in the proposal
 * queue, and the page links there instead.
 */
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useEffect, useMemo, useRef, useState, useTransition, type ReactNode } from 'react';

import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Tooltip, TooltipProvider } from '@/components/ui/tooltip';
import { StatusBadge } from '@/components/ui/status-badge';
import { ShadedRow } from '@/components/ui/shaded-row';
import type { AgentCanvasProjection } from '@/lib/agentic/agent-canvas-projection';
import { runStatusLabelKey } from '@/lib/agentic/run-labels';
import { buildAgentViewGraph } from '@/lib/processes/agent-view/agent-canvas-graph';
import {
    replayableStepOf,
    replayOnFlow,
    replayOnTools,
    type ReplayableStep,
} from '@/lib/processes/agent-view/agent-run-replay';
import type { FlowLayout } from '@/lib/processes/agent-flow/agent-flow-document';
import { useTenantApiUrl, useTenantHref } from '@/lib/tenant-context-provider';

/** tldraw needs `window`; both drawings load in the browser only, inside this segment. */
const AgentCanvasView = dynamic(
    () => import('@/components/processes/agent-view/AgentCanvasView').then((m) => m.AgentCanvasView),
    { ssr: false },
);
const AgentFlowReplayCanvas = dynamic(
    () => import('@/components/processes/agent-flow/AgentFlowReplayCanvas').then((m) => m.AgentFlowReplayCanvas),
    { ssr: false },
);

/** How often a live run's steps are re-read. */
export const REPLAY_POLL_MS = 4000;

export interface AgentRunReplayInput {
    run: { id: string; status: string; live: boolean; workflowName: string };
    /** The ledger so far, cut to what the replay reads (`replayableStepOf`). */
    steps: ReplayableStep[];
    /** The highest seq in `steps`, or -1: where the live read continues from. */
    cursor: number;
    /** Parked at a drawn flow's checkpoint: Resume approves it, Abort ends the run. */
    waitsAtCheckpoint: boolean;
    /** Parked on a deferred call: decided in the proposal queue. */
    waitsOnProposalId: string | null;
    /** The role-tier `canWrite`, which resume and abort open with. */
    canOperate: boolean;
    /** Where the flow editor last left the boxes, when the reader may see it. */
    savedLayout: FlowLayout;
}

interface FeedPage {
    status: string;
    live: boolean;
    cursor: number;
    hasMore: boolean;
    steps: ReplayableStep[];
}

const ABORTABLE = new Set(['RUNNING', 'AWAITING_APPROVAL', 'PAUSED']);

export function AgentRunReplay({ projection, input }: { projection: AgentCanvasProjection; input: AgentRunReplayInput }) {
    // `agents` first: the run page's vocabulary (Resume, Abort) is shared, not restated.
    const tAgents = useTranslations('agents');
    const t = useTranslations('agentCanvas');
    const apiUrl = useTenantApiUrl();
    const tenantHref = useTenantHref();
    const router = useRouter();
    const [refreshing, startRefresh] = useTransition();

    // Seeded from the server, and re-seeded whenever the server page is
    // re-read (a status change): the props are then the newer read.
    const seed = `${input.run.id}:${input.run.status}:${input.cursor}`;
    const [seededFrom, setSeededFrom] = useState(seed);
    const [steps, setSteps] = useState(input.steps);
    const [cursor, setCursor] = useState(input.cursor);
    const [live, setLive] = useState(input.run.live);
    if (seededFrom !== seed) {
        setSeededFrom(seed);
        setSteps(input.steps);
        setCursor(input.cursor);
        setLive(input.run.live);
    }

    // The live read. One request in flight at a time; a failed read is
    // retried on the next tick rather than reported, since the page already
    // shows every step it has.
    const statusRef = useRef(input.run.status);
    useEffect(() => {
        statusRef.current = input.run.status;
    }, [input.run.status]);
    useEffect(() => {
        if (!live) return;
        let busy = false;
        let stopped = false;
        const tick = async () => {
            if (busy) return;
            busy = true;
            try {
                const res = await fetch(apiUrl(`/agent-runs/${input.run.id}/steps?sinceSeq=${cursor}&take=200`));
                if (!res.ok || stopped) return;
                const page = (await res.json()) as FeedPage;
                if (stopped) return;
                if (page.steps.length > 0) {
                    setSteps((prev) => [...prev, ...page.steps.map(replayableStepOf)]);
                    setCursor(page.cursor);
                }
                if (page.status !== statusRef.current) {
                    setLive(page.live);
                    startRefresh(() => router.refresh());
                }
            } catch {
                // Next tick.
            } finally {
                busy = false;
            }
        };
        const id = setInterval(() => void tick(), REPLAY_POLL_MS);
        return () => {
            stopped = true;
            clearInterval(id);
        };
    }, [live, cursor, apiUrl, input.run.id, router]);

    const profile = projection.profile;
    const flow = profile.state === 'SHOWN' ? profile.flow : null;
    const graph = useMemo(() => buildAgentViewGraph(projection), [projection]);
    const replay = useMemo(
        () => (flow ? replayOnFlow(flow, steps) : replayOnTools(graph.nodes.map((n) => n.id), steps)),
        [flow, graph, steps],
    );
    const labelOf = useMemo(() => {
        const out = new Map<string, string>();
        if (flow) for (const n of flow.nodes) out.set(n.key, n.label);
        else for (const n of graph.nodes) out.set(n.id, n.label);
        return out;
    }, [flow, graph]);

    // ─── Resume and abort: the run page's routes ───────────────────
    const [busy, setBusy] = useState(false);
    const [actionError, setActionError] = useState<string | null>(null);
    const [confirmAbort, setConfirmAbort] = useState(false);
    async function act(action: 'resume' | 'abort') {
        setBusy(true);
        setActionError(null);
        try {
            const res = await fetch(apiUrl(`/agent-runs/${input.run.id}/${action}`), {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({}),
            });
            if (!res.ok) {
                setActionError(tAgents(`runs.${action}Failed`));
                return;
            }
            setLive(true);
            startRefresh(() => router.refresh());
        } catch {
            setActionError(tAgents(`runs.${action}Failed`));
        } finally {
            setBusy(false);
        }
    }

    const statusKey = runStatusLabelKey(input.run.status);
    const runHref = tenantHref(`/agents/runs/${input.run.id}`);

    return (
        <div className="space-y-default" data-testid="agent-run-replay" data-drawing={replay.drawing}>
            <div className="flex flex-wrap items-center gap-tight">
                <span className="text-sm font-medium text-content-emphasis">
                    {t('replay.heading', { workflow: input.run.workflowName })}
                </span>
                <StatusBadge variant="neutral" data-testid="agent-run-replay-status" data-status={input.run.status}>
                    {statusKey ? tAgents(statusKey) : input.run.status}
                </StatusBadge>
                {live && (
                    <span className="text-xs text-content-muted" data-testid="agent-run-replay-live">
                        {t('replay.live')}
                    </span>
                )}
                <Link href={runHref} className="text-sm font-medium text-content-info hover:underline" id="agent-run-replay-open-run">
                    {t('replay.openRun')}
                </Link>
            </div>

            {input.waitsAtCheckpoint && (
                <InlineNotice variant="warning" data-testid="agent-run-replay-checkpoint">
                    <span className="flex flex-wrap items-center gap-tight">
                        <span>{t('replay.atCheckpoint')}</span>
                        <Gated allowed={input.canOperate} reason={tAgents('runs.needsWrite')}>
                            <Button
                                variant="secondary"
                                size="sm"
                                disabled={!input.canOperate || busy || refreshing}
                                data-testid="agent-run-replay-resume"
                                onClick={() => void act('resume')}
                            >
                                {tAgents('runs.resume')}
                            </Button>
                        </Gated>
                        {ABORTABLE.has(input.run.status) && (
                            <Gated allowed={input.canOperate} reason={tAgents('runs.needsWrite')}>
                                <Button
                                    variant="ghost"
                                    size="sm"
                                    disabled={!input.canOperate || busy || refreshing}
                                    data-testid="agent-run-replay-abort"
                                    onClick={() => setConfirmAbort(true)}
                                >
                                    {tAgents('runs.abort')}
                                </Button>
                            </Gated>
                        )}
                    </span>
                </InlineNotice>
            )}
            {input.waitsOnProposalId !== null && (
                <InlineNotice variant="info" data-testid="agent-run-replay-proposal">
                    {t('replay.waitsOnProposal')}{' '}
                    <a
                        className="font-medium text-content-info hover:underline"
                        href={`${tenantHref('/agents/proposals')}#proposal-${input.waitsOnProposalId}`}
                    >
                        {tAgents('runs.openProposal')}
                    </a>
                </InlineNotice>
            )}
            {actionError !== null && (
                <InlineNotice variant="error" data-testid="agent-run-replay-action-error">
                    {actionError}
                </InlineNotice>
            )}

            <p className="text-sm text-content-muted" data-testid="agent-run-replay-summary">
                {t('replay.summary', {
                    calls: replay.calls.length,
                    deviations: replay.deviations,
                    notDrawn: replay.notDrawn,
                })}
            </p>
            <p className="text-xs text-content-muted">
                {replay.drawing === 'FLOW' ? t('replay.legendFlow') : t('replay.legendTools')}
            </p>

            <div
                className="h-[60vh] min-h-96 overflow-hidden rounded-lg border border-border-subtle"
                data-testid="agent-canvas-surface"
            >
                {flow ? (
                    <AgentFlowReplayCanvas flow={flow} replay={replay} savedLayout={input.savedLayout} />
                ) : (
                    <AgentCanvasView projection={projection} replay={replay} />
                )}
            </div>

            {replay.calls.length === 0 ? (
                <p className="text-sm text-content-muted" data-testid="agent-run-replay-empty">
                    {t('replay.noCalls')}
                </p>
            ) : (
                <ol className="space-y-tight" data-testid="agent-run-replay-calls">
                    {replay.calls.map((c) => (
                        <ShadedRow
                            as="li"
                            padding="none"
                            key={c.seq}
                            className="px-3 py-2 text-sm"
                            data-testid={`agent-run-replay-call-${c.seq}`}
                            data-node={c.nodeId ?? ''}
                            data-deviation={c.deviation ? 'true' : 'false'}
                        >
                            <span className="text-xs text-content-subtle">{t('replay.step', { seq: c.seq + 1 })}</span>{' '}
                            <span className="font-medium text-content-emphasis">{c.tool ?? '—'}</span>{' '}
                            <span className="text-content-muted">
                                {c.nodeId !== null
                                    ? t('replay.lit', { node: labelOf.get(c.nodeId) ?? c.nodeId })
                                    : c.unplaced === 'ENGINE_TOOL'
                                      ? t('replay.unplaced.ENGINE_TOOL')
                                      : t('replay.unplaced.NOT_DRAWN')}
                            </span>
                            {c.status === 'FAILED' && (
                                <span className="block text-xs text-content-error">{t('replay.failed')}</span>
                            )}
                            {c.deviation && (
                                <span className="block text-xs text-content-warning" data-testid={`agent-run-replay-deviation-${c.seq}`}>
                                    {t('replay.deviation')}
                                </span>
                            )}
                        </ShadedRow>
                    ))}
                </ol>
            )}

            <ConfirmDialog
                showModal={confirmAbort}
                setShowModal={(next) => {
                    const value = typeof next === 'function' ? next(confirmAbort) : next;
                    if (!value) setConfirmAbort(false);
                }}
                tone="danger"
                title={tAgents('runs.abortConfirmTitle')}
                description={tAgents('runs.abortConfirmBody', { workflow: input.run.workflowName })}
                confirmLabel={tAgents('runs.abort')}
                onConfirm={async () => {
                    setConfirmAbort(false);
                    await act('abort');
                }}
            />
        </div>
    );
}

/**
 * A control the reader may not use: disabled and explained, never hidden, as
 * on the run page (#2456). The span carries the tooltip because a disabled
 * button fires no pointer events, and the label because a tooltip is
 * pointer-only.
 */
function Gated({ allowed, reason, children }: { allowed: boolean; reason: string; children: ReactNode }) {
    const tAdmin = useTranslations('admin');
    if (allowed) return <>{children}</>;
    return (
        <TooltipProvider>
            <Tooltip content={reason}>
                <span className="inline-flex" role="group" aria-label={tAdmin('permissionGated.ariaLabel', { reason })}>
                    {children}
                </span>
            </Tooltip>
        </TooltipProvider>
    );
}
