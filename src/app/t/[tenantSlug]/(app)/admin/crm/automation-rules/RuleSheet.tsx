'use client';

/**
 * One rule beside the list (Inflect Business P11.3a2): its state, the person
 * it acts as, what its revision in force does, every revision, its latest
 * runs and the follow-ups it made, each linked to its deal and its task. A
 * sales manager changes it (a changed configuration is a new revision),
 * turns it on, pauses it and archives it (final). A stale refusal reads the
 * rule again and asks the person to act again.
 */
import Link from 'next/link';
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Archive, Pause, Pencil, Play } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ShadedRow } from '@/components/ui/shaded-row';
import { Sheet } from '@/components/ui/sheet';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import { useTenantMembers } from '@/components/ui/user-combobox';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import type { CrmAutomationRuleStatus } from '@/lib/crm/automation-rules';
import { crmSend } from '@/lib/crm/send';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantApiUrl, useTenantContext } from '@/lib/tenant-context-provider';
import { ArchiveRuleDialog } from './ArchiveRuleDialog';
import { RuleFormModal, type PipelineOption } from './RuleFormModal';
import {
    RULE_STATUS_VARIANT,
    RUN_OUTCOME_VARIANT,
    rulePath,
    ruleStatusPath,
    runOutcomeOf,
    statusMovesFrom,
    type RuleChangeWire,
    type RuleDetailWire,
} from './automation-rule-ui';

type Notice = { variant: 'success' | 'warning' | 'error'; text: string };

