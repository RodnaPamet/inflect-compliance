'use client';

/**
 * What was sent to НАП and what came of it (Inflect Business P19). The ones
 * somebody still has to act on come first, the longest waiting on top, each
 * with its owner and its next step. A row opens its packet, where the step is
 * recorded.
 */
import { useMemo } from 'react';
import { useTranslations } from 'next-intl';
import { EntityListPage } from '@/components/layout/EntityListPage';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { useFilters } from '@/components/ui/filter';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import { createColumns } from '@/components/ui/table';
import { BulletList } from '@inflect/ui/components/ui/icons/glyphs';
import { attemptVariant, filingAttemptsPath, packetHref, type FilingAttemptsWire, type FilingAttemptWire, type UnresolvedAttemptWire } from '@/lib/erp/filing/filing-ui';
import { useGuardedPush } from '@/lib/nav/use-guarded-push';
import { useTenantContext } from '@/lib/tenant-context-provider';
import { formatDate } from '@inflect/ui/lib/format-date';
import { useClosePeople } from '../close/use-people';
import { useTaxPages } from '../tax/use-tax-pages';
import type { FilingViewProps } from './FilingsClient';
import { useFilingPeriod } from './use-filing-words';

type Row = FilingAttemptWire & Partial<Pick<UnresolvedAttemptWire, 'ageDays' | 'newestPacket'>>;

export function SubmissionsView({ bookId, unresolved, userId, filterDefs, strip, notice }: FilingViewProps) {
    const t = useTranslations('modules');
    const push = useGuardedPush();
    const { tenantSlug } = useTenantContext();
    const nameOf = useClosePeople(userId);
    const period = useFilingPeriod();
    const { state } = useFilters();
    const service = state.service?.[0];
    const status = state.status?.[0];
    const list = useTaxPages<FilingAttemptWire, FilingAttemptsWire>(bookId ? filingAttemptsPath(bookId, { service, status }) : null);
    const rows = useMemo<Row[]>(() => {
        const waiting = (unresolved?.rows ?? []).filter((r) => (!service || r.filingService === service) && (!status || r.attemptStatus === status));
        const first = new Set(waiting.map((r) => r.id));
        return [...waiting, ...list.rows.filter((r) => !first.has(r.id))];
    }, [unresolved, list.rows, service, status]);

    const columns = useMemo(
        () =>
            createColumns<Row>([
                {
                    id: 'filing',
                    header: t('erp.filings.calendar.colFiling'),
                    accessorFn: (r) => r.filingService,
                    cell: ({ row: { original: r } }) => (
                        <span className="flex flex-col">
                            <span className="font-medium text-content-emphasis">{t(`erp.filings.service.${r.filingService}`)}</span>
                            <span className="text-xs text-content-muted">{t('erp.filings.submissions.which', { period: period(r.periodLabel), revision: r.packetRevision, no: r.attemptNo })}</span>
                        </span>
                    ),
                },
                {
                    id: 'status',
                    header: t('erp.filings.submissions.colStatus'),
                    accessorFn: (r) => r.status,
                    cell: ({ row }) => <StatusBadge variant={attemptVariant(row.original.status)}>{t(`erp.filings.attemptStatus.${row.original.status}`)}</StatusBadge>,
                },
                {
                    id: 'step',
                    header: t('erp.filings.calendar.colStep'),
                    cell: ({ row: { original: r } }) =>
                        r.ageDays === undefined ? (
                            <span className="text-content-muted">—</span>
                        ) : (
                            <span className="flex flex-col">
                                <span className="text-content-default">{t(`erp.filings.nextStep.${r.nextStep}`)}</span>
                                <span className="text-xs text-content-muted">{r.ageDays === 0 ? t('erp.filings.submissions.openedToday') : t('erp.filings.submissions.waits', { count: r.ageDays })}</span>
                            </span>
                        ),
                },
                {
                    id: 'owner',
                    header: t('erp.filings.calendar.colOwner'),
                    cell: ({ row }) => <span className="text-content-muted">{nameOf(row.original.ownerUserId)}</span>,
                },
                {
                    id: 'incoming',
                    header: t('erp.filings.attempt.incomingNumber'),
                    accessorFn: (r) => r.incomingNumber ?? '',
                    cell: ({ row }) => <span className="font-mono text-content-muted">{row.original.incomingNumber ?? '—'}</span>,
                },
                {
                    id: 'prepared',
                    header: t('erp.filings.submissions.colPrepared'),
                    accessorFn: (r) => r.createdAt,
                    cell: ({ row }) => <span className="whitespace-nowrap text-content-muted">{formatDate(row.original.createdAt)}</span>,
                },
            ]),
        [t, period, nameOf],
    );

    const empty = !bookId
        ? { title: t('erp.filings.noBooks'), description: t('erp.filings.noBooksDesc') }
        : service || status
          ? { title: t('erp.filings.submissions.emptyMatchingTitle'), description: t('erp.filings.emptyMatchingDesc') }
          : { title: t('erp.filings.submissions.noSubmissions'), description: t('erp.filings.submissions.noSubmissionsDesc') };

    return (
        <EntityListPage<Row>
            header={{ title: t('erp.filings.title'), description: t('erp.filings.description') }}
            kpis={strip}
            banner={
                notice ?? (
                    <InlineNotice variant={list.failed ? 'error' : 'info'} id="erp-filings-submissions-notice">
                        {t(list.failed ? 'erp.filings.loadFailed' : 'erp.filings.submissions.notSent')}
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
                // The step is taken on the newest packet: a rejected one is corrected by its successor.
                onRowClick: ({ original: r }) => push(packetHref(tenantSlug, r.newestPacket?.id ?? r.packetId)),
                'data-testid': 'erp-filings-submissions-table',
                resourceName: (plural) => (plural ? t('erp.filings.submissions.resourcePlural') : t('erp.filings.submissions.resourceSingular')),
                emptyState: <EmptyState icon={BulletList} title={empty.title} description={empty.description} />,
            }}
            tableFooter={
                list.hasMore ? (
                    <div className="flex justify-center pt-default">
                        <Button variant="secondary" onClick={() => void list.showMore()} loading={list.loadingMore} disabled={list.loadingMore} id="erp-filings-submissions-more">
                            {t('erp.filings.showMore')}
                        </Button>
                    </div>
                ) : undefined
            }
        />
    );
}
