'use client';

/**
 * The bills compared with their orders (Inflect Business P25.3d1). A bill
 * whose comparison is blocked or disputed cannot be posted, and every place
 * it is named says so. The bills that wait for a comparison, because their
 * supplier has an open order, are named first (P25.3f). The tolerances a comparison is judged by are shown
 * above the list; each comparison keeps the ones it was judged by.
 */
import { useCallback, useMemo, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Plus, SlidersHorizontal } from 'lucide-react';
import { EntityListPage } from '@/components/layout/EntityListPage';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { FilterProvider, useFilterContext, useFilters } from '@/components/ui/filter';
import { useToast } from '@/components/ui/hooks';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import { createColumns } from '@/components/ui/table';
import { TableTitleCell } from '@/components/ui/table-title-cell';
import { formatDate } from '@inflect/ui/lib/format-date';
import { Shop } from '@inflect/ui/components/ui/icons/glyphs/shop';
import type { ErpBillMatchListRow, ErpBillsWaiting, ErpPurchasingDesk } from '@/app-layer/usecases/erp/purchasing-screens';
import type { ErpPurchasingPolicyView } from '@/app-layer/usecases/erp/supplier-terms';
import type { Wire } from '@/lib/erp/ledger-ui';
import { BILL_MATCH_STATE_VARIANT, billMatchListPath, matchHoldsBill, percentText, plainAmountText, purchaseMoneyText } from '@/lib/erp/purchasing-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { LoadMoreFooter } from '../_shared/LoadMoreFooter';
import { PurchasingNav } from '../_shared/PurchasingNav';
import { useErpList, type ErpPage } from '../_shared/use-erp-list';
import { useOpenRecord, usePurchasingT } from '../_shared/use-purchasing-ui';
import { BILL_MATCH_FILTER_KEYS, buildBillMatchFilters } from '../filter-defs';
import { BillMatchSheet } from './BillMatchSheet';
import { BillsWaiting } from './BillsWaiting';
import { MatchBillModal } from './MatchBillModal';
import { TolerancesModal } from './TolerancesModal';

type Row = Wire<ErpBillMatchListRow>;
type PolicyWire = Wire<ErpPurchasingPolicyView>;
type WaitingWire = Wire<ErpBillsWaiting>;

interface Props {
    desk: Wire<ErpPurchasingDesk>;
    initialPolicy: PolicyWire;
    initialWaiting: WaitingWire;
    initial: ErpPage<Row>;
    initialPath: string;
    serverFilters: Record<string, string>;
    initialMatchId: string | null;
}

/** What a comparison starts from: nothing, or the bill and order of one that is made again. */
interface MatchStart {
    billId: string | null;
    purchaseOrderId: string | null;
}

function useFilterDefs() {
    const t = usePurchasingT();
    const tGroup = useTranslations('common.filterGroups');
    return useMemo(() => buildBillMatchFilters(t, (k) => tGroup(k as Parameters<typeof tGroup>[0])), [t, tGroup]);
}

export function BillMatchesClient(props: Props) {
    const filters = useFilterDefs();
    const filterCtx = useFilterContext(filters, [...BILL_MATCH_FILTER_KEYS], { serverFilters: props.serverFilters });
    return (
        <FilterProvider value={filterCtx}>
            <BillMatchesInner {...props} />
        </FilterProvider>
    );
}

