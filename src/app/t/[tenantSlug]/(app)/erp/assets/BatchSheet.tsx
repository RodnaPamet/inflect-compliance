'use client';

/**
 * One month's depreciation (Inflect Business P18), beside the list: its two
 * totals, who may take the next step, and every line. Approving posts the
 * accounting total at the month's last day; it is never offered to the person
 * who prepared the batch.
 */
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { useToast } from '@/components/ui/hooks';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ShadedRow } from '@/components/ui/shaded-row';
import { Sheet } from '@/components/ui/sheet';
import { StatusBadge } from '@/components/ui/status-badge';
import { createColumns, DataTable } from '@/components/ui/table';
import { Heading } from '@/components/ui/typography';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import {
    assetMoney,
    assetNumberText,
    closedReasonKey,
    depreciationLinesPath,
    depreciationRunPath,
    depreciationSteps,
    depreciationVariant,
    type AssetViewer,
    type DepreciationLineRow,
    type DepreciationRunWire,
} from '@/lib/erp/assets/register-ui';
import { useTenantContext } from '@/lib/tenant-context-provider';
import { CloseModal } from './CloseModal';
import { StepModal } from './StepModal';
import { useAssetPages } from './use-asset-pages';

const linesOf = (page: DepreciationRunWire) => page.lines;

