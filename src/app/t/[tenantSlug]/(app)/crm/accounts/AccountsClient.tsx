'use client';

/**
 * The CRM accounts list (Inflect Business P01.3). Synthetic rows, filtered by
 * status, segment and a live search. Opening a row puts it in the URL
 * (`?account=<id>`), beside the filters, so the module switcher's remembered
 * location returns to the same filtered list with the same account open after
 * a visit to another module.
 */
import { useCallback, useMemo } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { EntityListPage } from '@/components/layout/EntityListPage';
import { FilterProvider, useFilterContext, useFilters } from '@/components/ui/filter';
import { createColumns } from '@/components/ui/table';
import { StatusBadge, type StatusBadgeVariant } from '@/components/ui/status-badge';
import { EmptyState } from '@/components/ui/empty-state';
import { Sheet } from '@/components/ui/sheet';
import { formatDate } from '@inflect/ui/lib/format-date';
import { OfficeBuilding } from '@inflect/ui/components/ui/icons/glyphs/office-building';
import type { CrmPreviewAccount } from '@/app-layer/usecases/crm/accounts-preview';
import { buildCrmAccountFilters, CRM_ACCOUNT_FILTER_KEYS } from './filter-defs';

interface Props {
    accounts: CrmPreviewAccount[];
}

const STATUS_VARIANT: Record<CrmPreviewAccount['status'], StatusBadgeVariant> = {
    ACTIVE: 'success',
    PROSPECT: 'info',
    DORMANT: 'neutral',
};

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
        () => buildCrmAccountFilters(t, (k) => tGroup(k as Parameters<typeof tGroup>[0])),
        [t, tGroup],
    );
}

export function AccountsClient(props: Props) {
    const filters = useFilterDefs();
    const filterCtx = useFilterContext(filters, [...CRM_ACCOUNT_FILTER_KEYS]);
    return (
        <FilterProvider value={filterCtx}>
            <AccountsInner {...props} />
        </FilterProvider>
    );
}