function BillMatchesInner({ desk, initialPolicy, initialWaiting, initial, initialPath, initialMatchId }: Props) {
    const t = usePurchasingT();
    const locale = useLocale();
    const toast = useToast();
    const filterDefs = useFilterDefs();
    const { state, hasActive } = useFilters();
    const [openId, open] = useOpenRecord('match', initialMatchId);
    const [matching, setMatching] = useState<MatchStart | null>(null);
    const [settingPolicy, setSettingPolicy] = useState(false);
    const { data: policy = initialPolicy, mutate: rereadPolicy } = useTenantSWR<PolicyWire>('/erp/purchasing/policy', { fallbackData: initialPolicy });
    const waiting = useTenantSWR<WaitingWire>('/erp/purchasing/bills-waiting', { fallbackData: initialWaiting });
    const rereadWaiting = useCallback(() => void waiting.mutate(), [waiting]);

    const matchState = state.state?.[0];
    const path = billMatchListPath({ state: matchState });
    const pageAfter = useCallback((cursor: string) => billMatchListPath({ state: matchState }, cursor), [matchState]);
    const list = useErpList<Row>(path, pageAfter, { path: initialPath, page: initial });
    // Somebody who only handles the goods reads no price, so the column is left out rather than empty.
    const pricesHidden = list.rows.some((r) => !r.pricesShown);

    const columns = useMemo(
        () =>
            createColumns<Row>([
                {
                    id: 'bill',
                    header: t('matches.bill'),
                    accessorFn: (r) => r.billNumber ?? '',
                    cell: ({ row }) => (
                        <span className="block min-w-0">
                            <TableTitleCell>{row.original.billNumber ?? t('matches.unnamedBill')}</TableTitleCell>
                            <span className="block text-xs text-content-muted">{row.original.supplier?.legalName ?? t('common.unknownSupplier')}</span>
                        </span>
                    ),
                },
                {
                    id: 'order',
                    header: t('field.order'),
                    accessorFn: (r) => r.orderLabel ?? '',
                    cell: ({ row }) => <span className="whitespace-nowrap text-content-default">{row.original.orderLabel ?? '—'}</span>,
                },
                {
                    id: 'state',
                    header: t('field.status'),
                    accessorFn: (r) => r.state,
                    cell: ({ row }) => (
                        <span className="flex flex-wrap items-center gap-tight">
                            <StatusBadge variant={BILL_MATCH_STATE_VARIANT[row.original.state]} size="sm">
                                {t(`matchState.${row.original.state}`)}
                            </StatusBadge>
                            {matchHoldsBill(row.original.state) && !row.original.posted && (
                                <span className="text-xs text-content-error">{t('matches.held')}</span>
                            )}
                        </span>
                    ),
                },
                {
                    id: 'flags',
                    header: t('matches.differences'),
                    accessorFn: (r) => r.flags.join(' '),
                    cell: ({ row }) => (
                        <span className="text-sm text-content-muted">
                            {row.original.flags.length === 0 ? '—' : row.original.flags.map((f) => t(`flag.${f}`)).join(', ')}
                        </span>
                    ),
                },
                {
                    id: 'net',
                    header: t('matches.billNet'),
                    accessorFn: (r) => r.billNetMinor,
                    cell: ({ row }) => (
                        <span className="whitespace-nowrap tabular-nums text-content-default">
                            {row.original.billNetMinor !== null && purchaseMoneyText(row.original.billNetMinor, row.original.currency, locale)}
                        </span>
                    ),
                },
                {
                    id: 'compared',
                    header: t('matches.compared'),
                    accessorFn: (r) => r.createdAt,
                    cell: ({ row }) => <span className="whitespace-nowrap text-content-muted">{formatDate(row.original.createdAt)}</span>,
                },
            ]).filter((c) => !pricesHidden || c.id !== 'net'),
        [t, locale, pricesHidden],
    );

    return (
        <EntityListPage<Row>
            header={{
                back: { smart: true },
                title: t('matches.title'),
                description: t('matches.description'),
                actions: desk.can.purchase ? (
                    <Button variant="primary" icon={<Plus />} onClick={() => setMatching({ billId: null, purchaseOrderId: null })} id="erp-bill-match-new">
                        {t('matches.new')}
                    </Button>
                ) : undefined,
            }}
            filters={{ defs: filterDefs }}
            banner={
                <div className="space-y-default">
                    <PurchasingNav active="matches" />
                    <BillsWaiting
                        waiting={waiting.data ?? initialWaiting}
                        failed={waiting.error !== undefined}
                        onCompare={(bill) => setMatching({ billId: bill.id, purchaseOrderId: bill.orderCount === 1 ? bill.orders[0].id : null })}
                        onDone={(message) => {
                            rereadWaiting();
                            toast.success(message);
                        }}
                        onStale={rereadWaiting}
                    />
                    <div className="flex flex-wrap items-center gap-compact text-sm text-content-muted" id="erp-purchasing-tolerances">
                        <span className="min-w-0">
                            {t('tolerances.inForce', {
                                quantity: percentText(policy.quantityToleranceBp, locale),
                                price: percentText(policy.priceToleranceBp, locale),
                                amount: plainAmountText(policy.amountToleranceMinor, locale),
                            })}
                        </span>
                        {desk.can.manage && (
                            <Button variant="secondary" size="sm" icon={<SlidersHorizontal />} onClick={() => setSettingPolicy(true)} id="erp-purchasing-tolerances-edit">
                                {t('tolerances.action')}
                            </Button>
                        )}
                    </div>
                    {list.failed && (
                        <InlineNotice variant="error" id="erp-bill-matches-error">
                            {t('common.loadFailed')}
                        </InlineNotice>
                    )}
                </div>
            }
            table={{
                data: list.rows,
                columns,
                loading: list.loading,
                getRowId: (r) => r.id,
                onRowClick: (row) => open(row.original.id),
                selectionEnabled: false,
                'data-testid': 'erp-bill-matches-table',
                resourceName: (plural) => (plural ? t('matches.resourcePlural') : t('matches.resourceSingular')),
                emptyState: (
                    <EmptyState
                        icon={Shop}
                        title={hasActive ? t('matches.emptyMatchingTitle') : t('matches.emptyTitle')}
                        description={hasActive ? t('common.emptyMatching') : t('matches.emptyDesc')}
                    />
                ),
            }}
            tableFooter={<LoadMoreFooter list={list} id="erp-bill-matches-more" />}
        >
            {openId && (
                <BillMatchSheet
                    key={openId}
                    matchId={openId}
                    onClose={() => open(null)}
                    onChanged={list.reload}
                    onRematch={(start) => {
                        open(null);
                        setMatching(start);
                    }}
                />
            )}
            {matching && (
                <MatchBillModal
                    desk={desk}
                    start={matching}
                    onClose={() => setMatching(null)}
                    onDone={(matchId) => {
                        setMatching(null);
                        list.reload();
                        rereadWaiting();
                        open(matchId);
                    }}
                    onStale={() => {
                        list.reload();
                        rereadWaiting();
                    }}
                />
            )}
            {settingPolicy && (
                <TolerancesModal
                    policy={policy}
                    onClose={() => setSettingPolicy(false)}
                    onDone={() => {
                        setSettingPolicy(false);
                        void rereadPolicy();
                        toast.success(t('tolerances.saved'));
                    }}
                    onStale={() => void rereadPolicy()}
                />
            )}
        </EntityListPage>
    );
}
