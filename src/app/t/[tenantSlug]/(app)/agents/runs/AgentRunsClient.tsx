'use client';

import { useState, useTransition } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';

import { Button, buttonVariants } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { PermissionGated } from '../PermissionGated';
import { StatusBadge } from '@/components/ui/status-badge';
import { EmptyState } from '@/components/ui/empty-state';
import { PageHeader } from '@/components/layout/PageHeader';
import { AgentsViewsMenu } from '../AgentsViewsMenu';
import { cardVariants } from '@/components/ui/card';
import { InlineNotice } from '@/components/ui/inline-notice';
import { cn } from '@inflect/ui/lib/cn';
import type { RecordedRunDriver } from '@/lib/agentic/agent-driver';
import {
    OTHER_PAGE_REASONS,
    startPlanFor,
    type StartAbilities,
    type StartField,
} from '@/lib/agentic/workflow-start-plan';
import { apiErrorMessage } from '@/lib/api-error';
import { runStatusLabelKey } from '@/lib/agentic/run-labels';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import { useOffersCompliance } from '@/lib/modules/use-offered-pages';
import { useTenantApiUrl, useTenantHref } from '@/lib/tenant-context-provider';

import { WorkflowStartModal } from './WorkflowStartModal';

export interface RunRow {
    id: string;
    workflowKey: string;
    /**
     * The workflow's NAME, resolved on the server from the registry — the
     * name the run's own page shows. Falls back to the key for a key with no
     * registered definition.
     */
    workflowName: string;
    status: string;
    stepCount: number;
    costTokens: number;
    /**
     * The engine that walked this run, as recorded on the row at its start —
     * or `UNRECOGNISED` for an engine this build does not know (#4241), which
     * is the truth during a rollback rather than a guess at one.
     */
    driver: RecordedRunDriver;
    startedAt: string;
    completedAt: string | null;
    approvalExpiresAt: string | null;
    summary: string | null;
    /**
     * PENDING proposals this run queued, for the paused-run hint below.
     *
     * `AWAITING_APPROVAL` is not the same statement as "there is something in
     * the queue for you": a HUMAN_CHECKPOINT pauses a run whether or not it
     * proposed anything, and a content-guard flag pauses one that proposed
     * nothing at all.
     */
    pendingProposals: number;
    /**
     * The proposal a run parked on a deferred call waits on (Step 2f), or null.
     * Such a run is continued by the decision on it, never by Resume, which the
     * server refuses: the row offers "Open proposal" in its place.
     */
    waitingOnProposalId?: string | null;
}

interface WorkflowOption {
    key: string;
    name: string;
    description: string;
    /**
     * The definition's `requiredInput`, as declared. Absent or empty means the
     * workflow needs nothing and starts in one click — the definition's own
     * meaning of absent. `startPlanFor` turns the rest into a start form, or
     * into a disabled button saying where the workflow IS started.
     */
    requiredInput?: readonly string[];
}

/**
 * The driver chip is rendered on EVERY row, including `STATIC`.
 *
 * Showing it only for `FLUE` would make "this run used the static engine" and
 * "this row predates the column" look identical, which is the one distinction
 * the chip exists to make. `neutral` for static and `info` for flue: the
 * engine is not a health signal, so neither reads as good or bad.
 */
const DRIVER_VARIANT: Record<string, 'info' | 'neutral'> = {
    STATIC: 'neutral',
    FLUE: 'info',
    TOOL_RUNNER: 'info',
};

const STATUS_VARIANT: Record<string, 'info' | 'success' | 'warning' | 'error' | 'neutral'> = {
    RUNNING: 'info',
    AWAITING_APPROVAL: 'warning',
    PAUSED: 'warning',
    COMPLETED: 'success',
    ABORTED: 'neutral',
    FAILED: 'error',
    // A run that resolved no tools is a failure, not a success (#3869).
    EMPTY_CATALOGUE: 'error',
};

/** No picker and no other-page link — what a caller is offered when the page passes no abilities. */
const NO_START_ABILITIES: StartAbilities = { discoveredAgents: false, askPage: false, frameworks: false };

/** The statuses a run can be resumed from — the two `resumeWorkflowRun` accepts. */
const RESUMABLE = new Set(['AWAITING_APPROVAL', 'PAUSED']);

