'use client';

/**
 * One frozen set of figures (Inflect Business P18): the result before tax,
 * the lines that were still open when it was frozen, what moved since the
 * freeze before it, the lines whose gap was explained, and the trial balance.
 */
import { useMemo } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ShadedRow } from '@/components/ui/shaded-row';
import { Sheet } from '@/components/ui/sheet';
import { SkeletonLine } from '@/components/ui/skeleton';
import { createColumns, DataTable } from '@/components/ui/table';
import { Heading } from '@/components/ui/typography';
import { closeBase, closeMoney, type CloseRunWire, type CloseSnapshotWire } from '@/lib/erp/close/close-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { ExplainedList } from './ExplainedList';
import { FigureList } from './FigureList';

type BalanceRow = CloseSnapshotWire['frozen']['trialBalance'][number];
type Difference = CloseSnapshotWire['differences'][number];

function DifferenceRow({ difference, currency }: { difference: Difference; currency: string }) {
    const t = useTranslations('modules');
    const locale = useLocale();
    if (difference.kind === 'SOURCE') {
        const agrees = (value: boolean | null) => t(value === null ? 'erp.close.frozen.notRead' : value ? 'erp.close.frozen.agreed' : 'erp.close.frozen.differed');
        return (
            <ShadedRow as="li" className="space-y-tight">
                <p className="text-content-emphasis">{t(`erp.close.item.${difference.code}`)}</p>
                <p className="text-content-muted">{t('erp.close.frozen.fromTo', { from: agrees(difference.fromAgrees), to: agrees(difference.toAgrees) })}</p>
            </ShadedRow>
        );
    }
    const shown = difference.kind === 'ACCOUNT' ? difference.currency : currency;
    return (
        <ShadedRow as="li" className="space-y-tight">
            <p className="text-content-emphasis">{difference.kind === 'ACCOUNT' ? <span className="font-mono">{difference.accountCode}</span> : t('erp.close.frozen.result')}</p>
            <p className="tabular-nums text-content-muted">
                {t('erp.close.frozen.fromTo', { from: closeMoney(difference.fromMinor, shown, locale), to: closeMoney(difference.toMinor, shown, locale) })}
            </p>
        </ShadedRow>
    );
}

export function SnapshotSheet({ run, snapshotNo, onClose }: { run: CloseRunWire; snapshotNo: number; onClose: () => void }) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const { data, error } = useTenantSWR<CloseSnapshotWire>(`${closeBase(run.bookId)}/runs/${run.id}/snapshots/${snapshotNo}`);
    const title = t('erp.close.frozen.name', { no: snapshotNo });
    const columns = useMemo(
        () =>
            createColumns<BalanceRow>([
                {
                    id: 'account',
                    header: t('erp.close.frozen.colAccount'),
                    accessorFn: (r) => r.accountCode,
                    cell: ({ row }) => <span className="font-mono text-content-emphasis">{row.original.accountCode}</span>,
                },
                {
                    id: 'debit',
                    header: t('erp.close.side.DEBIT'),
                    cell: ({ row }) => <span className="tabular-nums">{closeMoney(row.original.debitMinor, row.original.currency, locale)}</span>,
                },
                {
                    id: 'credit',
                    header: t('erp.close.side.CREDIT'),
                    cell: ({ row }) => <span className="tabular-nums">{closeMoney(row.original.creditMinor, row.original.currency, locale)}</span>,
                },
            ]),
        [t, locale],
    );
    return (
        <Sheet open onOpenChange={(open) => !open && onClose()} size="lg" title={title}>
            <Sheet.Header title={title} description={t('erp.close.frozen.sheetDescription', { month: run.periodCode })} />
            <Sheet.Body>
                {error && !data && (
                    <InlineNotice variant="error" id="erp-close-snapshot-error">
                        {t('erp.close.frozen.failed')}
                    </InlineNotice>
                )}
                {!error && !data && (
                    <div className="space-y-compact" role="status" aria-busy="true" aria-label={t('erp.close.frozen.loading')}>
                        <SkeletonLine />
                        <SkeletonLine />
                        <SkeletonLine />
                    </div>
                )}
                {data && (
                    <div className="space-y-section" id="erp-close-snapshot">
                        <p className="text-sm text-content-default">
                            {t('erp.close.frozen.result')}: <span className="font-medium tabular-nums">{closeMoney(data.frozen.resultBeforeTaxMinor, data.frozen.currency, locale)}</span>
                        </p>
                        {data.frozen.unresolved.length > 0 && (
                            <InlineNotice variant="warning" id="erp-close-snapshot-unresolved">
                                {t('erp.close.frozen.unresolved', { names: data.frozen.unresolved.map((code) => t(`erp.close.item.${code}`)).join(', ') })}
                            </InlineNotice>
                        )}
                        {snapshotNo > 1 && (
                            <section className="space-y-compact text-sm" aria-label={t('erp.close.frozen.moved')} id="erp-close-snapshot-differences">
                                <Heading level={2}>{t('erp.close.frozen.moved')}</Heading>
                                {data.differences.length === 0 ? (
                                    <p className="text-content-muted">{t('erp.close.frozen.nothingMoved')}</p>
                                ) : (
                                    <ul className="space-y-compact">
                                        {data.differences.map((d, i) => (
                                            <DifferenceRow key={i} difference={d} currency={data.frozen.currency} />
                                        ))}
                                    </ul>
                                )}
                            </section>
                        )}
                        {data.frozen.sources
                            .filter((s) => s.explained && s.explained.length > 0)
                            .map((s) => (
                                <section key={s.code} className="space-y-compact" aria-label={t(`erp.close.item.${s.code}`)} data-testid={`erp-close-snapshot-source-${s.code}`}>
                                    <Heading level={2}>{t(`erp.close.item.${s.code}`)}</Heading>
                                    <FigureList figures={s.figures} itemCode={s.code} />
                                    <ExplainedList explained={s.explained ?? []} itemCode={s.code} currency={data.frozen.currency} />
                                </section>
                            ))}
                        <section className="space-y-compact" aria-label={t('erp.close.frozen.trialBalance')}>
                            <Heading level={2}>{t('erp.close.frozen.trialBalance')}</Heading>
                            <DataTable<BalanceRow>
                                data={data.frozen.trialBalance}
                                columns={columns}
                                getRowId={(r) => `${r.accountCode}:${r.currency}`}
                                selectionEnabled={false}
                                data-testid="erp-close-snapshot-table"
                                resourceName={(plural) => t(plural ? 'erp.close.frozen.resourcePlural' : 'erp.close.frozen.resourceSingular')}
                                emptyState={<p className="text-sm text-content-muted">{t('erp.close.frozen.noAccounts')}</p>}
                            />
                        </section>
                    </div>
                )}
            </Sheet.Body>
        </Sheet>
    );
}
