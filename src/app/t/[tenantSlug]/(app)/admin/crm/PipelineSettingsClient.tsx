'use client';

/**
 * CRM pipeline stages, the editor (Inflect Business P04.2c). Every pipeline
 * is a card: its open stages in order, each movable up or down, renamable
 * and retirable; its Won and Lost outcomes, renamable only; and its retired
 * stages, read only. Every change names the pipeline version on screen. A
 * change refused as stale reloads the pipelines and says so, so a manager
 * never overwrites a colleague's change without seeing it first.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { ArrowDown, ArrowUp, Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ShadedRow } from '@/components/ui/shaded-row';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import { formatDate } from '@inflect/ui/lib/format-date';
import { crmSend, type CrmSendResult } from '@/lib/crm/send';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { RetireStageModal } from './RetireStageModal';
import { SettingsNameModal } from './SettingsNameModal';
import {
    defaultRetireDestination,
    movedStageOrder,
    openStagesOf,
    outcomeStagesOf,
    replacePipeline,
    type PipelineSettings,
    type PipelineStage,
} from './pipeline-settings-ui';

/** The longest names the server takes (`usecases/crm/pipelines.ts`). */
const PIPELINE_NAME_MAX = 120;
const STAGE_NAME_MAX = 80;

type NameDialog =
    | { mode: 'pipeline' }
    | { mode: 'stage'; pipelineId: string }
    | { mode: 'rename'; pipelineId: string; stage: PipelineStage };

type Notice = { variant: 'success' | 'warning' | 'error'; text: string };

