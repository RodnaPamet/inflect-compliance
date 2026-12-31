'use client';

/**
 * One builder agent beside the list (Inflect Business P11.3c2b; U25): what it
 * needs next, its behaviour (the version in force and the newest beside it),
 * the four-eyes decision, a Test run, its risk assessment once a version is in
 * force, and switching it on or off. Every action is offered as the server
 * decides it (`canDecide`, the Test-run state, the next step), and every one
 * goes through the builder's routes, which ask the register's own usecases.
 * No button here is primary: the sheet's acts are each one of several.
 *
 * A Test run reads only. The sheet reads the run until it settles and shows
 * its status, and the run's error when it has one.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Check, FlaskConical, Pencil, Power, PowerOff, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ShadedRow } from '@/components/ui/shaded-row';
import { Sheet } from '@/components/ui/sheet';
import { StatusBadge, type StatusBadgeVariant } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import type { ProfileSkillRef } from '@/lib/agentic/agent-profile';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { BehaviourFormModal } from './BehaviourFormModal';
import { BuilderRiskSection } from './BuilderRiskSection';
import { RejectVersionModal } from './RejectVersionModal';
import {
    NEXT_STEP_VARIANT,
    RUN_POLL_MS,
    agentStatusPath,
    builderAgentPath,
    emptyForm,
    formFromVersion,
    isRunSettled,
    runPath,
    sendBuilder,
    shownVersions,
    testRunOffer,
    versionActionPath,
    type BuilderAgentDetailWire,
    type BuilderForm,
    type BuilderToolWire,
    type BuilderVersionWire,
    type RunWire,
} from './agent-builder-ui';

type Notice = { variant: 'success' | 'warning' | 'error'; text: string };

const VERSION_VARIANT: Record<string, StatusBadgeVariant> = {
    DRAFT: 'neutral',
    SUBMITTED: 'info',
    APPROVED: 'success',
    REJECTED: 'error',
    RETIRED: 'neutral',
};

const RUN_VARIANT: Record<string, StatusBadgeVariant> = {
    RUNNING: 'info',
    AWAITING_APPROVAL: 'warning',
    PAUSED: 'warning',
    COMPLETED: 'success',
    ABORTED: 'neutral',
    FAILED: 'error',
    EMPTY_CATALOGUE: 'error',
};

export function BuilderAgentSheet({
    agentId,
    tools,
    skills,
    onClose,
    onChanged,
}: {
    agentId: string;
    tools: readonly BuilderToolWire[];
    skills: readonly ProfileSkillRef[];
    onClose: () => void;
    /** Something changed: the list reads again. */
    onChanged: () => void;
}) {
    const t = useTranslations('admin');
    const ta = useTranslations('agents');
    const apiUrl = useTenantApiUrl();
    const { data, error, mutate } = useTenantSWR<BuilderAgentDetailWire>(builderAgentPath(agentId));
    const [busy, setBusy] = useState<string | null>(null);
    const [notice, setNotice] = useState<Notice | null>(null);
    const [revising, setRevising] = useState<BuilderForm | null>(null);
    const [rejecting, setRejecting] = useState<number | null>(null);
    const [runId, setRunId] = useState<string | null>(null);
    // A NUMBER set from the last read, never SWR's function form: with no data
    // at mount the function answers 0 and SWR never arms the next tick.
    const [runPollMs, setRunPollMs] = useState(0);
    const runQuery = useTenantSWR<RunWire>(runId ? runPath(runId) : null, {
        refreshInterval: runPollMs,
        // Below the poll, or the default deduping swallows every tick.
        dedupingInterval: RUN_POLL_MS - 1000,
        onSuccess: (run) => setRunPollMs(run && !isRunSettled(run.status) ? RUN_POLL_MS : 0),
    });

    const detail = data ?? null;
    const agent = detail?.agent ?? null;
    const profile = detail?.profile ?? null;
    const title = agent?.name ?? t('agentBuilder.loading');
    const failed = t('agentBuilder.actionFailed');

    const personName = (person: { label: string | null; isViewer: boolean } | null) =>
        person === null ? ta('behaviour.unknownMember') : person.isViewer ? ta('behaviour.you') : (person.label ?? ta('behaviour.unknownMember'));

    async function act(key: string, url: string, body: unknown, success: string) {
        setBusy(key);
        setNotice(null);
        const result = await sendBuilder<unknown>(apiUrl(url), 'POST', body, failed);
        setBusy(null);
        if (result.ok) {
            setNotice({ variant: 'success', text: success });
            await mutate();
            onChanged();
        } else {
            setNotice({ variant: 'error', text: result.message });
        }
        return result;
    }

    async function approve(version: BuilderVersionWire) {
        await act(
            `approve-${version.version}`,
            versionActionPath(agentId, version.version, 'approve'),
            { instructionsHash: version.instructionsHash },
            t('agentBuilder.sheet.approved', { version: version.version }),
        );
    }

    async function startTestRun(version: BuilderVersionWire) {
        setBusy(`test-${version.version}`);
        setNotice(null);
        const result = await sendBuilder<{ runId: string; status: string }>(
            apiUrl(versionActionPath(agentId, version.version, 'test-run')),
            'POST',
            undefined,
            ta('behaviour.testRun.failed'),
        );
        setBusy(null);
        if (result.ok) {
            setRunPollMs(isRunSettled(result.body.status) ? 0 : RUN_POLL_MS);
            setRunId(result.body.runId);
            setNotice({ variant: 'success', text: t('agentBuilder.sheet.testRunStarted') });
        } else {
            setNotice({ variant: 'error', text: result.message });
        }
    }

    async function switchTo(status: 'ACTIVE' | 'SUSPENDED') {
        if (!agent) return;
        await act(
            status,
            agentStatusPath(agentId),
            { status },
            t(status === 'ACTIVE' ? 'agentBuilder.sheet.switchedOn' : 'agentBuilder.sheet.switchedOff', { name: agent.name }),
        );
    }

    const testRunReason = (version: BuilderVersionWire): string | null => {
        if (!profile) return null;
        const offer = testRunOffer(profile, version);
        if (offer.offered || offer.reason === null) return null;
        if (offer.reason === 'ENGINE_DOES_NOT_RUN_PROFILES' && offer.engine) {
            return ta('behaviour.testRun.reason.ENGINE_DOES_NOT_RUN_PROFILES', {
                engine: ta(`behaviour.testRun.engine.${offer.engine}` as Parameters<typeof ta>[0]),
            });
        }
        return ta(`behaviour.testRun.reason.${offer.reason}` as Parameters<typeof ta>[0]);
    };

    const versions = profile ? shownVersions(profile) : [];
    const newest = profile?.versions[0] ?? null;
    const inForce = profile?.profile?.currentApprovedVersion ?? null;
    const run = runQuery.data ?? null;

    return (
        <Sheet open onOpenChange={(next) => !next && busy === null && onClose()} size="lg" title={title}>
            <Sheet.Header title={title} description={agent?.description ?? undefined} />
            <Sheet.Body>
                {error && !detail ? (
                    <InlineNotice variant="error" id="agent-builder-sheet-error">
                        {t('agentBuilder.loadFailed')}
                    </InlineNotice>
                ) : !agent || !profile ? (
                    <p className="text-sm text-content-muted">{t('agentBuilder.loading')}</p>
                ) : (
                    <div className="space-y-section" id="agent-builder-sheet">
                        {notice && (
                            <InlineNotice variant={notice.variant} id="agent-builder-sheet-notice">
                                {notice.text}
                            </InlineNotice>
                        )}

                        <section className="space-y-default" aria-labelledby="agent-builder-next-heading">
                            <Heading level={3} id="agent-builder-next-heading">
                                {t('agentBuilder.sheet.nextHeading')}
                            </Heading>
                            <div className="flex flex-wrap items-center gap-tight">
                                <StatusBadge variant={NEXT_STEP_VARIANT[agent.nextStep]} size="sm">
                                    {t(`agentBuilder.nextStep.${agent.nextStep}` as Parameters<typeof t>[0])}
                                </StatusBadge>
                            </div>
                            <p className="text-sm text-content-muted" id="agent-builder-sheet-next">
                                {t(`agentBuilder.nextStepBody.${agent.nextStep}` as Parameters<typeof t>[0])}
                            </p>
                            {(agent.nextStep === 'SWITCH_ON' || agent.nextStep === 'SUSPENDED') && (
                                <Button
                                    variant="secondary"
                                    size="sm"
                                    icon={<Power />}
                                    loading={busy === 'ACTIVE'}
                                    disabled={busy !== null}
                                    onClick={() => void switchTo('ACTIVE')}
                                    id="agent-builder-switch-on"
                                >
                                    {t('agentBuilder.sheet.switchOn')}
                                </Button>
                            )}
                            {agent.nextStep === 'ON' && (
                                <Button
                                    variant="secondary"
                                    size="sm"
                                    icon={<PowerOff />}
                                    loading={busy === 'SUSPENDED'}
                                    disabled={busy !== null}
                                    onClick={() => void switchTo('SUSPENDED')}
                                    id="agent-builder-switch-off"
                                >
                                    {t('agentBuilder.sheet.switchOff')}
                                </Button>
                            )}
                        </section>

                        <section className="space-y-default" aria-labelledby="agent-builder-behaviour-heading">
                            <div className="flex flex-wrap items-start justify-between gap-default">
                                <div className="space-y-tight">
                                    <Heading level={3} id="agent-builder-behaviour-heading">
                                        {t('agentBuilder.sheet.behaviourHeading')}
                                    </Heading>
                                    <p className="text-sm text-content-muted">{t('agentBuilder.sheet.behaviourBody')}</p>
                                </div>
                                <Button
                                    variant="secondary"
                                    size="sm"
                                    icon={<Pencil />}
                                    disabled={busy !== null}
                                    onClick={() => {
                                        setNotice(null);
                                        setRevising(newest ? formFromVersion(newest, tools, { offered: skills, mountable: profile.options.skills }) : emptyForm(skills));
                                    }}
                                    id="agent-builder-revise"
                                >
                                    {t('agentBuilder.sheet.revise')}
                                </Button>
                            </div>
                            {versions.length === 0 ? (
                                <p className="text-sm text-content-muted" id="agent-builder-no-versions">
                                    {t('agentBuilder.sheet.noVersionsHint')}
                                </p>
                            ) : (
                                <ul className="space-y-compact" id="agent-builder-versions">
                                    {versions.map((version) => {
                                        const reason = testRunReason(version);
                                        const offer = testRunOffer(profile, version);
                                        const mayTest = offer.offered || offer.reason !== null;
                                        return (
                                            <ShadedRow as="li" key={version.id} className="space-y-default" id={`agent-builder-version-${version.version}`}>
                                                <div className="flex flex-wrap items-center gap-tight">
                                                    <span className="font-semibold text-content-default">
                                                        {ta('behaviour.version', { version: version.version })}
                                                    </span>
                                                    <StatusBadge variant={VERSION_VARIANT[version.status] ?? 'neutral'} size="sm">
                                                        {ta(`behaviour.status.${version.status}` as Parameters<typeof ta>[0])}
                                                    </StatusBadge>
                                                    {version.version === inForce && (
                                                        <StatusBadge variant="success" size="sm" id={`agent-builder-in-force-${version.version}`}>
                                                            {t('agentBuilder.sheet.inForce')}
                                                        </StatusBadge>
                                                    )}
                                                </div>
                                                <dl className="grid gap-compact text-sm md:grid-cols-[auto_1fr]">
                                                    <dt className="text-content-muted">{t('agentBuilder.sheet.authorLabel')}</dt>
                                                    <dd className="text-content-default">
                                                        {personName(version.author)} · {formatDateTime(version.createdAt)}
                                                    </dd>
                                                    {version.decidedAt && (
                                                        <>
                                                            <dt className="text-content-muted">{t('agentBuilder.sheet.decidedLabel')}</dt>
                                                            <dd className="text-content-default">
                                                                {personName(version.decidedBy)} · {formatDateTime(version.decidedAt)}
                                                            </dd>
                                                        </>
                                                    )}
                                                    <dt className="text-content-muted">{t('agentBuilder.sheet.toolsLabel')}</dt>
                                                    <dd className="font-mono text-xs text-content-default">{version.toolNames.join(', ')}</dd>
                                                    {version.skillRefs.length > 0 && (
                                                        <>
                                                            <dt className="text-content-muted">{t('agentBuilder.sheet.skillsLabel')}</dt>
                                                            <dd className="font-mono text-xs text-content-default">
                                                                {version.skillRefs.map((skill) => skill.name).join(', ')}
                                                            </dd>
                                                        </>
                                                    )}
                                                    <dt className="text-content-muted">{t('agentBuilder.sheet.triggersLabel')}</dt>
                                                    <dd className="text-content-default">
                                                        {version.allowedTriggers
                                                            .map((trigger) => ta(`behaviour.trigger.${trigger}` as Parameters<typeof ta>[0]))
                                                            .join(', ')}
                                                    </dd>
                                                </dl>
                                                {version.status === 'REJECTED' && version.rejectionReason && (
                                                    <InlineNotice variant="warning" id={`agent-builder-rejection-${version.version}`}>
                                                        {t('agentBuilder.sheet.rejectionReason', { reason: version.rejectionReason })}
                                                    </InlineNotice>
                                                )}
                                                <div className="space-y-tight">
                                                    <p className="text-sm text-content-muted">{t('agentBuilder.sheet.instructionsLabel')}</p>
                                                    <p className="whitespace-pre-wrap break-words rounded-md border border-border-subtle p-3 text-sm text-content-default">
                                                        {version.instructions}
                                                    </p>
                                                </div>
                                                <div className="flex flex-wrap items-center gap-compact">
                                                    {version.canDecide && (
                                                        <>
                                                            <Button
                                                                variant="secondary"
                                                                size="sm"
                                                                icon={<Check />}
                                                                loading={busy === `approve-${version.version}`}
                                                                disabled={busy !== null}
                                                                onClick={() => void approve(version)}
                                                                id={`agent-builder-approve-${version.version}`}
                                                            >
                                                                {ta('behaviour.review.approve')}
                                                            </Button>
                                                            <Button
                                                                variant="secondary"
                                                                size="sm"
                                                                icon={<X />}
                                                                disabled={busy !== null}
                                                                onClick={() => {
                                                                    setNotice(null);
                                                                    setRejecting(version.version);
                                                                }}
                                                                id={`agent-builder-reject-${version.version}`}
                                                            >
                                                                {ta('behaviour.review.reject')}
                                                            </Button>
                                                        </>
                                                    )}
                                                    {mayTest && (
                                                        <Button
                                                            variant="secondary"
                                                            size="sm"
                                                            icon={<FlaskConical />}
                                                            loading={busy === `test-${version.version}`}
                                                            disabled={busy !== null || reason !== null}
                                                            onClick={() => void startTestRun(version)}
                                                            id={`agent-builder-test-run-${version.version}`}
                                                        >
                                                            {ta('behaviour.testRun.action')}
                                                        </Button>
                                                    )}
                                                </div>
                                                {version.status === 'SUBMITTED' && !version.canDecide && version.author.isViewer && (
                                                    <p className="text-xs text-content-muted" id={`agent-builder-author-${version.version}`}>
                                                        {ta('behaviour.review.authorCannotDecide')}
                                                    </p>
                                                )}
                                                {reason !== null && (
                                                    <p className="text-xs text-content-muted" id={`agent-builder-test-run-reason-${version.version}`}>
                                                        {reason}
                                                    </p>
                                                )}
                                            </ShadedRow>
                                        );
                                    })}
                                </ul>
                            )}
                        </section>

                        {runId && (
                            <section className="space-y-default" aria-labelledby="agent-builder-run-heading" id="agent-builder-run">
                                <div className="space-y-tight">
                                    <Heading level={3} id="agent-builder-run-heading">
                                        {t('agentBuilder.sheet.runHeading')}
                                    </Heading>
                                    <p className="text-sm text-content-muted">{t('agentBuilder.sheet.runBody')}</p>
                                </div>
                                {run ? (
                                    <div className="space-y-tight">
                                        <StatusBadge variant={RUN_VARIANT[run.status] ?? 'neutral'} size="sm">
                                            {ta(`runs.status.${run.status}` as Parameters<typeof ta>[0])}
                                        </StatusBadge>
                                        {run.errorMessage && (
                                            <p className="whitespace-pre-wrap break-words text-sm text-content-error" id="agent-builder-run-error">
                                                {run.errorMessage}
                                            </p>
                                        )}
                                    </div>
                                ) : runQuery.error ? (
                                    <p className="text-sm text-content-muted">{t('agentBuilder.sheet.runUnreadable')}</p>
                                ) : (
                                    <p className="text-sm text-content-muted">{t('agentBuilder.loading')}</p>
                                )}
                            </section>
                        )}

                        {inForce !== null && (
                            <BuilderRiskSection
                                agentId={agentId}
                                onScored={() => {
                                    setNotice({ variant: 'success', text: t('agentBuilder.sheet.scored') });
                                    void mutate();
                                    onChanged();
                                }}
                            />
                        )}
                    </div>
                )}
            </Sheet.Body>

            {revising && (
                <BehaviourFormModal
                    mode="revise"
                    agentId={agentId}
                    initialForm={revising}
                    tools={tools}
                    onClose={() => setRevising(null)}
                    onSaved={() => {
                        setRevising(null);
                        setNotice({ variant: 'success', text: t('agentBuilder.sheet.revised') });
                        void mutate();
                        onChanged();
                    }}
                />
            )}
            {rejecting !== null && profile && (
                <RejectVersionModal
                    agentId={agentId}
                    version={rejecting}
                    reasonMaxChars={profile.limits.rejectionReasonMaxChars}
                    onClose={() => setRejecting(null)}
                    onRejected={() => {
                        const version = rejecting;
                        setRejecting(null);
                        setNotice({ variant: 'success', text: t('agentBuilder.sheet.rejected', { version }) });
                        void mutate();
                        onChanged();
                    }}
                />
            )}
        </Sheet>
    );
}
