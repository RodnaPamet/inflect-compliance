'use client';

/**
 * THE INVENTORY REGISTER OF AN AUDIT (Infleqt Audit 7a): the items of one of the
 * client's stock lists, whether that list agrees with the accounts, and what the
 * audit's data is enough for. Nothing here changes what the client gave.
 *
 * The audit, the list, the filters, the order and the open item are kept in the
 * address, also those nobody chose, so a link opens the same page after a newer
 * list has come. The search, the filters and the order are the server's.
 *
 * Nothing of one list is ever shown under another: each read starts from nothing.
 */
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Boxes, Database, Upload } from 'lucide-react';

import { EntityListPage } from '@/components/layout/EntityListPage';
import { OverflowAction } from '@/components/layout/PageActions';
import { Button } from '@/components/ui/button';
import { buttonVariants } from '@/components/ui/button-variants';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { EmptyState } from '@/components/ui/empty-state';
import { FilterProvider, useFilterContext, useFilters } from '@/components/ui/filter';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge, type StatusBadgeVariant } from '@/components/ui/status-badge';
import { createColumns } from '@/components/ui/table';
import { TableTitleButton } from '@/components/ui/table-title-cell';
import { TextLink } from '@/components/ui/text-link';
import { ToggleGroup } from '@/components/ui/toggle-group';
import { Tooltip } from '@/components/ui/tooltip';
import type { InventoryFacetsView, InventoryItemsView, InventoryReadinessView, StockListView } from '@/app-layer/usecases/audit-inventory';
import type { LedgerBalanceView } from '@/app-layer/usecases/audit-inventory-ledger';
import { balanceOf } from '@/lib/audit-inventory/ledger';
import { REGISTER_BY_VALUE_MAX, REGISTER_SEARCH_MAX, type RegisterOrder } from '@/lib/audit-inventory/register';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { extractMutationError } from '@/lib/mutations';

import { AuditPicker, useAuditChoice } from '../datasets/_components/AuditPicker';
import { chooseHref, datasetHref, datasetsHref, refusedBecause, wholeChoice } from '../datasets/_components/dataset-ui';
import { RequestReopenedNotice } from '../datasets/_components/RequestReopenedNotice';
import { AgreementPanel } from './_components/AgreementPanel';
import { ItemRaisedMark, SourceFollowUpDialog, useFollowUpDialog, useFollowUps, useItemFollowUpActions, type ItemRaise } from './_components/follow-ups';
import { BalanceModal } from './_components/BalanceModal';
import { ItemSheet, quantityText } from './_components/ItemSheet';
import { ReadinessPanel } from './_components/ReadinessPanel';
import { RowsRemovedNotice } from './_components/RowsRemovedNotice';
import { countsHref } from './counts/_components/count-ui';
import { ToConclude } from './counts/_components/ToConclude';
import { ListValuation } from './valuation/_components/ListValuation';
import { valuationsHref } from './valuation/_components/valuation-ui';
import { ageingsHref } from './ageing/_components/ageing-ui';
import { ValuationsToConclude } from './valuation/_components/ValuationsToConclude';
import { askHref, facetsPath, inventoryHref, keepInAddress, ledgerPath, readinessPath, useInventoryWords, type ItemsQuery } from './_components/inventory-ui';
import { useItems } from './_components/use-items';
import { INVENTORY_FILTER_KEYS, buildInventoryFilters, isRegisterLook } from './filter-defs';

interface Props {
    tenantSlug: string;
    initialAuditId?: string;
    initialListId?: string;
    initialItem?: string;
    initialOrder: RegisterOrder;
}

type RegisterItem = InventoryItemsView['items'][number];
const TESTED: Record<NonNullable<RegisterItem['tested']>, StatusBadgeVariant> = { DIFFERENCE: 'warning', EXPLAINED: 'info', TO_COUNT: 'neutral', NOT_COMPARED: 'neutral', NO_DIFFERENCE: 'success' };

