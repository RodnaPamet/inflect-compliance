'use client';

/**
 * CRM's finance queue (Inflect Business P06.3d): every accepted quote
 * revision handed to finance, newest first, by status. A finance reviewer
 * opens an entry beside the list (`intent=<id>` in the URL) to check it
 * against the accepted revision and its stored PDFs, and holds or releases
 * it. Since P07.1b the reviewer also hands queued entries off to their own
 * invoicing system (one numbered handoff and its file), reads every handoff
 * made, and attaches the invoice each entry became. Nothing here issues an
 * invoice or sends a message: finance invoices outside Inflect. The
 * evidence chain sheet (roadmap F5) lists, read-only, the entries whose
 * record has a gap since finance took them. While CRM is held after a
 * database restore, a notice offers to record again the attempt of an
 * invoice a book holds and the restored database does not.
 */
import { useCallback, useMemo, useState } from 'react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { useSWRConfig } from 'swr';
import { EntityListPage } from '@/components/layout/EntityListPage';
import { FilterProvider, useFilterContext, useFilters } from '@/components/ui/filter';
import { createColumns } from '@/components/ui/table';
import { StatusBadge } from '@/components/ui/status-badge';
import { EmptyState } from '@/components/ui/empty-state';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Button } from '@/components/ui/button';
import { buttonVariants } from '@/components/ui/button-variants';
import { formatDate } from '@inflect/ui/lib/format-date';
import { OfficeBuilding } from '@inflect/ui/components/ui/icons/glyphs/office-building';
import { FileStack, ListChecks, Send } from 'lucide-react';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import type { CrmPage } from '../_shared/crm-ui';
import { useCrmHref, useCrmT, useMemberName } from '../_shared/use-crm-ui';
import { useCrmList } from '../_shared/use-crm-list';
import { LoadMoreFooter } from '../_shared/LoadMoreFooter';
import { formatQuoteMinor } from '../quotes/quote-ui';
import { buildCrmFinanceFilters, CRM_FINANCE_FILTER_KEYS } from './filter-defs';
import { EVIDENCE_CHAIN_PATH, INTENT_STATUS_VARIANT, intentListPath, intentListQuery, type IntentWire } from './finance-ui';
import { HandoffModal } from './HandoffModal';
import { HandoffsSheet } from './HandoffsSheet';
import { EvidenceChainSheet } from './EvidenceChainSheet';
import { IntentSheet } from './IntentSheet';
import { LostInvoices } from './LostInvoices';

interface Props {
    initial: CrmPage<IntentWire>;
    /** The API path the server read `initial` with. */
    initialPath: string;
    initialFilters: Record<string, string>;
    /** The entry the URL opened (`intent=<id>`), if any. */
    initialIntentId: string | null;
}

function useFilterDefs() {
    const t = useCrmT();
    const tGroup = useTranslations('common.filterGroups');
    return useMemo(() => buildCrmFinanceFilters(t, (k) => tGroup(k as Parameters<typeof tGroup>[0])), [t, tGroup]);
}

export function FinanceQueueClient(props: Props) {
    const filters = useFilterDefs();
    const filterCtx = useFilterContext(filters, [...CRM_FINANCE_FILTER_KEYS], { serverFilters: props.initialFilters });
    return (
        <FilterProvider value={filterCtx}>
            <FinanceQueueInner {...props} />
        </FilterProvider>
    );
}

/** Keep the open entry in the URL without a navigation, so a reload or a shared link opens it again. */
function writeOpenIntent(id: string | null): void {
    const url = new URL(window.location.href);
    if (id) url.searchParams.set('intent', id);
    else url.searchParams.delete('intent');
    window.history.replaceState(window.history.state, '', url.toString());
}