export function PipelineSettingsClient({ initial }: { initial: PipelineSettings[] }) {
    const t = useTranslations('modules');
    const apiUrl = useTenantApiUrl();
    const read = useTenantSWR<{ items: PipelineSettings[] }>('/crm/pipelines', {
        fallbackData: { items: initial },
    });
    const pipelines = read.data?.items ?? initial;
    const [busy, setBusy] = useState<string | null>(null);
    const [notice, setNotice] = useState<Notice | null>(null);
    const [nameDialog, setNameDialog] = useState<NameDialog | null>(null);
    const [retiring, setRetiring] = useState<{ pipelineId: string; stage: PipelineStage } | null>(null);
    // A fresh dialog per opening, so it never shows the last one's name.
    const [dialogKey, setDialogKey] = useState(0);

    const latest = (pipelineId: string) => pipelines.find((p) => p.id === pipelineId) ?? null;

    function keep(next: PipelineSettings) {
        void read.mutate({ items: replacePipeline(pipelines, next) }, { revalidate: false });
    }

    /**
     * What a refusal means on this screen: a stale version reloads the
     * pipelines and asks for the change again; anything else is the server's
     * own sentence.
     */
    async function refusalText(result: Extract<CrmSendResult<unknown>, { ok: false }>): Promise<string> {
        if (result.reason === 'CRM_STALE_VERSION') {
            await read.mutate();
            return t('crm.settings.stale');
        }
        return result.message;
    }

    async function send<T>(
        pipelineId: string | null,
        path: string,
        method: 'POST' | 'PATCH' | 'PUT',
        body: unknown,
    ): Promise<CrmSendResult<T>> {
        setBusy(pipelineId ?? 'new');
        setNotice(null);
        const result = await crmSend<T>(apiUrl(path), method, body, t('crm.settings.saveFailed'));
        setBusy(null);
        return result;
    }

    async function move(pipeline: PipelineSettings, stage: PipelineStage, delta: -1 | 1) {
        const order = movedStageOrder(openStagesOf(pipeline), stage.id, delta);
        if (!order) return;
        const result = await send<PipelineSettings>(pipeline.id, `/admin/crm/pipelines/${pipeline.id}/stage-order`, 'PUT', {
            stageIds: order,
            expectedVersion: pipeline.version,
        });
        if (result.ok) keep(result.body);
        else setNotice({ variant: result.reason === 'CRM_STALE_VERSION' ? 'warning' : 'error', text: await refusalText(result) });
    }

    async function saveName(dialog: NameDialog, name: string): Promise<string | null> {
        let result: CrmSendResult<PipelineSettings>;
        if (dialog.mode === 'pipeline') {
            result = await send<PipelineSettings>(null, '/admin/crm/pipelines', 'POST', { name });
        } else {
            const pipeline = latest(dialog.pipelineId);
            if (!pipeline) return t('crm.settings.saveFailed');
            result =
                dialog.mode === 'stage'
                    ? await send<PipelineSettings>(pipeline.id, `/admin/crm/pipelines/${pipeline.id}/stages`, 'POST', {
                          name,
                          expectedVersion: pipeline.version,
                      })
                    : await send<PipelineSettings>(pipeline.id, `/admin/crm/stages/${dialog.stage.id}`, 'PATCH', {
                          name,
                          expectedVersion: pipeline.version,
                      });
        }
        if (!result.ok) return refusalText(result);
        keep(result.body);
        setNameDialog(null);
        setNotice({ variant: 'success', text: t('crm.settings.saved') });
        return null;
    }

    async function retire(pipelineId: string, stage: PipelineStage, destination: string | null): Promise<string | null> {
        const pipeline = latest(pipelineId);
        if (!pipeline) return t('crm.settings.saveFailed');
        const result = await send<{ pipeline: PipelineSettings; migratedDeals: number }>(
            pipeline.id,
            `/admin/crm/stages/${stage.id}/retire`,
            'POST',
            { expectedVersion: pipeline.version, moveDealsToStageId: destination },
        );
        if (!result.ok) return refusalText(result);
        keep(result.body.pipeline);
        setRetiring(null);
        const to = pipeline.stages.find((s) => s.id === destination)?.name ?? '';
        setNotice({
            variant: 'success',
            text:
                result.body.migratedDeals > 0
                    ? t('crm.settings.retiredWithDeals', { name: stage.name, count: result.body.migratedDeals, to })
                    : t('crm.settings.retired', { name: stage.name }),
        });
        return null;
    }

    function openNameDialog(dialog: NameDialog) {
        setDialogKey((k) => k + 1);
        setNameDialog(dialog);
    }

    const dialogWords = nameDialog
        ? nameDialog.mode === 'pipeline'
            ? { title: t('crm.settings.newPipelineTitle'), description: t('crm.settings.newPipelineDescription'), initial: '', max: PIPELINE_NAME_MAX }
            : nameDialog.mode === 'stage'
              ? { title: t('crm.settings.newStageTitle'), description: t('crm.settings.newStageDescription'), initial: '', max: STAGE_NAME_MAX }
              : {
                    title: t('crm.settings.renameTitle', { name: nameDialog.stage.name }),
                    description: t('crm.settings.renameDescription'),
                    initial: nameDialog.stage.name,
                    max: STAGE_NAME_MAX,
                }
        : null;
    const retiringPipeline = retiring ? latest(retiring.pipelineId) : null;
    const retiringOthers = retiring && retiringPipeline ? openStagesOf(retiringPipeline).filter((s) => s.id !== retiring.stage.id) : [];

    return (
        <div className="space-y-section" data-testid="crm-pipeline-settings">
            <div className="flex flex-wrap items-center justify-between gap-default">
                {notice ? (
                    <InlineNotice variant={notice.variant} className="flex-1">
                        <span data-testid="crm-settings-notice">{notice.text}</span>
                    </InlineNotice>
                ) : (
                    <span />
                )}
                <Button
                    variant="secondary"
                    icon={<Plus />}
                    onClick={() => openNameDialog({ mode: 'pipeline' })}
                    disabled={busy !== null}
                    id="crm-new-pipeline"
                >
                    {t('crm.settings.newPipeline')}
                </Button>
            </div>

            {pipelines.map((pipeline) => {
                const open = openStagesOf(pipeline);
                const outcomes = outcomeStagesOf(pipeline);
                const working = busy !== null;
                return (
                    <Card key={pipeline.id} className="space-y-default" data-testid="crm-pipeline-card" id={`crm-pipeline-${pipeline.id}`}>
                        <div className="flex flex-wrap items-center justify-between gap-default">
                            <div className="flex flex-wrap items-center gap-tight">
                                <Heading level={2}>{pipeline.name}</Heading>
                                {pipeline.isDefault && <StatusBadge variant="info">{t('crm.settings.default')}</StatusBadge>}
                            </div>
                            <Button
                                variant="secondary"
                                icon={<Plus />}
                                onClick={() => openNameDialog({ mode: 'stage', pipelineId: pipeline.id })}
                                disabled={working}
                                data-testid="crm-add-stage"
                            >
                                {t('crm.settings.addStage')}
                            </Button>
                        </div>

                        <section className="space-y-tight" aria-label={t('crm.settings.openStages')}>
                            <Heading level={3}>{t('crm.settings.openStages')}</Heading>
                            <ol className="space-y-tight">
                                {open.map((stage, index) => (
                                    <ShadedRow
                                        as="li"
                                        key={stage.id}
                                        padding="none"
                                        className="flex flex-wrap items-center gap-tight px-3 py-2"
                                        data-testid="crm-open-stage"
                                    >
                                        <span className="min-w-0 flex-1 break-words text-sm font-medium">{stage.name}</span>
                                        <div className="flex flex-wrap items-center gap-tight">
                                            <Button
                                                variant="ghost"
                                                size="icon"
                                                aria-label={t('crm.settings.moveUp', { name: stage.name })}
                                                disabled={working || index === 0}
                                                onClick={() => void move(pipeline, stage, -1)}
                                            >
                                                <ArrowUp className="h-4 w-4" />
                                            </Button>
                                            <Button
                                                variant="ghost"
                                                size="icon"
                                                aria-label={t('crm.settings.moveDown', { name: stage.name })}
                                                disabled={working || index === open.length - 1}
                                                onClick={() => void move(pipeline, stage, 1)}
                                            >
                                                <ArrowDown className="h-4 w-4" />
                                            </Button>
                                            <Button
                                                variant="ghost"
                                                aria-label={t('crm.settings.renameLabel', { name: stage.name })}
                                                disabled={working}
                                                onClick={() => openNameDialog({ mode: 'rename', pipelineId: pipeline.id, stage })}
                                            >
                                                {t('crm.settings.rename')}
                                            </Button>
                                            <Button
                                                variant="ghost"
                                                aria-label={t('crm.settings.retireLabel', { name: stage.name })}
                                                disabled={working || open.length <= 1}
                                                onClick={() => setRetiring({ pipelineId: pipeline.id, stage })}
                                            >
                                                {t('crm.settings.retire')}
                                            </Button>
                                        </div>
                                    </ShadedRow>
                                ))}
                            </ol>
                        </section>

                        <section className="space-y-tight" aria-label={t('crm.settings.outcomes')}>
                            <Heading level={3}>{t('crm.settings.outcomes')}</Heading>
                            <p className="text-sm text-content-muted">{t('crm.settings.outcomesHint')}</p>
                            <ul className="space-y-tight">
                                {outcomes.map((stage) => (
                                    <ShadedRow
                                        as="li"
                                        key={stage.id}
                                        padding="none"
                                        className="flex flex-wrap items-center gap-tight px-3 py-2"
                                        data-testid="crm-outcome-stage"
                                    >
                                        <span className="min-w-0 flex-1 break-words text-sm font-medium">{stage.name}</span>
                                        <StatusBadge variant={stage.kind === 'WON' ? 'success' : 'neutral'}>
                                            {t(stage.kind === 'WON' ? 'crm.settings.kindWon' : 'crm.settings.kindLost')}
                                        </StatusBadge>
                                        <Button
                                            variant="ghost"
                                            aria-label={t('crm.settings.renameLabel', { name: stage.name })}
                                            disabled={working}
                                            onClick={() => openNameDialog({ mode: 'rename', pipelineId: pipeline.id, stage })}
                                        >
                                            {t('crm.settings.rename')}
                                        </Button>
                                    </ShadedRow>
                                ))}
                            </ul>
                        </section>

                        {pipeline.retiredStages.length > 0 && (
                            <section className="space-y-tight" aria-label={t('crm.settings.retiredStages')}>
                                <Heading level={3}>{t('crm.settings.retiredStages')}</Heading>
                                <p className="text-sm text-content-muted">{t('crm.settings.retiredHint')}</p>
                                <ul className="space-y-tight" data-testid="crm-retired-stages">
                                    {pipeline.retiredStages.map((stage) => (
                                        <li key={stage.id} className="flex flex-wrap items-center gap-tight text-sm">
                                            <span className="min-w-0 flex-1 break-words">{stage.name}</span>
                                            {stage.retiredAt && (
                                                <span className="text-content-muted">
                                                    {t('crm.settings.retiredOn', { date: formatDate(stage.retiredAt) })}
                                                </span>
                                            )}
                                        </li>
                                    ))}
                                </ul>
                            </section>
                        )}
                    </Card>
                );
            })}

            {nameDialog && dialogWords && (
                <SettingsNameModal
                    key={dialogKey}
                    open
                    title={dialogWords.title}
                    description={dialogWords.description}
                    label={t('crm.settings.nameLabel')}
                    initialName={dialogWords.initial}
                    maxLength={dialogWords.max}
                    onClose={() => setNameDialog(null)}
                    onSubmit={(name) => saveName(nameDialog, name)}
                />
            )}
            {retiring && retiringPipeline && (
                <RetireStageModal
                    key={retiring.stage.id}
                    open
                    stage={retiring.stage}
                    destinations={retiringOthers}
                    defaultDestination={defaultRetireDestination(openStagesOf(retiringPipeline), retiring.stage.id)}
                    onClose={() => setRetiring(null)}
                    onSubmit={(destination) => retire(retiring.pipelineId, retiring.stage, destination)}
                />
            )}
        </div>
    );
}