/** While a list is imported or added up the page asks again by itself. */
const POLL_MS = 15_000;
const isComing = (view: InventoryReadinessView | undefined) => view !== undefined && (view.withoutList[0]?.why === 'DATASET_NOT_COMPLETE' || view.lists.some(({ why }) => why === 'DATASET_NOT_SUMMARISED'));

export function InventoryClient(props: Props) {
    const { tenantSlug, initialAuditId, initialListId } = props;
    const { t, number } = useInventoryWords();
    const choice = useAuditChoice(initialAuditId, (id) => inventoryHref(tenantSlug, id));
    const { auditId } = choice;
    const readiness = useTenantSWR<InventoryReadinessView>(auditId ? readinessPath(auditId) : null, { refreshInterval: (latest) => (isComing(latest) ? POLL_MS : 0) });
    // The answer before this one is another audit's until its own has come.
    const view = readiness.data?.audit.id === auditId ? readiness.data : undefined;
    const [chosenId, setChosenId] = useState(initialListId);
    const list = view && (view.lists.find(({ id }) => id === chosenId) ?? view.lists.find(({ why }) => why === null) ?? view.lists[0]);

    // Of one list for as long as it is there: what is in it does not change.
    const facets = useTenantSWR<InventoryFacetsView>(list && list.why === null ? facetsPath(list.id) : null, { revalidateOnFocus: false, revalidateIfStale: false, revalidateOnReconnect: false, keepPreviousData: false });
    const uncounted = Boolean(facets.error) && !facets.data;
    const filters = useMemo(() => buildInventoryFilters(t, number, facets.data, uncounted), [t, number, facets.data, uncounted]);
    const filterCtx = useFilterContext(filters, [...INVENTORY_FILTER_KEYS]);
    return (
        <FilterProvider value={filterCtx}>
            <Register {...props} {...{ choice, view, list, filters, setChosenId }} facets={facets.data} uncounted={uncounted} error={choice.error ?? readiness.error} />
        </FilterProvider>
    );
}

/** One line in the table, however long the client's text; whole on a phone's card and on the item's own sheet. */
const NARROW = 'wrap-anywhere text-content-muted md:block md:max-w-trunc-default md:truncate';

/** The name opens the item, by keyboard too. A long one is cut, or it pushes the figures off a laptop's screen. */
function NameCell({ name, onOpen, mark }: { name: string; onOpen: () => void; mark?: ReactNode }) {
    const button = (
        <span className="block md:max-w-trunc-default">
            <TableTitleButton onClick={onOpen}>{name}</TableTitleButton>
            {mark}
        </span>
    );
    return name.length > 28 ? <Tooltip content={name}>{button}</Tooltip> : button;
}

interface RegisterProps extends Props {
    choice: ReturnType<typeof useAuditChoice>;
    view: InventoryReadinessView | undefined;
    list: StockListView | undefined;
    filters: ReturnType<typeof buildInventoryFilters>;
    facets: InventoryFacetsView | undefined;
    /** The items could not be counted. */
    uncounted: boolean;
    setChosenId: (id: string | undefined) => void;
    error: unknown;
}