function AccountsInner({ accounts }: Props) {
    const t = useModuleT();
    const locale = useLocale();
    const router = useRouter();
    const pathname = usePathname();
    const searchParams = useSearchParams();
    const filterDefs = useFilterDefs();
    const { state, hasActive, search } = useFilters();
    const term = search.trim().toLowerCase();
    const money = useMemo(
        () => new Intl.NumberFormat(locale, { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 }),
        [locale],
    );
    const countryName = useMemo(() => {
        const names = new Intl.DisplayNames([locale], { type: 'region' });
        return (code: string) => names.of(code) ?? code;
    }, [locale]);

    const rows = useMemo(() => {
        const statuses = (state.status ?? []) as string[];
        const segments = (state.segment ?? []) as string[];
        return accounts.filter((a) => {
            if (statuses.length && !statuses.includes(a.status)) return false;
            if (segments.length && !segments.includes(a.segment)) return false;
            return !term || a.name.toLowerCase().includes(term);
        });
    }, [accounts, state.status, state.segment, term]);

    const openId = searchParams?.get('account') ?? null;
    const open = openId ? accounts.find((a) => a.id === openId) ?? null : null;

    const setOpen = useCallback(
        (id: string | null) => {
            const params = new URLSearchParams(searchParams?.toString() ?? '');
            if (id) params.set('account', id);
            else params.delete('account');
            const qs = params.toString();
            router.replace(`${pathname}${qs ? `?${qs}` : ''}`, { scroll: false });
        },
        [router, pathname, searchParams],
    );

    const columns = useMemo(
        () =>
            createColumns<CrmPreviewAccount>([
                {
                    id: 'name',
                    header: t('crm.accounts.colName'),
                    accessorFn: (r) => r.name,
                    cell: ({ row }) => <span className="font-medium text-content-default">{row.original.name}</span>,
                },
                {
                    id: 'segment',
                    header: t('crm.accounts.colSegment'),
                    accessorFn: (r) => r.segment,
                    cell: ({ row }) => <span className="text-content-muted">{t(`crm.accounts.segment.${row.original.segment}`)}</span>,
                },
                {
                    id: 'country',
                    header: t('crm.accounts.colCountry'),
                    accessorFn: (r) => r.country,
                    cell: ({ row }) => <span className="text-content-muted">{countryName(row.original.country)}</span>,
                },
                {
                    id: 'status',
                    header: t('crm.accounts.colStatus'),
                    accessorFn: (r) => r.status,
                    cell: ({ row }) => (
                        <StatusBadge variant={STATUS_VARIANT[row.original.status]}>
                            {t(`crm.accounts.status.${row.original.status}`)}
                        </StatusBadge>
                    ),
                },
                {
                    id: 'opportunities',
                    header: t('crm.accounts.colOpportunities'),
                    accessorFn: (r) => r.openOpportunities,
                    cell: ({ row }) => <span className="tabular-nums">{row.original.openOpportunities}</span>,
                },
                {
                    id: 'lastActivity',
                    header: t('crm.accounts.colLastActivity'),
                    accessorFn: (r) => r.lastActivityAt,
                    cell: ({ row }) => <span className="whitespace-nowrap text-content-muted">{formatDate(row.original.lastActivityAt)}</span>,
                },
            ]),
        [t, countryName],
    );

    return (
        <EntityListPage<CrmPreviewAccount>
            header={{
                title: t('crm.accounts.title'),
                description: `${t('crm.accounts.description', { total: accounts.length })} · ${t('preview.badge')}`,
            }}
            filters={{
                defs: filterDefs,
                searchId: 'crm-accounts-search',
                searchPlaceholder: t('crm.accounts.searchPlaceholder'),
            }}
            table={{
                data: rows,
                columns,
                getRowId: (r) => r.id,
                onRowClick: (row) => setOpen(row.original.id),
                selectionEnabled: false,
                'data-testid': 'crm-accounts-table',
                resourceName: (plural) => (plural ? t('crm.accounts.resourcePlural') : t('crm.accounts.resourceSingular')),
                emptyState: (
                    <EmptyState
                        icon={OfficeBuilding}
                        title={hasActive || term ? t('crm.accounts.emptyMatchingTitle') : t('crm.accounts.emptyTitle')}
                        description={hasActive || term ? t('crm.accounts.emptyMatchingDesc') : t('crm.accounts.emptyDesc')}
                    />
                ),
            }}
        >
            {open && (
                <Sheet open onOpenChange={(v) => { if (!v) setOpen(null); }} size="md" title={open.name}>
                    <Sheet.Header title={open.name} description={t('crm.accounts.detail.synthetic')} />
                    <Sheet.Body>
                        <dl className="grid grid-cols-2 gap-default text-sm" data-testid="crm-account-detail">
                            <dt className="text-content-muted">{t('crm.accounts.colSegment')}</dt>
                            <dd>{t(`crm.accounts.segment.${open.segment}`)}</dd>
                            <dt className="text-content-muted">{t('crm.accounts.colCountry')}</dt>
                            <dd>{countryName(open.country)}</dd>
                            <dt className="text-content-muted">{t('crm.accounts.colStatus')}</dt>
                            <dd>{t(`crm.accounts.status.${open.status}`)}</dd>
                            <dt className="text-content-muted">{t('crm.accounts.colOpportunities')}</dt>
                            <dd className="tabular-nums">{open.openOpportunities}</dd>
                            <dt className="text-content-muted">{t('crm.accounts.colPipeline')}</dt>
                            <dd className="tabular-nums">{money.format(open.pipelineValueEur)}</dd>
                            <dt className="text-content-muted">{t('crm.accounts.colLastActivity')}</dt>
                            <dd>{formatDate(open.lastActivityAt)}</dd>
                        </dl>
                    </Sheet.Body>
                </Sheet>
            )}
        </EntityListPage>
    );
}
