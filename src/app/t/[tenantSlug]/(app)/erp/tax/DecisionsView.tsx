'use client';

/**
 * The decisions behind the month's return (Inflect Business P17), newest
 * first, a page at a time. A row opens the decision: what it reports, what
 * supports it, and, for a second person, accepting or declining one that
 * waits.
 */
import { useMemo, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { EntityListPage } from '@/components/layout/EntityListPage';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { useFilters } from '@/components/ui/filter';
import { useToast } from '@/components/ui/hooks';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import { createColumns } from '@/components/ui/table';
import { BulletList } from '@inflect/ui/components/ui/icons/glyphs';
import { formatDate } from '@inflect/ui/lib/format-date';
import { taxEntriesPath, taxEntryVariant, taxMoney, type TaxEntriesWire, type TaxEntryRow } from '@/lib/erp/tax-ui';
import { EntrySheet } from './EntrySheet';
import type { TaxViewProps } from './TaxClient';
import { useTaxPages } from './use-tax-pages';

export function DecisionsView({ scope, periods, today, filterDefs, strip, notice, refresh }: TaxViewProps) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const toast = useToast();
    const { state, search } = useFilters();
    const [openId, setOpenId] = useState<string | null>(null);
    const status = state.status?.[0];
    const list = useTaxPages<TaxEntryRow, TaxEntriesWire>(scope ? taxEntriesPath(scope.bookId, scope.periodCode, status) : null);
    const term = search.trim().toLowerCase();
    const rows = useMemo(
        () => list.rows.filter((r) => !term || r.documentNumber.toLowerCase().includes(term) || r.counterparty.legalName.toLowerCase().includes(term)),
        [list.rows, term],
    );

    const columns = useMemo(() => {
        const total = (r: TaxEntryRow, of: 'baseMinor' | 'vatMinor') => r.lines.reduce((sum, line) => sum + line[of], 0);
        return createColumns<TaxEntryRow>([
            {
                id: 'number',
                header: t('erp.tax.documents.colNumber'),
                accessorFn: (r) => r.documentNumber,
                cell: ({ row }) => (
                    <span className="flex flex-col">
                        <span className="font-mono text-content-emphasis">{row.original.documentNumber}</span>
                        <span className="text-xs text-content-muted">
                            {t(`erp.tax.register.${row.original.register}`)} · {t(`erp.tax.documentCode.${row.original.documentCode}`)}
                        </span>
                    </span>
                ),
            },
            {
                id: 'counterparty',
                header: t('erp.tax.documents.colCounterparty'),
                accessorFn: (r) => r.counterparty.legalName,
                cell: ({ row }) => <span className="line-clamp-2 max-w-48 whitespace-normal">{row.original.counterparty.legalName}</span>,
            },
            {
                id: 'code',
                header: t('erp.tax.decisions.colCode'),
                cell: ({ row }) => (
                    <span className="line-clamp-2 max-w-48 whitespace-normal text-content-muted">
                        {[...new Set(row.original.lines.map((l) => l.taxCode))].map((c) => t(`erp.tax.code.${c}`)).join(', ') || '—'}
                    </span>
                ),
            },
            {
                id: 'base',
                header: t('erp.tax.decisions.colBase'),
                accessorFn: (r) => total(r, 'baseMinor'),
                cell: ({ row }) => (
                    <span className="whitespace-nowrap tabular-nums">{taxMoney(total(row.original, 'baseMinor'), row.original.currency, locale)}</span>
                ),
            },
            {
                id: 'vat',
                header: t('erp.tax.documents.colVat'),
                accessorFn: (r) => total(r, 'vatMinor'),
                cell: ({ row }) => (
                    <span className="whitespace-nowrap tabular-nums">{taxMoney(total(row.original, 'vatMinor'), row.original.currency, locale)}</span>
                ),
            },
            {
                id: 'status',
                header: t('erp.tax.decisions.colStatus'),
                accessorFn: (r) => r.entryStatus,
                cell: ({ row }) => <StatusBadge variant={taxEntryVariant(row.original.entryStatus)}>{t(`erp.tax.entryStatus.${row.original.entryStatus}`)}</StatusBadge>,
            },
            {
                id: 'recorded',
                header: t('erp.tax.decisions.colRecorded'),
                accessorFn: (r) => r.createdAt,
                cell: ({ row }) => <span className="whitespace-nowrap text-content-muted">{formatDate(row.original.createdAt)}</span>,
            },
        ]);
    }, [t, locale]);

    const reread = () => {
        list.reread();
        refresh();
    };
    const narrowed = Boolean(status) || term !== '';
    const empty = !scope
        ? { title: t('erp.tax.noPeriods'), description: t('erp.tax.noPeriodsDesc') }
        : narrowed
          ? { title: t('erp.tax.decisions.emptyMatchingTitle'), description: t('erp.tax.emptyMatchingDesc') }
          : { title: t('erp.tax.decisions.noDecisions'), description: t('erp.tax.decisions.noDecisionsDesc') };

    return (
        <EntityListPage<TaxEntryRow>
            header={{ title: t('erp.tax.title'), description: t('erp.tax.description') }}
            kpis={strip}
            banner={
                notice ??
                (list.failed ? (
                    <InlineNotice variant="error" id="erp-tax-decisions-failed">
                        {t('erp.tax.decisions.loadFailed')}
                    </InlineNotice>
                ) : undefined)
            }
            filters={{ defs: filterDefs, searchId: 'erp-tax-decisions-search', searchPlaceholder: t('erp.tax.decisions.searchPlaceholder') }}
            table={{
                data: rows,
                columns,
                loading: list.loading,
                getRowId: (r) => r.id,
                selectionEnabled: false,
                onRowClick: (row) => setOpenId(row.original.id),
                'data-testid': 'erp-tax-decisions-table',
                resourceName: (plural) => (plural ? t('erp.tax.decisions.resourcePlural') : t('erp.tax.decisions.resourceSingular')),
                emptyState: <EmptyState icon={BulletList} title={empty.title} description={empty.description} />,
            }}
            tableFooter={
                list.hasMore ? (
                    <div className="flex justify-center pt-default">
                        <Button variant="secondary" onClick={() => void list.showMore()} loading={list.loadingMore} disabled={list.loadingMore} id="erp-tax-decisions-more">
                            {t('erp.tax.showMore')}
                        </Button>
                    </div>
                ) : undefined
            }
        >
            {openId && (
                <EntrySheet
                    key={openId}
                    entryId={openId}
                    periods={periods}
                    today={today}
                    onClose={() => setOpenId(null)}
                    onChanged={(message) => {
                        toast.success(message);
                        reread();
                    }}
                />
            )}
        </EntityListPage>
    );
}