function Register({ tenantSlug, initialItem, initialOrder, choice, view, list, filters, facets, uncounted, setChosenId, error }: RegisterProps) {
    const words = useInventoryWords();
    const { t, tData, number, money, day, moment } = words;
    const ta = useTranslations('audits');
    const tValuation = useTranslations('auditInventoryValuation');
    const { audits, auditId } = choice;
    const { state, search, set, clearAll } = useFilters();
    const params = useSearchParams().toString();
    const [order, setOrder] = useState<RegisterOrder>(initialOrder);
    const [openCode, setOpenCode] = useState<string | null>(initialItem ?? null);
    const [recording, setRecording] = useState(false);
    /** The search whose names were asked for although the list is long. */
    const [namesOf, setNamesOf] = useState<string | null>(null);

    const typed = search.trim().slice(0, REGISTER_SEARCH_MAX);
    const [look, group] = [state.look?.[0], state.group?.[0]];
    const readable = list && list.why === null ? list : undefined;
    const query = useMemo<ItemsQuery | null>(
        () => (readable ? { datasetId: readable.id, order, ...(typed ? { q: typed } : {}), ...(isRegisterLook(look) ? { look } : {}), ...(group ? { group } : {}), ...(typed && namesOf === typed ? { names: '1' as const } : {}) } : null),
        [readable, order, typed, look, group, namesOf],
    );
    const items = useItems(query);
    const ledger = useTenantSWR<{ balances: LedgerBalanceView[] }>(auditId ? ledgerPath(auditId) : null, { keepPreviousData: false });
    // What was raised in the audit, from any of its work: the same item can come back from a count.
    const followUps = useFollowUps(view?.audit.id ?? null);
    const dialog = useFollowUpDialog();
    const mayRaise = view !== undefined && view.can.record;
    const raise = useMemo<ItemRaise | undefined>(() => (mayRaise && readable ? { datasetId: readable.id, followUps, onAsk: dialog.ask } : undefined), [mayRaise, readable, followUps, dialog.ask]);
    const ledgerRaise = useMemo(() => (mayRaise ? { followUps, onAsk: dialog.ask } : undefined), [mayRaise, followUps, dialog.ask]);
    const lineOf = useCallback((i: RegisterItem) => `${i.name ? `${i.name} (${i.code})` : i.code}: ${i.looks.map((one) => t(`look.${one}`)).join(', ')}`, [t]);
    const batchActions = useItemFollowUpActions<RegisterItem>(raise, lineOf);

    // Asked again whenever the address changes: a navigation under way when it was written puts its own back.
    const [shownAudit, shownList] = [view?.audit.id, list?.id];
    useEffect(() => {
        if (shownAudit && shownList) keepInAddress({ audit: shownAudit, list: shownList, order: order === 'value' ? order : null });
    }, [shownAudit, shownList, order, params]);

    const open = useCallback((code: string | null) => {
        setOpenCode(code);
        keepInAddress({ item: code });
    }, []);
    const chooseList = (id: string) => {
        setChosenId(id);
        setOpenCode(null);
        keepInAddress({ list: id, item: null });
        clearAll();
    };
    const chooseAudit = (id: string) => {
        choice.choose(id);
        setChosenId(undefined);
        setOpenCode(null);
        clearAll();
    };

    const currency = list?.currency ?? null;
    /** Before the first count the column would be empty. */
    const tested = view !== undefined && view.counts.all > 0;
    const columns = useMemo(
        () =>
            createColumns<RegisterItem>([
                { id: 'name', header: words.field('itemName'), accessorFn: (i) => i.name ?? i.code, cell: ({ row: { original: i } }) => <NameCell name={i.name ?? i.code} onOpen={() => open(i.code)} mark={<ItemRaisedMark followUps={followUps} code={i.code} />} /> },
                { id: 'code', header: words.field('itemCode'), accessorFn: (i) => i.code, cell: ({ getValue }) => <span className={NARROW}>{getValue() as string}</span> },
                { id: 'group', header: words.field('productGroup'), meta: { cardHidden: true }, accessorFn: (i) => i.group ?? '', cell: ({ getValue }) => <span className={NARROW}>{(getValue() as string) || '—'}</span> },
                { id: 'quantity', header: words.field('quantity'), accessorFn: (i) => i.quantity.value ?? '', cell: ({ row: { original: i } }) => <span className="tabular-nums text-content-default">{quantityText(words, i)}</span> },
                {
                    id: 'value',
                    header: t('item.value'),
                    accessorFn: (i) => i.value.value ?? '',
                    cell: ({ row: { original: i } }) => (
                        <span className="tabular-nums text-content-default">
                            {i.value.value === null ? t('item.noValue') : money(i.value.value, currency)}
                            {i.value.value !== null && !i.value.whole && <span className="block text-xs text-content-muted">{t('item.valueNotWhole')}</span>}
                        </span>
                    ),
                },
                { id: 'unitCost', header: t('item.unitCost'), meta: { cardHidden: true }, accessorFn: (i) => i.unitCost ?? '', cell: ({ row: { original: i } }) => <span className="tabular-nums text-content-muted">{i.unitCost === null ? '—' : money(i.unitCost, currency)}</span> },
                ...(tested
                    ? [
                          {
                              id: 'tested',
                              header: t('testCount'),
                              accessorFn: (i: RegisterItem) => i.tested ?? '',
                              cell: ({ row: { original: i } }: { row: { original: RegisterItem } }) =>
                                  i.tested === null ? (
                                      <span className="text-content-muted">—</span>
                                  ) : (
                                      <StatusBadge size="sm" variant={TESTED[i.tested]}>
                                          {t(`tested.${i.tested}`)}
                                      </StatusBadge>
                                  ),
                          },
                      ]
                    : []),
            ]),
        [t, words, money, currency, tested, open, followUps],
    );
    const getRowId = useCallback((i: RegisterItem) => i.code, []);

    const listOptions = useMemo<ComboboxOption[]>(() => {
        const called = (view?.lists ?? []).map(({ id, label, day: on, rowsRemoved, importedAt }) => ({ id, importedAt, label: `${label}, ${day(on)}${rowsRemoved ? `, ${tData('list.rowsRemoved')}` : ''}` }));
        // Two that would read the same say when each was imported.
        const same = (label: string) => called.filter((other) => other.label === label).length > 1;
        return called.map(({ id, label, importedAt }) => ({ value: id, label: same(label) ? `${label}, ${t('importedOn', { date: moment(importedAt) })}` : label }));
    }, [view, day, moment, t, tData]);
    const chosenOption = listOptions.find(({ value }) => value === list?.id) ?? null;

    const noAudits = audits !== undefined && audits.length === 0;
    const missing = view && !list ? view.withoutList[0]?.why : list?.why;
    const itemsFailed = items.error ? (refusedBecause(items.error)?.reason === 'SEARCH_TOO_SLOW' ? t('refused.SEARCH_TOO_SLOW') : extractMutationError(items.error, tData('loadFailed'))) : undefined;

    const emptyState = noAudits ? (
        <EmptyState icon={Database} title={tData('list.noAuditsTitle')} description={t('empty.withoutAudits')} primaryAction={{ label: tData('list.toAudits'), href: `/t/${tenantSlug}/audits` }} />
    ) : missing === 'DATASET_NOT_COMPLETE' ? (
        <EmptyState icon={Boxes} title={t('empty.importingTitle')} description={t('empty.importing')} secondaryAction={{ label: t('empty.toData'), href: datasetsHref(tenantSlug, auditId) }} />
    ) : missing === 'DATASET_NOT_SUMMARISED' ? (
        <EmptyState icon={Boxes} title={t('empty.addingUpTitle')} description={t('empty.addingUp')} secondaryAction={{ label: t('empty.toList'), href: datasetHref(tenantSlug, list!.id) }} />
    ) : missing === 'DATASET_SUMMARY_FAILED' ? (
        <EmptyState icon={Boxes} title={t('empty.failedTitle')} description={t('empty.failed')} secondaryAction={{ label: t('empty.toList'), href: datasetHref(tenantSlug, list!.id) }} />
    ) : missing ? (
        <EmptyState
            icon={Boxes}
            title={t('empty.noListTitle')}
            description={view?.closed ? t('empty.withoutListClosed') : view?.can.import ? t('empty.withoutList') : t('empty.withoutListRead')}
            primaryAction={view?.can.import ? { label: tData('importAction'), href: chooseHref(tenantSlug, view.audit.id) } : undefined}
            secondaryAction={view?.can.request ? { label: t('askAction.STOCK_LIST'), href: askHref(tenantSlug, view.audit.id, 'STOCK_LIST') } : undefined}
        />
    ) : (
        <EmptyState icon={Boxes} title={t('empty.nothingFoundTitle')} description={typed ? t('empty.nothingFoundSearch') : t('empty.nothingFound')} />
    );

    return (
        <EntityListPage<RegisterItem>
            header={{
                back: { smart: true },
                breadcrumbs: [
                    { label: ta('crumb.dashboard'), href: `/t/${tenantSlug}/dashboard` },
                    { label: ta('crumb.audits'), href: `/t/${tenantSlug}/audits` },
                    { label: t('title') },
                ],
                title: t('title'),
                description: t('description'),
                actions:
                    view && (
                        <>
                            <Link href={countsHref(tenantSlug, view.audit.id)} className={buttonVariants({ variant: 'secondary', size: 'sm' })} id="inventory-counts">
                                {t('testCounts')}
                            </Link>
                            <Link href={valuationsHref(tenantSlug, view.audit.id)} className={buttonVariants({ variant: 'secondary', size: 'sm' })} id="inventory-valuations">
                                {tValuation('all')}
                            </Link>
                            <Link href={ageingsHref(tenantSlug, view.audit.id)} className={buttonVariants({ variant: 'secondary', size: 'sm' })} id="inventory-ageings">
                                {t('ageings')}
                            </Link>
                            {view.can.import && list && (
                                <OverflowAction label={tData('importAction')} icon={Upload} href={chooseHref(tenantSlug, view.audit.id)}>
                                    <Link href={chooseHref(tenantSlug, view.audit.id)} className={buttonVariants({ variant: 'secondary', size: 'sm' })} id="inventory-import">
                                        <Upload className="size-4 shrink-0" aria-hidden="true" />
                                        {tData('importAction')}
                                    </Link>
                                </OverflowAction>
                            )}
                        </>
                    ),
            }}
            kpis={
                noAudits ? undefined : (
                    <div className="space-y-default">
                        <div className="grid grid-cols-1 gap-default md:grid-cols-2">
                            <AuditPicker audits={audits} auditId={auditId} onChoose={chooseAudit} />
                            {listOptions.length > 1 && (
                                <FormField label={t('list')} className="max-w-xl">
                                    <Combobox
                                        id="inventory-list"
                                        options={listOptions}
                                        selected={chosenOption}
                                        setSelected={(option) => option && chooseList(option.value)}
                                        matchTriggerWidth
                                        forceDropdown
                                        hideSearch
                                        {...wholeChoice(t('list'), chosenOption?.label as string | undefined)}
                                        caret
                                    />
                                </FormField>
                            )}
                        </div>
                        {view?.closed && (
                            <p className="text-sm text-content-muted" id="inventory-closed">
                                {t(view.audit.status === 'CANCELLED' ? 'closed.CANCELLED' : 'closed.COMPLETED')}
                            </p>
                        )}
                        {view && list && (
                            <>
                                <p className="text-sm text-content-muted wrap-anywhere" id="inventory-about-list">
                                    <TextLink href={datasetHref(tenantSlug, list.id)}>{list.label}</TextLink>{' '}
                                    {facets ? t('aboutListItems', { day: day(list.day), rows: list.lines, items: facets.items }) : t('aboutList', { day: day(list.day), rows: list.lines })}
                                    {uncounted && ` ${t('notCounted')}`}
                                </p>
                                <RowsRemovedNotice tenantSlug={tenantSlug} auditId={view.audit.id} list={list} can={view.can} onChoose={chooseList} />
                                {list.requestReopened && <RequestReopenedNotice tenantSlug={tenantSlug} reopened={list.requestReopened} mayImport={view.can.import} />}
                                <AgreementPanel tenantSlug={tenantSlug} mayImport={view.can.import} list={list} balances={ledger.data?.balances} failed={Boolean(ledger.error)} mayRecord={view.can.record} onRecord={() => setRecording(true)} onShowMissing={readable && (() => set('look', 'COST_MISSING'))} raise={ledgerRaise} />
                            </>
                        )}
                        {list?.valuation && <ListValuation tenantSlug={tenantSlug} valuation={list.valuation} currency={list.currency} />}
                        {view && <ToConclude counts={view.counts} />}
                        {view && <ValuationsToConclude valuations={view.valuations} />}
                        {view && <ReadinessPanel tenantSlug={tenantSlug} auditId={view.audit.id} listId={list?.id} closed={view.closed} readiness={list?.readiness ?? view.withoutList} mayRequest={view.can.request} />}
                    </div>
                )
            }
            filters={
                readable
                    ? {
                          defs: filters,
                          searchId: 'inventory-search',
                          searchPlaceholder: t('searchPlaceholder'),
                          toolbarActions: (
                              <ToggleGroup
                                  size="sm"
                                  ariaLabel={t('order.label')}
                                  options={[
                                      { value: 'code', label: t('order.code') },
                                      { value: 'value', label: t('order.value') },
                                  ]}
                                  selected={order}
                                  selectAction={(next) => {
                                      setOrder(next === 'value' ? 'value' : 'code');
                                      keepInAddress({ order: next === 'value' ? 'value' : null });
                                  }}
                              />
                          ),
                      }
                    : undefined
            }
            banner={
                items.namesLeftOut ? (
                    <InlineNotice variant="info" id="inventory-names-left-out">
                        <div className="flex flex-wrap items-center gap-compact">
                            <span>{t('search.namesLeftOut')}</span>
                            <Button variant="secondary" size="sm" onClick={() => setNamesOf(typed)} id="inventory-search-names">
                                {t('search.names')}
                            </Button>
                        </div>
                    </InlineNotice>
                ) : items.lookAlikes ? (
                    <InlineNotice variant="info" id="inventory-look-alikes">
                        {t('search.lookAlikes', { typed })}
                    </InlineNotice>
                ) : undefined
            }
            table={{
                'data-testid': 'inventory-table',
                data: items.items,
                columns,
                getRowId,
                onRowClick: (row) => open(row.original.code),
                selectionEnabled: raise !== undefined,
                batchActions,
                loading: !noAudits && !error && (!view || items.loading),
                error: error ? extractMutationError(error, tData('loadFailed')) : itemsFailed,
                resourceName: (plural) => (plural ? t('resourcePlural') : t('resourceSingular')),
                emptyState,
            }}
            tableFooter={
                items.hasMore || items.narrow ? (
                    <div className="flex flex-col items-center gap-tight py-default">
                        {items.hasMore && (
                            <Button variant="secondary" size="sm" onClick={() => void items.more()} loading={items.loadingMore} id="inventory-more">
                                {tData('detail.showMore')}
                            </Button>
                        )}
                        {items.narrow && (
                            <p className="text-sm text-content-muted" id="inventory-narrow">
                                {t('search.narrow', { count: number(REGISTER_BY_VALUE_MAX) })}
                            </p>
                        )}
                        {items.moreFailed && (
                            <p className="text-sm text-content-error" role="alert">
                                {tData('loadFailed')}
                            </p>
                        )}
                    </div>
                ) : undefined
            }
        >
            {readable && openCode !== null && <ItemSheet key={openCode} tenantSlug={tenantSlug} datasetId={readable.id} code={openCode} onClose={() => open(null)} />}
            <SourceFollowUpDialog dialog={dialog} followUps={followUps} />
            {recording && view && list && (
                <BalanceModal
                    auditId={view.audit.id}
                    list={list}
                    lists={view.lists}
                    last={ledger.data ? balanceOf(list, ledger.data.balances) : null}
                    onClose={() => setRecording(false)}
                    onRecorded={() => {
                        setRecording(false);
                        void ledger.mutate();
                    }}
                />
            )}
        </EntityListPage>
    );
}