/** A start control is a full-width, left-aligned row below `sm` (#5924). */
const ROW_ON_PHONE = 'max-sm:w-full max-sm:justify-start';

/**
 * The agent-runs client. Lists runs with live status + cost, lets an operator
 * start a workflow (through a start form when it declares required input),
 * resume an AWAITING_APPROVAL or PAUSED run (after acting on its proposals in
 * the agent-proposals queue), or abort an in-flight run.
 *
 * The rows are the SERVER's (`page.tsx`), always. After an action the page is
 * re-rendered with `router.refresh()` rather than re-fetched here: the client
 * once replaced its rows with the raw `GET /agent-runs` response, a different
 * shape, and every paused run's hint then said nothing was queued (#4472).
 */
export function AgentRunsClient({
    tenantSlug,
    runs,
    truncated = false,
    workflows,
    canOperate,
    canCompose = false,
    canInvestigate = false,
    canReadReports = false,
    oversightReads,
    canSetOrphanPass = false,
    canReadMemories,
    startAbilities = NO_START_ABILITIES,
}: {
    tenantSlug: string;
    /** The newest runs, at most the page's cap, projected by `page.tsx`. */
    runs: RunRow[];
    /** More runs exist than `runs` holds — the page read one past its cap. */
    truncated?: boolean;
    workflows: WorkflowOption[];
    /**
     * The role-tier `canWrite` (#2456), NOT a permissions-blob key.
     *
     * This page is gated on `admin.view` or the inventory view key (#3710),
     * but `startWorkflowRun`,
     * `resumeWorkflowRun` and `abortWorkflowRun` all open with
     * `assertCanWrite(ctx)` — so a READER or AUDITOR holding `admin.view`
     * reaches this page and is refused on press. Start, Resume and Abort
     * rendered enabled for exactly those people, and an operator discovered
     * which controls were theirs by trying them.
     *
     * DISABLED, never hidden: the detail tabs already settled this — "a greyed
     * tab tells you the surface exists and is not yours; a missing one would
     * tell you the product does not have it."
     */
    canOperate: boolean;
    /**
     * The views menu's other gates (#3710). This page's own gate — `admin.view`
     * OR the inventory view key — no longer implies any of them, so the page
     * passes each. ABSENT reads as `false`: a menu that drops an entry is a
     * missing shortcut, one that offers a refused page is a defect.
     */
    canCompose?: boolean;
    canInvestigate?: boolean;
    canReadReports?: boolean;
    /** Which assurance surfaces the viewer may read (`agent-oversight-settings.ts`). */
    oversightReads?: Readonly<{ decisions: boolean; receipts: boolean; quarantine: boolean }>;
    /** `admin.tenant_lifecycle` — the views menu offers Owner departures (#4903). */
    canSetOrphanPass?: boolean;
    /** `agentMemoryAffordances`: whether the Memory page opens for this viewer. */
    canReadMemories: boolean;
    /**
     * What this caller may read for the start forms' pickers, and whether the
     * Ask page admits them — resolved by `page.tsx` from the same gates those
     * routes apply. ABSENT is none of it: a picker offered to a caller who
     * cannot load it, or a link to a page that refuses them, is the defect.
     */
    startAbilities?: StartAbilities;
}) {
    const t = useTranslations('agents');
    const apiUrl = useTenantApiUrl();
    const tenantHref = useTenantHref();
    const offersCompliance = useOffersCompliance();
    const router = useRouter();
    const [refreshing, startRefresh] = useTransition();
    const [busy, setBusy] = useState<string | null>(null);
    /** The run awaiting an abort confirmation — aborting stops a LIVE execution. */
    const [confirmAbort, setConfirmAbort] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    /** The workflow whose start form is open, and the server's refusal of its last submit. */
    const [starting, setStarting] = useState<{ workflow: WorkflowOption; fields: readonly StartField[] } | null>(null);
    const [startError, setStartError] = useState<string | null>(null);

    /** Re-render the server page, so the rows come from its one projection. */
    const refresh = () => startRefresh(() => router.refresh());

    /**
     * POST the run. `input` is sent only by the start form; a one-click
     * workflow declares none. Returns whether the server admitted it, and
     * reports a refusal through `report` in the server's own words.
     */
    async function postStart(
        workflowKey: string,
        input: Record<string, string> | undefined,
        report: (message: string) => void,
    ): Promise<boolean> {
        setBusy('start');
        try {
            const res = await fetch(apiUrl('/agent-runs'), {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify(input ? { workflowKey, input } : { workflowKey }),
            });
            if (!res.ok) {
                report(apiErrorMessage(await res.json().catch(() => null), t('runs.startFailed')));
                return false;
            }
            refresh();
            return true;
        } catch {
            report(t('runs.startFailed'));
            return false;
        } finally {
            setBusy(null);
        }
    }

    async function startOneClick(workflowKey: string) {
        setError(null);
        await postStart(workflowKey, undefined, setError);
    }

    async function startWithInput(input: Record<string, string>) {
        if (!starting) return;
        setStartError(null);
        const ok = await postStart(starting.workflow.key, input, setStartError);
        if (ok) setStarting(null);
    }

    async function act(id: string, action: 'resume' | 'abort') {
        setBusy(id);
        setError(null);
        try {
            const res = await fetch(apiUrl(`/agent-runs/${id}/${action}`), {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({}),
            });
            if (!res.ok) {
                setError(apiErrorMessage(await res.json().catch(() => null), t(`runs.${action}Failed`)));
                return;
            }
            refresh();
        } catch {
            setError(t(`runs.${action}Failed`));
        } finally {
            setBusy(null);
        }
    }

    // Every `WorkflowRunStatus` has a label (`@/lib/agentic/run-labels`); one
    // this build does not know shows its stored code.
    const statusLabel = (status: string) => {
        const key = runStatusLabelKey(status);
        return key ? t(key) : status;
    };

    const abortTarget = runs.find((r) => r.id === confirmAbort) ?? null;
    const startBusy = busy === 'start' || refreshing;

    return (
        <div className="space-y-section animate-fadeIn">
            {starting && (
                <WorkflowStartModal
                    workflow={starting.workflow}
                    fields={starting.fields}
                    busy={busy === 'start'}
                    error={startError}
                    onCancel={() => {
                        setStarting(null);
                        setStartError(null);
                    }}
                    onStart={(input) => void startWithInput(input)}
                />
            )}
            <ConfirmDialog
                showModal={confirmAbort !== null}
                setShowModal={(open) => { if (!open) setConfirmAbort(null); }}
                tone="danger"
                title={t('runs.abortConfirmTitle')}
                description={t('runs.abortConfirmBody', {
                    workflow: abortTarget?.workflowName ?? '',
                })}
                confirmLabel={t('runs.abort')}
                onConfirm={async () => {
                    if (confirmAbort) await act(confirmAbort, 'abort');
                    setConfirmAbort(null);
                }}
                onCancel={() => setConfirmAbort(null)}
            />
            <PageHeader
                back={{ smart: true }}
                breadcrumbs={[
                    { label: t('crumbDashboard'), href: tenantHref('/dashboard') },
                    { label: t('register.breadcrumb'), href: tenantHref('/agents') },
                    { label: t('runs.crumb') },
                ]}
                title={t('runs.title')}
                description={t('runs.description')}
                actions={
                    <AgentsViewsMenu
                        current="runs"
                        tenantSlug={tenantSlug}
                        // This page's own gate, so true by construction.
                        canReviewProposals
                        canCompose={canCompose}
                        canInvestigate={canInvestigate}
                        canReadReports={canReadReports}
                        oversightReads={oversightReads}
                        canSetOrphanPass={canSetOrphanPass}
                        canReadMemories={canReadMemories}
                    />
                }
            />

            {workflows.length > 0 && (
                <div className={cn(cardVariants({ density: 'comfortable' }), 'space-y-default')}>
                    <p className="text-sm font-medium text-content-emphasis">{t('runs.startWorkflow')}</p>
                    {/* Below `sm` the workflows are a list of full-width rows:
                        ten buttons wrapped onto six to ten ragged lines on a
                        phone (#5924). From `sm` up they sit in a wrapping row. */}
                    <div className="flex flex-col gap-tight sm:flex-row sm:flex-wrap" data-testid="workflow-start-list">
                        {workflows.map((w) => {
                            // ONE CLICK, A FORM, A LINK, OR NOT HERE — from the
                            // definition's `requiredInput` and what this caller
                            // may read (#4472). A workflow this page cannot
                            // start stays on the page, disabled with the
                            // reason, like a control the operator's role cannot
                            // use: enabled, it could only be refused.
                            const plan = startPlanFor(w, startAbilities);
                            if (plan.mode === 'ON_ANOTHER_PAGE') {
                                // A LINK, and not gated on `canOperate`: it
                                // starts nothing here, and the page it opens
                                // has its own gate, which the plan has already
                                // asked. `Link` + `buttonVariants`, the repo's
                                // idiom for a navigating control.
                                return (
                                    <Link
                                        key={w.key}
                                        href={tenantHref(plan.path)}
                                        className={cn(buttonVariants({ variant: 'secondary', size: 'sm' }), ROW_ON_PHONE)}
                                        data-testid={`workflow-start-${w.key}`}
                                    >
                                        {w.name}
                                    </Link>
                                );
                            }
                            const notHere = plan.mode === 'NOT_HERE';
                            // The write tier first for a run start. A reason
                            // about another page's gate (`OTHER_PAGE_REASONS`)
                            // is shown as it is: no run starts here, so write
                            // access would not change it.
                            const reason =
                                notHere && (canOperate || OTHER_PAGE_REASONS.has(plan.reason))
                                    ? t(`runs.notHere.${plan.reason}`)
                                    : t('runs.needsWrite');
                            return (
                                <PermissionGated
                                    key={w.key}
                                    allowed={canOperate && !notHere}
                                    reason={reason}
                                >
                                    <Button
                                        variant="secondary"
                                        size="sm"
                                        className={ROW_ON_PHONE}
                                        disabled={!canOperate || notHere || startBusy}
                                        data-testid={`workflow-start-${w.key}`}
                                        onClick={() => {
                                            if (plan.mode === 'FORM') {
                                                setStartError(null);
                                                setStarting({ workflow: w, fields: plan.fields });
                                            } else if (plan.mode === 'ONE_CLICK') {
                                                void startOneClick(w.key);
                                            }
                                        }}
                                        title={w.description}
                                    >
                                        {w.name}
                                    </Button>
                                </PermissionGated>
                            );
                        })}
                    </div>
                </div>
            )}

            {error && (
                <div className={cn(cardVariants({ density: 'compact' }), 'text-sm text-content-error')}>{error}</div>
            )}

            {truncated && (
                // Says how many are shown and that older ones exist. There is
                // no filter on this page to narrow by, so the shared list
                // banner's "refine your filters" would not be true here.
                <InlineNotice variant="warning" data-testid="agent-runs-truncated">
                    {t('runs.truncated', { shown: runs.length })}
                </InlineNotice>
            )}

            {runs.length === 0 ? (
                <EmptyState
                    title={t('runs.emptyTitle')}
                    description={offersCompliance ? t('runs.emptyDesc') : t('runs.emptyDescModules')}
                />
            ) : (
                <ul className="space-y-default">
                    {runs.map((r) => (
                        <li key={r.id} id={`run-${r.id}`} className={cn(cardVariants({ density: 'comfortable' }), 'space-y-tight')}>
                            {/* Below `sm` the row stacks and its left half wraps:
                                the badges, then the workflow link on a line of
                                its own, then steps / tokens / date. One row that
                                never wrapped squeezed the link to a sliver and
                                let the shell clip the metrics off the right edge. */}
                            <div
                                className="flex flex-col gap-tight sm:flex-row sm:items-center sm:justify-between sm:gap-default"
                                data-testid={`agent-run-row-${r.id}`}
                            >
                                <div className="flex min-w-0 flex-wrap items-center gap-tight">
                                    <StatusBadge variant={STATUS_VARIANT[r.status] ?? 'neutral'}>{statusLabel(r.status)}</StatusBadge>
                                    <StatusBadge variant={DRIVER_VARIANT[r.driver] ?? 'neutral'}>
                                        {t(`runs.driver.${r.driver}`)}
                                    </StatusBadge>
                                    {/* The row's way into the step ledger. Until
                                        this link existed the timeline was served
                                        by the API and reachable from nowhere —
                                        `agentic-route-inbound-links` exists
                                        because two agentic pages shipped in
                                        exactly that state. */}
                                    <a
                                        className="basis-full break-words text-sm font-medium text-content-emphasis underline pointer-coarse:inline-flex pointer-coarse:min-h-11 pointer-coarse:items-center sm:basis-auto"
                                        href={tenantHref(`/agents/runs/${r.id}`)}
                                        data-testid={`agent-run-workflow-link-${r.id}`}
                                    >
                                        {r.workflowName}
                                    </a>
                                    <span
                                        className="basis-full text-xs text-content-subtle sm:basis-auto"
                                        data-testid={`agent-run-meta-${r.id}`}
                                    >
                                        {t('runs.stepMeta', {
                                            steps: r.stepCount,
                                            tokens: r.costTokens,
                                            date: formatDateTime(r.startedAt),
                                        })}
                                    </span>
                                    {/* The human's own deadline, stated where
                                        the decision is made. Rendered only
                                        when the run is actually parked: a date
                                        on a finished run would be answering a
                                        question nobody is asking. */}
                                    {r.status === 'AWAITING_APPROVAL' && r.approvalExpiresAt && (
                                        <span className="text-xs text-content-muted">
                                            {t('runs.approvalWindowCloses', {
                                                date: formatDateTime(r.approvalExpiresAt),
                                            })}
                                        </span>
                                    )}
                                </div>
                                <div className="flex flex-wrap items-center gap-tight">
                                    {/* AWAITING_APPROVAL and PAUSED, the two
                                        statuses `resumeWorkflowRun` accepts.
                                        A PAUSED run was stopped by a shutdown
                                        mid-run, and nothing else resumes it
                                        (#4472). */}
                                    {r.waitingOnProposalId && (
                                        <a
                                            className="text-sm font-medium text-content-info hover:underline"
                                            data-testid={`agent-run-open-proposal-${r.id}`}
                                            href={`${tenantHref('/agents/proposals')}#proposal-${r.waitingOnProposalId}`}
                                        >
                                            {t('runs.openProposal')}
                                        </a>
                                    )}
                                    {RESUMABLE.has(r.status) && !r.waitingOnProposalId && (
                                        <PermissionGated allowed={canOperate} reason={t('runs.needsWrite')}>
                                            <Button
                                                variant="secondary"
                                                size="sm"
                                                disabled={!canOperate || busy === r.id || refreshing}
                                                data-testid={`agent-run-resume-${r.id}`}
                                                onClick={() => act(r.id, 'resume')}
                                            >
                                                {t('runs.resume')}
                                            </Button>
                                        </PermissionGated>
                                    )}
                                    {['RUNNING', 'AWAITING_APPROVAL', 'PAUSED'].includes(r.status) && (
                                        <PermissionGated allowed={canOperate} reason={t('runs.needsWrite')}>
                                            <Button
                                                variant="ghost"
                                                size="sm"
                                                disabled={!canOperate || busy === r.id || refreshing}
                                                data-testid={`agent-run-abort-${r.id}`}
                                                // Aborting stops a LIVE execution
                                                // mid-flight. It committed on one
                                                // click (#2454).
                                                onClick={() => setConfirmAbort(r.id)}
                                            >
                                                {t('runs.abort')}
                                            </Button>
                                        </PermissionGated>
                                    )}
                                </div>
                            </div>
                            {r.status === 'AWAITING_APPROVAL' && (
                                <p className="text-xs text-content-muted">
                                    {/*
                                      * WHAT IS ACTUALLY WAITING, not what usually is.
                                      *
                                      * This used to send every paused run to the
                                      * proposals queue — "approve its proposals … then
                                      * Resume" — on the assumption that a pause means
                                      * something was proposed. Two pauses break it: a
                                      * HUMAN_CHECKPOINT fires whether or not the run
                                      * queued anything, and a content-guard flag pauses
                                      * a run that queued nothing by construction. Both
                                      * sent a reviewer to an empty queue to look for
                                      * work that was never there, on a page whose job
                                      * is to say where the work is.
                                      */}
                                    {r.pendingProposals > 0 ? (
                                        <>
                                            {t('runs.awaitingApprovalPre')}
                                            <a className="underline" href={tenantHref('/agents/proposals')}>{t('runs.proposalsLink')}</a>
                                            {t('runs.awaitingApprovalPost')}
                                        </>
                                    ) : (
                                        t('runs.awaitingApprovalNoProposals')
                                    )}
                                </p>
                            )}
                            {r.status === 'PAUSED' && (
                                <p className="text-xs text-content-muted">{t('runs.pausedHint')}</p>
                            )}
                            {r.summary && <p className="text-sm text-content-default">{r.summary}</p>}
                        </li>
                    ))}
                </ul>
            )}
        </div>
    );
}
