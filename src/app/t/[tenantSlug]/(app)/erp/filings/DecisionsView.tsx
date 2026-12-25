'use client';

/**
 * Whether the company owes the yearly corporate tax return and the SAF-T file
 * (Inflect Business P19), every decision newest first. A row opens what it
 * rests on and, for whoever may, its approval.
 */
import { useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Plus } from 'lucide-react';
import { EntityListPage } from '@/components/layout/EntityListPage';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { useFilters } from '@/components/ui/filter';
import { useToast } from '@/components/ui/hooks';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import { createColumns } from '@/components/ui/table';
import { BulletList } from '@inflect/ui/components/ui/icons/glyphs';
import { ERP_PACKET_SERVICES } from '@/lib/erp/filing/contract';
import { filingScopesPath, scopeVariant, type FilingScopeRowWire, type FilingScopesWire } from '@/lib/erp/filing/filing-ui';
import { useClosePeople } from '../close/use-people';
import { useTaxPages } from '../tax/use-tax-pages';
import type { FilingViewProps } from './FilingsClient';
import { ScopeModal } from './ScopeModal';
import { ScopeSheet } from './ScopeSheet';
import { useFilingSpan } from './use-filing-words';

export function DecisionsView({ bookId, year, today, archived, userId, filterDefs, strip, notice, refresh }: FilingViewProps) {
    const t = useTranslations('modules');
    const toast = useToast();
    const nameOf = useClosePeople(userId);
    const span = useFilingSpan();
    const { state } = useFilters();
    const service = ERP_PACKET_SERVICES.find((s) => s === state.service?.[0]) ?? null;
    const wanted = state.decision?.[0];
    const list = useTaxPages<FilingScopeRowWire, FilingScopesWire>(bookId ? filingScopesPath(bookId, service ?? undefined) : null);
    const [stating, setStating] = useState(false);
    const [openId, setOpenId] = useState<string | null>(null);
    const opened = list.rows.find((r) => r.id === openId) ?? null;
    const rows = useMemo(() => list.rows.filter((r) => !wanted || r.scopeStatus === wanted), [list.rows, wanted]);
    const reread = () => {
        list.reread();
        refresh();
    };

    const columns = useMemo(
        () =>
            createColumns<FilingScopeRowWire>([
                {
                    id: 'filing',
                    header: t('erp.filings.calendar.colFiling'),
                    accessorFn: (r) => r.filingService,
                    cell: ({ row }) => <span className="font-medium text-content-emphasis">{t(`erp.filings.service.${row.original.filingService}`)}</span>,
                },
                {
                    id: 'decision',
                    header: t('erp.filings.scope.colPosition'),
                    accessorFn: (r) => r.scopeDecision,
                    cell: ({ row: { original: r } }) => (
                        <span className="flex flex-col">
                            <span className="text-content-default">{t(`erp.filings.decision.${r.scopeDecision}`)}</span>
                            <span className="text-xs text-content-muted">{span(r.effectiveFrom, r.effectiveTo)}</span>
                        </span>
                    ),
                },
                {
                    id: 'basis',
                    header: t('erp.filings.scope.basisLabel'),
                    cell: ({ row }) => <span className="text-content-muted">{t(`erp.filings.scopeBasis.${row.original.basisCode}`)}</span>,
                },
                {
                    id: 'status',
                    header: t('erp.filings.submissions.colStatus'),
                    accessorFn: (r) => r.scopeStatus,
                    cell: ({ row }) => <StatusBadge variant={scopeVariant(row.original.scopeStatus)}>{t(`erp.filings.scopeStatus.${row.original.scopeStatus}`)}</StatusBadge>,
                },
                {
                    id: 'statedBy',
                    header: t('erp.filings.scope.statedBy'),
                    cell: ({ row }) => <span className="text-content-muted">{nameOf(row.original.statedByUserId)}</span>,
                },
            ]),
        [t, span, nameOf],
    );

    const empty = !bookId
        ? { title: t('erp.filings.noBooks'), description: t('erp.filings.noBooksDesc') }
        : service || wanted
          ? { title: t('erp.filings.scope.emptyMatchingTitle'), description: t('erp.filings.emptyMatchingDesc') }
          : { title: t('erp.filings.scope.noDecisions'), description: t('erp.filings.scope.noDecisionsDesc') };

    return (
        <EntityListPage<FilingScopeRowWire>
            header={{
                title: t('erp.filings.title'),
                description: t('erp.filings.description'),
                actions:
                    bookId && !archived && list.first?.can.propose ? (
                        <Button variant="primary" icon={<Plus />} onClick={() => setStating(true)} id="erp-scope-new">
                            {t('erp.filings.scope.newDecision')}
                        </Button>
                    ) : undefined,
            }}
            kpis={strip}
            banner={
                notice ?? (
                    <InlineNotice variant={list.failed ? 'error' : 'info'} id="erp-filings-decisions-notice">
                        {t(list.failed ? 'erp.filings.loadFailed' : 'erp.filings.scope.how')}
                    </InlineNotice>
                )
            }
            filters={{ defs: filterDefs }}
            table={{
                data: rows,
                columns,
                loading: list.loading,
                getRowId: (r) => r.id,
                selectionEnabled: false,
                onRowClick: (row) => setOpenId(row.original.id),
                'data-testid': 'erp-filings-decisions-table',
                resourceName: (plural) => (plural ? t('erp.filings.scope.resourcePlural') : t('erp.filings.scope.resourceSingular')),
                emptyState: <EmptyState icon={BulletList} title={empty.title} description={empty.description} />,
            }}
            tableFooter={
                list.hasMore ? (
                    <div className="flex justify-center pt-default">
                        <Button variant="secondary" onClick={() => void list.showMore()} loading={list.loadingMore} disabled={list.loadingMore} id="erp-filings-decisions-more">
                            {t('erp.filings.showMore')}
                        </Button>
                    </div>
                ) : undefined
            }
        >
            {stating && bookId && (
                <ScopeModal
                    bookId={bookId}
                    service={service}
                    year={year}
                    today={today}
                    onClose={() => setStating(false)}
                    onDone={() => {
                        setStating(false);
                        toast.success(t('erp.filings.scope.stated'));
                        reread();
                    }}
                />
            )}
            {opened && (
                <ScopeSheet
                    scope={opened}
                    userId={userId}
                    onClose={() => setOpenId(null)}
                    onChanged={({ ok, text }) => {
                        if (ok) toast.success(text);
                        else toast.error(text);
                        reread();
                    }}
                />
            )}
        </EntityListPage>
    );
}
