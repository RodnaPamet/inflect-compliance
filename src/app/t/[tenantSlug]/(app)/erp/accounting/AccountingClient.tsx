'use client';

/**
 * The ERP accounting list (Inflect Business P01.3): the synthetic trial
 * balance, filtered by class and a live search over code and name. Read
 * only; nothing is posted.
 */
import { useMemo } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { EntityListPage } from '@/components/layout/EntityListPage';
import { FilterProvider, useFilterContext, useFilters } from '@/components/ui/filter';
import { createColumns } from '@/components/ui/table';
import { EmptyState } from '@/components/ui/empty-state';
import { Receipt2 } from '@inflect/ui/components/ui/icons/glyphs/receipt2';
import type { ErpPreviewLedgerAccount } from '@/app-layer/usecases/erp/accounting-preview';
import { buildErpAccountingFilters, ERP_ACCOUNTING_FILTER_KEYS } from './filter-defs';

interface Props {
    accounts: ErpPreviewLedgerAccount[];
}

type Translate = (key: string, values?: Record<string, unknown>) => string;

function useModuleT(): Translate {
    const t = useTranslations('modules');
    return t as unknown as Translate;
}

/** One filter definition for the provider and the toolbar, so the two cannot drift. */
function useFilterDefs() {
    const t = useModuleT();
    const tGroup = useTranslations('common.filterGroups');
    return useMemo(
        () => buildErpAccountingFilters(t, (k) => tGroup(k as Parameters<typeof tGroup>[0])),
        [t, tGroup],
    );
}

export function AccountingClient(props: Props) {
    const filters = useFilterDefs();
    const filterCtx = useFilterContext(filters, [...ERP_ACCOUNTING_FILTER_KEYS]);
    return (
        <FilterProvider value={filterCtx}>
            <AccountingInner {...props} />
        </FilterProvider>
    );
}

function AccountingInner({ accounts }: Props) {
    const t = useModuleT();
    const locale = useLocale();
    const filterDefs = useFilterDefs();
    const { state, hasActive, search } = useFilters();
    const term = search.trim().toLowerCase();
    const money = useMemo(() => new Intl.NumberFormat(locale, { style: 'currency', currency: 'EUR' }), [locale]);
    const nameOf = (a: ErpPreviewLedgerAccount) => (locale.startsWith('bg') ? a.name.bg : a.name.en);
    const amount = (cents: number) => (cents === 0 ? '—' : money.format(cents / 100));

    const rows = useMemo(() => {
        const classes = (state.accountClass ?? []) as string[];
        return accounts.filter((a) => {
            if (classes.length && !classes.includes(a.accountClass)) return false;
            if (!term) return true;
            return a.code.includes(term) || a.name.en.toLowerCase().includes(term) || a.name.bg.toLowerCase().includes(term);
        });
    }, [accounts, state.accountClass, term]);

    const columns = useMemo(
        () =>
            createColumns<ErpPreviewLedgerAccount>([
                {
                    id: 'code',
                    header: t('erp.accounting.colCode'),
                    accessorFn: (r) => r.code,
                    cell: ({ row }) => <span className="font-mono tabular-nums">{row.original.code}</span>,
                },
                {
                    id: 'name',
                    header: t('erp.accounting.colName'),
                    accessorFn: (r) => nameOf(r),
                    cell: ({ row }) => <span className="font-medium text-content-default">{nameOf(row.original)}</span>,
                },
                {
                    id: 'class',
                    header: t('erp.accounting.colClass'),
                    accessorFn: (r) => r.accountClass,
                    cell: ({ row }) => <span className="text-content-muted">{t(`erp.accounting.class.${row.original.accountClass}`)}</span>,
                },
                {
                    id: 'debit',
                    header: t('erp.accounting.colDebit'),
                    accessorFn: (r) => r.debitCents,
                    cell: ({ row }) => <span className="whitespace-nowrap tabular-nums">{amount(row.original.debitCents)}</span>,
                },
                {
                    id: 'credit',
                    header: t('erp.accounting.colCredit'),
                    accessorFn: (r) => r.creditCents,
                    cell: ({ row }) => <span className="whitespace-nowrap tabular-nums">{amount(row.original.creditCents)}</span>,
                },
            ]),
        // eslint-disable-next-line react-hooks/exhaustive-deps -- nameOf and amount read only locale and money
        [t, locale, money],
    );

    return (
        <EntityListPage<ErpPreviewLedgerAccount>
            header={{
                title: t('erp.accounting.title'),
                description: `${t('erp.accounting.description', { total: accounts.length })} · ${t('preview.badge')}`,
            }}
            filters={{
                defs: filterDefs,
                searchId: 'erp-accounting-search',
                searchPlaceholder: t('erp.accounting.searchPlaceholder'),
            }}
            table={{
                data: rows,
                columns,
                getRowId: (r) => r.code,
                selectionEnabled: false,
                'data-testid': 'erp-accounting-table',
                resourceName: (plural) => (plural ? t('erp.accounting.resourcePlural') : t('erp.accounting.resourceSingular')),
                emptyState: (
                    <EmptyState
                        icon={Receipt2}
                        title={hasActive || term ? t('erp.accounting.emptyMatchingTitle') : t('erp.accounting.emptyTitle')}
                        description={hasActive || term ? t('erp.accounting.emptyMatchingDesc') : t('erp.accounting.emptyDesc')}
                    />
                ),
            }}
        />
    );
}
