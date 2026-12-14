'use client';

/**
 * One deal beside the board or the list (Inflect Business P04.3): its
 * account, amount, owner, expected close and outcome, its quotes (P06.3c),
 * and its stage history newest first. A person who may work it moves it,
 * changes it, or corrects its latest move (a compensating change with a
 * recorded reason; the history is never rewritten). The deal is read from
 * the API, so the sheet shows the deal as the server holds it, and it is read
 * again after every move.
 */
import { Heading } from '@/components/ui/typography';
import { useEffect, useMemo } from 'react';
import Link from 'next/link';
import { useLocale } from 'next-intl';
import { ArrowRightLeft, Pencil, Undo2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Sheet } from '@/components/ui/sheet';
import { ShadedRow } from '@/components/ui/shaded-row';
import { StatusBadge } from '@/components/ui/status-badge';
import { formatDate, formatDateTime } from '@inflect/ui/lib/format-date';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useCrmHref, useCrmT } from '../_shared/use-crm-ui';
import { DealQuotes } from './DealQuotes';
import {
    dealRowOf,
    formatDealAmount,
    STAGE_KIND_VARIANT,
    type CrmDealRow,
    type CrmPipelineRow,
    type CrmStageChangeRow,
    type CrmStageRow,
} from './deal-ui';

interface DealResponse {
    deal: Parameters<typeof dealRowOf>[0];
    history: CrmStageChangeRow[];
    historyTruncated: boolean;
}

/** The change a correction may undo: the deal's latest move, back to a stage that still takes deals. */
export function correctableChange(
    deal: CrmDealRow,
    history: readonly CrmStageChangeRow[],
    liveStages: ReadonlyMap<string, CrmStageRow>,
): { change: CrmStageChangeRow; to: CrmStageRow } | null {
    const latest = history[0];
    if (!latest || latest.kind === 'CREATED' || latest.toVersion !== deal.version || !latest.fromStageId) return null;
    const to = liveStages.get(latest.fromStageId);
    return to ? { change: latest, to } : null;
}