export function BatchSheet({ bookId, runId, viewer, onClose, onChanged }: { bookId: string; runId: string; viewer: AssetViewer; onClose: () => void; onChanged: () => void }) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const toast = useToast();
    const { tenantSlug } = useTenantContext();
    const [dialog, setDialog] = useState<'approve' | 'discard' | null>(null);
    const read = useAssetPages<DepreciationLineRow, DepreciationRunWire>(depreciationLinesPath(bookId, runId), linesOf);
    const run = read.first;
    const again = () => {
        read.reread();
        onChanged();
    };
    const stale = () => {
        setDialog(null);
        toast.error(t('erp.assetRegister.refusal.ERP_STALE_VERSION'));
        again();
    };
    const done = (message: string) => {
        setDialog(null);
        toast.success(message);
        again();
    };
    const steps = run ? depreciationSteps(run, viewer) : null;
    const title = run ? t('erp.assetRegister.batch.title', { period: run.periodCode, number: run.runNo }) : t('erp.assetRegister.batch.titleLoading');

    const columns = useMemo(
        () =>
            createColumns<DepreciationLineRow>([
                {
                    id: 'asset',
                    header: t('erp.assetRegister.register.colAsset'),
                    cell: ({ row }) => (
                        <span className="flex flex-col">
                            <span className="text-content-emphasis">{row.original.assetLabel}</span>
                            <span className="text-xs text-content-muted">
                                {t('erp.assetRegister.batch.component', {
                                    asset: assetNumberText(row.original.assetNumber), number: row.original.componentNo, label: row.original.componentLabel,
                                })}
                            </span>
                        </span>
                    ),
                },
                { id: 'purpose', header: t('erp.assetRegister.batch.colPurpose'), cell: ({ row }) => t(`erp.assetRegister.purpose.${row.original.purpose}`) },
                {
                    id: 'amount',
                    header: t('erp.assetRegister.batch.colAmount'),
                    cell: ({ row }) => <span className="whitespace-nowrap tabular-nums">{assetMoney(row.original.amountMinor, run?.currency ?? 'EUR', locale)}</span>,
                },
                {
                    id: 'cumulative',
                    header: t('erp.assetRegister.batch.colCumulative'),
                    cell: ({ row }) => <span className="whitespace-nowrap tabular-nums text-content-muted">{assetMoney(row.original.cumulativeMinor, run?.currency ?? 'EUR', locale)}</span>,
                },
            ]),
        [t, locale, run?.currency],
    );

    return (
        <Sheet open onOpenChange={(next) => !next && onClose()} size="lg" title={title}>
            <Sheet.Header title={title} description={t('erp.assetRegister.batch.description')} />
            <Sheet.Body>
                {!run ? (
                    read.failed ? (
                        <InlineNotice variant="error">{t('erp.assetRegister.batch.loadFailed')}</InlineNotice>
                    ) : (
                        <p className="text-sm text-content-muted">{t('erp.assetRegister.loading')}</p>
                    )
                ) : (
                    <div className="space-y-section" id="erp-depreciation-batch">
                        <div className="space-y-default">
                            <div className="flex flex-wrap items-center gap-compact">
                                <StatusBadge variant={depreciationVariant(run.runStatus)}>{t(`erp.assetRegister.runStatus.${run.runStatus}`)}</StatusBadge>
                                {run.approvedAt && <span className="text-sm text-content-muted">{t('erp.assetRegister.batch.approvedAt', { at: formatDateTime(run.approvedAt) })}</span>}
                                {run.approvedAlone && <StatusBadge variant="warning">{t('erp.assetRegister.approvedAlone')}</StatusBadge>}
                                {run.closedCode && <span className="text-sm text-content-muted">{t(`erp.assetRegister.reason.${closedReasonKey(run.closedCode)}`)}</span>}
                            </div>
                            {run.runStatus === 'PREPARED' && (
                                <InlineNotice variant={steps?.ownWork ? 'warning' : 'info'} id="erp-depreciation-batch-stands">
                                    {t(steps?.ownWork ? 'erp.assetRegister.batch.ownWork' : 'erp.assetRegister.batch.waits')}
                                </InlineNotice>
                            )}
                            {(steps?.approve || steps?.discard) && (
                                <div className="flex flex-wrap gap-compact">
                                    {steps.approve && (
                                        <Button variant="secondary" onClick={() => setDialog('approve')} id="erp-depreciation-approve">
                                            {t('erp.assetRegister.batch.approve')}
                                        </Button>
                                    )}
                                    {steps.discard && (
                                        <Button variant="destructive" onClick={() => setDialog('discard')} id="erp-depreciation-discard">
                                            {t('erp.assetRegister.batch.discard')}
                                        </Button>
                                    )}
                                </div>
                            )}
                        </div>
                        <ShadedRow>
                            <dl className="grid grid-cols-1 gap-compact text-sm md:grid-cols-2">
                                <div>
                                    <dt className="text-content-muted">{t('erp.assetRegister.batch.bookTotal')}</dt>
                                    <dd className="tabular-nums text-content-emphasis">{assetMoney(run.bookTotalMinor, run.currency, locale)}</dd>
                                </div>
                                <div>
                                    <dt className="text-content-muted">{t('erp.assetRegister.batch.taxTotal')}</dt>
                                    <dd className="tabular-nums text-content-emphasis">{assetMoney(run.taxTotalMinor, run.currency, locale)}</dd>
                                </div>
                                <div>
                                    <dt className="text-content-muted">{t('erp.assetRegister.journal')}</dt>
                                    <dd>
                                        {run.journalId ? (
                                            <Link href={`/t/${tenantSlug}/erp/journals/${run.journalId}`} className="font-medium text-content-info hover:underline" id="erp-depreciation-journal">
                                                {t('erp.assetRegister.openJournal')}
                                            </Link>
                                        ) : (
                                            <span className="text-content-muted">{t(run.runStatus === 'POSTED' ? 'erp.assetRegister.batch.nothingPosted' : 'erp.assetRegister.batch.notPosted')}</span>
                                        )}
                                    </dd>
                                </div>
                            </dl>
                        </ShadedRow>
                        <section className="space-y-default" aria-label={t('erp.assetRegister.batch.lines')}>
                            <Heading level={3}>{t('erp.assetRegister.batch.lines')}</Heading>
                            <DataTable<DepreciationLineRow>
                                data={[...read.rows]}
                                columns={columns}
                                getRowId={(r) => r.id}
                                selectionEnabled={false}
                                resourceName={() => t('erp.assetRegister.batch.lines')}
                                emptyState={<p className="text-sm text-content-muted">{t('erp.assetRegister.batch.noLines')}</p>}
                                data-testid="erp-depreciation-lines-table"
                            />
                            {read.hasMore && (
                                <div className="flex justify-center">
                                    <Button variant="secondary" onClick={() => void read.showMore()} loading={read.loadingMore} disabled={read.loadingMore} id="erp-depreciation-lines-more">
                                        {t('erp.assetRegister.showMore')}
                                    </Button>
                                </div>
                            )}
                        </section>
                    </div>
                )}
            </Sheet.Body>
            {dialog === 'approve' && run && (
                <StepModal
                    act="approveBatch"
                    path={`${depreciationRunPath(bookId, runId)}/approve`}
                    expectedVersion={run.version}
                    alone={steps?.alone}
                    onClose={() => setDialog(null)}
                    onStale={stale}
                    // A batch whose figures moved is discarded by the refusal itself.
                    onRefused={(reason) => reason === 'ERP_DEPRECIATION_CHANGED' && again()}
                    onDone={() => done(t('erp.assetRegister.depreciation.approved'))}
                />
            )}
            {dialog === 'discard' && run && (
                <CloseModal
                    act="discardBatch"
                    path={`${depreciationRunPath(bookId, runId)}/discard`}
                    expectedVersion={run.version}
                    onClose={() => setDialog(null)}
                    onStale={stale}
                    onDone={() => done(t('erp.assetRegister.batch.discarded'))}
                />
            )}
        </Sheet>
    );
}