export function RuleSheet({
    ruleId,
    pipelines,
    onClose,
    onChanged,
}: {
    ruleId: string;
    pipelines: PipelineOption[];
    onClose: () => void;
    /** A change was recorded: the list reads again. */
    onChanged: () => void;
}) {
    const t = useTranslations('modules');
    const apiUrl = useTenantApiUrl();
    const { tenantSlug } = useTenantContext();
    const roster = useTenantMembers(tenantSlug);
    const { data, error, mutate } = useTenantSWR<RuleDetailWire>(rulePath(ruleId));
    const [busy, setBusy] = useState<CrmAutomationRuleStatus | null>(null);
    const [editing, setEditing] = useState(false);
    const [archiving, setArchiving] = useState(false);
    const [notice, setNotice] = useState<Notice | null>(null);
    const rule = data ?? null;
    const title = rule?.label ?? t('crm.settings.automation.loading');

    const memberName = (id: string | null) => {
        if (!id) return t('crm.common.unknownMember');
        const m = (roster.data ?? []).find((r) => r.id === id);
        return m?.name?.trim() || m?.email || t('crm.common.unknownMember');
    };
    const pipelineName = (id: string | null) =>
        id === null
            ? t('crm.settings.automation.everyPipeline')
            : (pipelines.find((p) => p.id === id)?.name ?? t('crm.settings.automation.pipelineGone'));

    async function reloadStale() {
        await mutate();
        setNotice({ variant: 'warning', text: t('crm.settings.automation.stale') });
    }

    async function moveTo(status: CrmAutomationRuleStatus) {
        if (!rule) return;
        setBusy(status);
        setNotice(null);
        const result = await crmSend<RuleChangeWire>(apiUrl(ruleStatusPath(rule.id)), 'PUT', { status }, t('crm.settings.saveFailed'));
        setBusy(null);
        setArchiving(false);
        if (result.ok) {
            await mutate(result.body.rule, { revalidate: false });
            setNotice({ variant: 'success', text: t(`crm.settings.automation.moved.${status}` as Parameters<typeof t>[0], { name: result.body.rule.label }) });
            onChanged();
        } else if (result.reason === 'CRM_STALE_VERSION') {
            await reloadStale();
        } else {
            setNotice({ variant: 'error', text: result.message });
        }
    }

    const moves = rule ? statusMovesFrom(rule.status) : [];
    const config = rule?.current.config ?? null;

    return (
        <Sheet open onOpenChange={(next) => !next && busy === null && onClose()} size="lg" title={title}>
            <Sheet.Header
                title={title}
                description={rule ? t('crm.settings.automation.sheetDesc', { revision: rule.current.revision }) : undefined}
            />
            <Sheet.Body>
                {error && !rule ? (
                    <InlineNotice variant="error" id="crm-automation-sheet-error">
                        {t('crm.common.loadFailed')}
                    </InlineNotice>
                ) : !rule || !config ? (
                    <p className="text-sm text-content-muted">{t('crm.settings.automation.loading')}</p>
                ) : (
                    <div className="space-y-section" id="crm-automation-sheet">
                        {notice && (
                            <InlineNotice variant={notice.variant} id="crm-automation-sheet-notice">
                                {notice.text}
                            </InlineNotice>
                        )}

                        <section className="space-y-default" aria-labelledby="crm-automation-status-heading">
                            <Heading level={3} id="crm-automation-status-heading">
                                {t('crm.settings.automation.statusHeading')}
                            </Heading>
                            <div className="flex flex-wrap items-center gap-tight">
                                <StatusBadge variant={RULE_STATUS_VARIANT[rule.status]} size="sm">
                                    {t(`crm.settings.automation.status.${rule.status}` as Parameters<typeof t>[0])}
                                </StatusBadge>
                            </div>
                            <p className="text-sm text-content-muted">
                                {t(`crm.settings.automation.statusBody.${rule.status}` as Parameters<typeof t>[0])}
                            </p>
                            {rule.status === 'ENABLED' && !rule.authorMayFire && (
                                <InlineNotice variant="warning" id="crm-automation-sheet-author">
                                    {t('crm.settings.automation.authorStopped', { name: memberName(rule.authorUserId) })}
                                </InlineNotice>
                            )}
                            <dl className="grid gap-compact text-sm md:grid-cols-[auto_1fr]">
                                <dt className="text-content-muted">{t('crm.settings.automation.authorLabel')}</dt>
                                <dd className="text-content-default" id="crm-automation-sheet-author-name">
                                    {memberName(rule.authorUserId)}
                                </dd>
                                <dt className="text-content-muted">{t('crm.settings.automation.createdLabel')}</dt>
                                <dd className="text-content-default">{formatDateTime(rule.createdAt)}</dd>
                                <dt className="text-content-muted">{t('crm.settings.automation.lastFiredLabel')}</dt>
                                <dd className="text-content-default">
                                    {rule.lastTriggeredAt ? formatDateTime(rule.lastTriggeredAt) : t('crm.settings.automation.neverFired')}
                                </dd>
                            </dl>
                            {moves.length > 0 && (
                                <div className="flex flex-wrap items-center gap-compact">
                                    {moves.includes('ENABLED') && (
                                        <Button
                                            variant="secondary"
                                            size="sm"
                                            icon={<Play />}
                                            loading={busy === 'ENABLED'}
                                            disabled={busy !== null}
                                            onClick={() => void moveTo('ENABLED')}
                                            id="crm-automation-enable"
                                        >
                                            {t('crm.settings.automation.enable')}
                                        </Button>
                                    )}
                                    {moves.includes('PAUSED') && (
                                        <Button
                                            variant="secondary"
                                            size="sm"
                                            icon={<Pause />}
                                            loading={busy === 'PAUSED'}
                                            disabled={busy !== null}
                                            onClick={() => void moveTo('PAUSED')}
                                            id="crm-automation-pause"
                                        >
                                            {t('crm.settings.automation.pause')}
                                        </Button>
                                    )}
                                    {moves.includes('ARCHIVED') && (
                                        <Button
                                            variant="secondary"
                                            size="sm"
                                            icon={<Archive />}
                                            disabled={busy !== null}
                                            onClick={() => setArchiving(true)}
                                            id="crm-automation-archive"
                                        >
                                            {t('crm.settings.automation.archive')}
                                        </Button>
                                    )}
                                </div>
                            )}
                        </section>

                        <section className="space-y-default" aria-labelledby="crm-automation-config-heading">
                            <div className="flex flex-wrap items-start justify-between gap-default">
                                <Heading level={3} id="crm-automation-config-heading">
                                    {t('crm.settings.automation.configHeading')}
                                </Heading>
                                {rule.status !== 'ARCHIVED' && (
                                    <Button
                                        variant="secondary"
                                        size="sm"
                                        icon={<Pencil />}
                                        disabled={busy !== null}
                                        onClick={() => {
                                            setNotice(null);
                                            setEditing(true);
                                        }}
                                        id="crm-automation-edit"
                                    >
                                        {t('crm.settings.automation.edit')}
                                    </Button>
                                )}
                            </div>
                            <dl className="grid gap-compact text-sm md:grid-cols-[auto_1fr]" id="crm-automation-sheet-config">
                                <dt className="text-content-muted">{t('crm.settings.automation.taskTitleField')}</dt>
                                <dd className="text-content-default">{config.taskTitle}</dd>
                                <dt className="text-content-muted">{t('crm.settings.automation.pipelineField')}</dt>
                                <dd className="text-content-default">{pipelineName(config.pipelineId)}</dd>
                                <dt className="text-content-muted">{t('crm.settings.automation.number.idleDays')}</dt>
                                <dd className="text-content-default">{t('crm.settings.automation.days', { count: config.idleDays })}</dd>
                                <dt className="text-content-muted">{t('crm.settings.automation.number.cooldownDays')}</dt>
                                <dd className="text-content-default">{t('crm.settings.automation.days', { count: config.cooldownDays })}</dd>
                                <dt className="text-content-muted">{t('crm.settings.automation.number.dailyLimit')}</dt>
                                <dd className="text-content-default">{config.dailyLimit}</dd>
                                <dt className="text-content-muted">{t('crm.settings.automation.number.taskDueInDays')}</dt>
                                <dd className="text-content-default">{t('crm.settings.automation.days', { count: config.taskDueInDays })}</dd>
                            </dl>
                        </section>

                        <section className="space-y-default" aria-labelledby="crm-automation-followups-heading">
                            <div className="space-y-tight">
                                <Heading level={3} id="crm-automation-followups-heading">
                                    {t('crm.settings.automation.followUpsHeading')}
                                </Heading>
                                <p className="text-sm text-content-muted">{t('crm.settings.automation.followUpsBody')}</p>
                            </div>
                            {rule.firings.length === 0 ? (
                                <p className="text-sm text-content-muted" id="crm-automation-followups-none">
                                    {t('crm.settings.automation.followUpsNone')}
                                </p>
                            ) : (
                                <ul className="space-y-compact" id="crm-automation-followups">
                                    {rule.firings.map((firing) => (
                                        <ShadedRow as="li" key={firing.id} padding="none">
                                            <div className="flex flex-wrap items-center gap-default p-3 text-sm">
                                                <span className="min-w-0 flex-1 space-y-tight">
                                                    <span className="block text-content-default">
                                                        {t('crm.settings.automation.followUpAt', { when: formatDateTime(firing.createdAt) })}
                                                    </span>
                                                    <span className="block text-content-muted">
                                                        {t('crm.settings.automation.idleSince', { when: formatDateTime(firing.idleSince) })}
                                                    </span>
                                                </span>
                                                <Link
                                                    href={`/t/${tenantSlug}/crm/deals?deal=${encodeURIComponent(firing.dealId)}`}
                                                    className="font-medium text-content-info hover:underline"
                                                    id={`crm-automation-followup-deal-${firing.id}`}
                                                >
                                                    {t('crm.settings.automation.openDeal')}
                                                </Link>
                                                <Link
                                                    href={`/t/${tenantSlug}/crm/tasks?task=${encodeURIComponent(firing.createdTaskId)}`}
                                                    className="font-medium text-content-info hover:underline"
                                                    id={`crm-automation-followup-task-${firing.id}`}
                                                >
                                                    {t('crm.settings.automation.openTask')}
                                                </Link>
                                            </div>
                                        </ShadedRow>
                                    ))}
                                </ul>
                            )}
                        </section>

                        <section className="space-y-default" aria-labelledby="crm-automation-runs-heading">
                            <div className="space-y-tight">
                                <Heading level={3} id="crm-automation-runs-heading">
                                    {t('crm.settings.automation.runsHeading')}
                                </Heading>
                                <p className="text-sm text-content-muted">{t('crm.settings.automation.runsBody')}</p>
                            </div>
                            {rule.runs.length === 0 ? (
                                <p className="text-sm text-content-muted" id="crm-automation-runs-none">
                                    {t('crm.settings.automation.runsNone')}
                                </p>
                            ) : (
                                <ul className="space-y-compact" id="crm-automation-runs">
                                    {rule.runs.map((run) => {
                                        const outcome = runOutcomeOf(run.outcome);
                                        return (
                                            <ShadedRow as="li" key={run.id} padding="none">
                                                <div className="flex flex-wrap items-center gap-default p-3 text-sm">
                                                    <span className="min-w-0 flex-1 space-y-tight">
                                                        <span className="block text-content-default">{formatDateTime(run.startedAt)}</span>
                                                        <span className="block text-content-muted">
                                                            {t('crm.settings.automation.runCounts', {
                                                                considered: run.dealsConsidered,
                                                                emitted: run.eventsEmitted,
                                                                held: run.heldByLimit,
                                                                revision: run.revision,
                                                            })}
                                                        </span>
                                                        {run.truncated && (
                                                            <span className="block text-content-muted">{t('crm.settings.automation.runTruncated')}</span>
                                                        )}
                                                    </span>
                                                    <StatusBadge variant={outcome ? RUN_OUTCOME_VARIANT[outcome] : 'neutral'} size="sm">
                                                        {outcome
                                                            ? t(`crm.settings.automation.runOutcome.${outcome}` as Parameters<typeof t>[0])
                                                            : t('crm.settings.automation.runOutcomeOther')}
                                                    </StatusBadge>
                                                </div>
                                            </ShadedRow>
                                        );
                                    })}
                                </ul>
                            )}
                        </section>

                        <section className="space-y-default" aria-labelledby="crm-automation-revisions-heading">
                            <Heading level={3} id="crm-automation-revisions-heading">
                                {t('crm.settings.automation.revisionsHeading')}
                            </Heading>
                            <ul className="space-y-compact" id="crm-automation-revisions">
                                {rule.revisions.map((revision) => (
                                    <ShadedRow as="li" key={revision.id} padding="none">
                                        <div className="space-y-tight p-3 text-sm">
                                            <span className="block font-semibold text-content-default">
                                                {t('crm.settings.automation.revisionLine', {
                                                    revision: revision.revision,
                                                    when: formatDateTime(revision.createdAt),
                                                    name: memberName(revision.createdByUserId),
                                                })}
                                            </span>
                                            <span className="block text-content-muted">
                                                {t('crm.settings.automation.rowWhat', {
                                                    days: revision.config.idleDays,
                                                    pipeline: pipelineName(revision.config.pipelineId),
                                                })}
                                            </span>
                                            <span className="block text-content-muted">
                                                {t('crm.settings.automation.revisionLimits', {
                                                    cooldown: revision.config.cooldownDays,
                                                    limit: revision.config.dailyLimit,
                                                    due: revision.config.taskDueInDays,
                                                })}
                                            </span>
                                        </div>
                                    </ShadedRow>
                                ))}
                            </ul>
                        </section>
                    </div>
                )}
            </Sheet.Body>
            {rule && editing && (
                <RuleFormModal
                    rule={rule}
                    pipelines={pipelines}
                    onClose={() => setEditing(false)}
                    onDone={(text) => {
                        setEditing(false);
                        setNotice({ variant: 'success', text });
                        void mutate();
                        onChanged();
                    }}
                    onStale={() => {
                        setEditing(false);
                        void reloadStale();
                    }}
                />
            )}
            {rule && (
                <ArchiveRuleDialog open={archiving} setOpen={setArchiving} name={rule.label} onConfirm={() => moveTo('ARCHIVED')} />
            )}
        </Sheet>
    );
}