function FinanceQueueInner({ initial, initialPath, initialIntentId }: Props) {
    const t = useCrmT();
    const href = useCrmHref();
    const locale = useLocale();
    const filterDefs = useFilterDefs();
    const { state, hasActive } = useFilters();
    const memberName = useMemberName(t('crm.common.unknownMember'));
    const [openId, setOpenId] = useState<string | null>(initialIntentId);
    const [handingOff, setHandingOff] = useState(false);
    const [listingHandoffs, setListingHandoffs] = useState(false);
    const [readingChain, setReadingChain] = useState(false);

    const query = useMemo(() => intentListQuery({ status: state.status?.[0] }), [state.status]);
    const path = intentListPath(query);
    const pageAfter = useCallback((cursor: string) => intentListPath(query, cursor), [query]);
    const list = useCrmList<IntentWire>(path, pageAfter, { path: initialPath, page: initial });

    const { mutate } = useSWRConfig();
    const apiUrl = useTenantApiUrl();
    const { reload } = list;
    // An entry changed: the list reads again, and the evidence chain's last answer
    // is dropped, so its sheet opens on a new reading and never on the old one.
    const entryChanged = useCallback(() => {
        reload();
        void mutate(apiUrl(EVIDENCE_CHAIN_PATH), undefined, { revalidate: true });
    }, [reload, mutate, apiUrl]);

    const open = useCallback((id: string | null) => {
        setOpenId(id);
        writeOpenIntent(id);
    }, []);

    const columns = useMemo(
        () =>
            createColumns<IntentWire>([
                {
                    id: 'quote',
                    header: t('crm.finance.colQuote'),
                    accessorFn: (r) => r.quoteNumber,
                    cell: ({ row }) => (
                        <span className="font-medium text-content-default">
                            {t('crm.finance.reference', { reference: row.original.quoteReference, revision: row.original.revisionNumber })}
                        </span>
                    ),
                },
                {
                    id: 'buyer',
                    header: t('crm.finance.colBuyer'),
                    accessorFn: (r) => r.buyerName,
                    cell: ({ row }) => <span className="text-content-default">{row.original.buyerName}</span>,
                },
                {
                    id: 'gross',
                    header: t('crm.finance.colGross'),
                    accessorFn: (r) => r.grossMinor,
                    cell: ({ row }) => (
                        <span className="whitespace-nowrap tabular-nums text-content-default">
                            {formatQuoteMinor(row.original.grossMinor, row.original.currency, locale)}
                        </span>
                    ),
                },
                {
                    id: 'status',
                    header: t('crm.finance.colStatus'),
                    accessorFn: (r) => r.status,
                    cell: ({ row }) => (
                        <span className="flex flex-wrap items-center gap-compact">
                            <StatusBadge variant={INTENT_STATUS_VARIANT[row.original.status]} size="sm">
                                {t(`crm.finance.status.${row.original.status}`)}
                            </StatusBadge>
                            {row.original.holdReasonCode && (
                                <span className="text-xs text-content-muted">{t(`crm.finance.holdReason.${row.original.holdReasonCode}`)}</span>
                            )}
                        </span>
                    ),
                },
                {
                    id: 'offered',
                    header: t('crm.finance.colOffered'),
                    accessorFn: (r) => r.offeredAt,
                    cell: ({ row }) => <span className="whitespace-nowrap text-content-muted">{formatDate(row.original.offeredAt)}</span>,
                },
                {
                    id: 'by',
                    header: t('crm.finance.colOfferedBy'),
                    accessorFn: (r) => r.offeredByUserId,
                    cell: ({ row }) => (
                        <span className="text-content-muted">{memberName(row.original.offeredByUserId) ?? t('crm.common.unknownMember')}</span>
                    ),
                },
            ]),
        [t, locale, memberName],
    );

    return (
        <EntityListPage<IntentWire>
            header={{
                back: { smart: true },
                title: t('crm.finance.title'),
                description: t('crm.finance.description'),
                actions: (
                    <>
                        <Link href={href('crm/finance/accounting')} prefetch={false} className={buttonVariants({ variant: 'secondary' })} id="crm-finance-accounting-open">
                            {t('crm.finance.accounting.openLink')}
                        </Link>
                        <Button variant="secondary" icon={<ListChecks />} onClick={() => setReadingChain(true)} id="crm-finance-evidence-chain-open">
                            {t('crm.finance.evidenceChain.action')}
                        </Button>
                        <Button variant="secondary" icon={<FileStack />} onClick={() => setListingHandoffs(true)} id="crm-finance-handoffs-open">
                            {t('crm.finance.handoffs.action')}
                        </Button>
                        <Button variant="secondary" icon={<Send />} onClick={() => setHandingOff(true)} id="crm-finance-handoff-open">
                            {t('crm.finance.handoff.action')}
                        </Button>
                    </>
                ),
            }}
            filters={{ defs: filterDefs }}
            banner={
                <>
                    {list.failed && (
                        <InlineNotice variant="error" id="crm-finance-error">
                            {t('crm.common.loadFailed')}
                        </InlineNotice>
                    )}
                    <LostInvoices
                        onRecorded={(intentId) => {
                            list.reload();
                            open(intentId);
                        }}
                    />
                </>
            }
            table={{
                data: list.rows,
                columns,
                getRowId: (r) => r.id,
                onRowClick: (row) => open(row.original.id),
                selectionEnabled: false,
                'data-testid': 'crm-finance-table',
                resourceName: (plural) => (plural ? t('crm.finance.resourcePlural') : t('crm.finance.resourceSingular')),
                emptyState: (
                    <EmptyState
                        icon={OfficeBuilding}
                        title={hasActive ? t('crm.finance.emptyMatchingTitle') : t('crm.finance.emptyTitle')}
                        description={hasActive ? t('crm.finance.emptyMatchingDesc') : t('crm.finance.emptyDesc')}
                    />
                ),
            }}
            tableFooter={<LoadMoreFooter list={list} id="crm-finance-more" />}
        >
            {openId && (
                <IntentSheet
                    key={openId}
                    intentId={openId}
                    memberName={memberName}
                    onClose={() => open(null)}
                    onChanged={entryChanged}
                    onOpenIntent={(id) => open(id)}
                />
            )}
            {listingHandoffs && (
                <HandoffsSheet
                    memberName={memberName}
                    onClose={() => setListingHandoffs(false)}
                    onOpenIntent={(id) => {
                        setListingHandoffs(false);
                        open(id);
                    }}
                />
            )}
            {readingChain && (
                <EvidenceChainSheet
                    onClose={() => setReadingChain(false)}
                    onOpenIntent={(id) => {
                        setReadingChain(false);
                        open(id);
                    }}
                />
            )}
            <HandoffModal open={handingOff} onClose={() => setHandingOff(false)} onDone={entryChanged} />
        </EntityListPage>
    );
}