export function DealSheet({
    dealId,
    pipelines,
    refreshToken,
    ownerName,
    onClose,
    onMove,
    onCorrect,
    onEdit,
}: {
    dealId: string;
    /** Every pipeline, retired stages included, to name the stages of the history. */
    pipelines: readonly CrmPipelineRow[];
    /** Changes whenever a move of any deal is recorded, so the sheet reads its deal again. */
    refreshToken: number;
    ownerName: (userId: string | null) => string | null;
    onClose: () => void;
    onMove: (deal: CrmDealRow) => void;
    onCorrect: (deal: CrmDealRow, changeId: string, to: CrmStageRow) => void;
    onEdit: (deal: CrmDealRow) => void;
}) {
    const t = useCrmT();
    const href = useCrmHref();
    const locale = useLocale();
    const { data, error, mutate } = useTenantSWR<DealResponse>(`/crm/deals/${dealId}`);

    useEffect(() => {
        if (refreshToken > 0) void mutate();
    }, [refreshToken, mutate]);

    const stageName = useMemo(() => {
        const names = new Map<string, string>();
        for (const p of pipelines) for (const s of [...p.stages, ...p.retiredStages]) names.set(s.id, s.name);
        return (id: string | null) => (id ? names.get(id) ?? t('crm.deals.history.unknownStage') : null);
    }, [pipelines, t]);
    const liveStages = useMemo(() => new Map(pipelines.flatMap((p) => p.stages.map((s) => [s.id, s] as const))), [pipelines]);

    const deal = data ? dealRowOf(data.deal) : null;
    const correction = deal && data ? correctableChange(deal, data.history, liveStages) : null;
    const title = deal?.title ?? t('crm.deals.sheet.loading');

    return (
        <Sheet open onOpenChange={(open) => !open && onClose()} size="md" title={title}>
            <Sheet.Header title={title} description={deal ? deal.accountName : undefined} />
            <Sheet.Body>
                <div className="space-y-section" id="crm-deal-sheet" data-testid="crm-deal-sheet">
                    {error && !data && (
                        <InlineNotice variant="error" id="crm-deal-sheet-error">
                            {t('crm.deals.sheet.loadFailed')}
                        </InlineNotice>
                    )}
                    {!data && !error && <p className="text-sm text-content-muted">{t('crm.deals.sheet.loading')}</p>}
                    {deal && data && (
                        <>
                            {deal.canWork && (
                                <div className="flex flex-wrap gap-compact">
                                    <Button variant="secondary" size="sm" icon={<ArrowRightLeft />} onClick={() => onMove(deal)} id="crm-deal-sheet-move">
                                        {t('crm.deals.move.action')}
                                    </Button>
                                    <Button variant="secondary" size="sm" icon={<Pencil />} onClick={() => onEdit(deal)} id="crm-deal-sheet-edit">
                                        {t('crm.deals.sheet.edit')}
                                    </Button>
                                    {correction && (
                                        <Button
                                            variant="secondary"
                                            size="sm"
                                            icon={<Undo2 />}
                                            onClick={() => onCorrect(deal, correction.change.id, correction.to)}
                                            id="crm-deal-sheet-correct"
                                        >
                                            {t('crm.deals.sheet.correct')}
                                        </Button>
                                    )}
                                </div>
                            )}
                            <dl className="grid grid-cols-1 gap-x-4 gap-y-2 text-sm md:grid-cols-[auto_1fr]">
                                <dt className="text-content-muted">{t('crm.deals.field.account')}</dt>
                                <dd>
                                    <Link href={href(`crm/accounts/${deal.accountId}`)} className="text-content-info hover:underline" id="crm-deal-sheet-account">
                                        {deal.accountName}
                                    </Link>
                                </dd>
                                <dt className="text-content-muted">{t('crm.deals.field.stage')}</dt>
                                <dd className="flex flex-wrap items-center gap-compact">
                                    <span>{deal.stageName}</span>
                                    <StatusBadge variant={STAGE_KIND_VARIANT[deal.stageKind]} size="sm">
                                        {t(`crm.deals.kind.${deal.stageKind}`)}
                                    </StatusBadge>
                                </dd>
                                <dt className="text-content-muted">{t('crm.deals.field.amount')}</dt>
                                <dd className="font-semibold tabular-nums" id="crm-deal-sheet-amount">
                                    {formatDealAmount(deal.amount, deal.currency, locale)}
                                </dd>
                                <dt className="text-content-muted">{t('crm.deals.field.owner')}</dt>
                                <dd>{ownerName(deal.ownerUserId) ?? t('crm.common.noOwner')}</dd>
                                <dt className="text-content-muted">{t('crm.deals.field.expectedClose')}</dt>
                                <dd>{deal.expectedCloseDate ? formatDate(deal.expectedCloseDate) : t('crm.deals.noDate')}</dd>
                                {deal.lostReason && (
                                    <>
                                        <dt className="text-content-muted">{t('crm.deals.field.lostReason')}</dt>
                                        <dd>{t(`crm.deals.lostReason.${deal.lostReason}`)}</dd>
                                    </>
                                )}
                                {deal.closedAt && (
                                    <>
                                        <dt className="text-content-muted">{t('crm.deals.field.closedAt')}</dt>
                                        <dd>{formatDate(deal.closedAt)}</dd>
                                    </>
                                )}
                                <dt className="text-content-muted">{t('crm.deals.field.created')}</dt>
                                <dd>{formatDate(deal.createdAt)}</dd>
                            </dl>
                            <DealQuotes deal={deal} />
                            <section aria-labelledby="crm-deal-history-title" className="space-y-default">
                                <Heading level={3} id="crm-deal-history-title">
                                    {t('crm.deals.history.title')}
                                </Heading>
                                <ol className="space-y-compact" id="crm-deal-history">
                                    {data.history.map((change) => (
                                        <ShadedRow as="li" key={change.id} className="space-y-tight text-sm">
                                            <p className="font-medium text-content-default">
                                                {change.fromStageId
                                                    ? t('crm.deals.history.moved', {
                                                          from: stageName(change.fromStageId) ?? '',
                                                          to: stageName(change.toStageId) ?? '',
                                                      })
                                                    : t('crm.deals.history.created', { to: stageName(change.toStageId) ?? '' })}
                                            </p>
                                            <p className="text-xs text-content-muted">
                                                {t(`crm.deals.history.kind.${change.kind}`)} · {formatDateTime(change.createdAt)}
                                                {change.actorUserId ? ` · ${ownerName(change.actorUserId) ?? ''}` : ''}
                                            </p>
                                            {change.lostReason && (
                                                <p className="text-xs text-content-muted">{t(`crm.deals.lostReason.${change.lostReason}`)}</p>
                                            )}
                                            {change.moveNote && <p className="whitespace-pre-wrap break-words text-content-default">{change.moveNote}</p>}
                                        </ShadedRow>
                                    ))}
                                </ol>
                                {data.historyTruncated && <p className="text-xs text-content-muted">{t('crm.deals.history.truncated')}</p>}
                            </section>
                        </>
                    )}
                </div>
            </Sheet.Body>
        </Sheet>
    );
}
