'use client';

/**
 * The requests to open a closed month again (Inflect Business P18), newest
 * request first. A row opens the request with who decides it and, once
 * approved, what it undid.
 */
import { useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Plus } from 'lucide-react';
import { EntityListPage } from '@/components/layout/EntityListPage';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { useFilters } from '@/components/ui/filter';
import { useToast } from '@/components/ui/hooks';
import { StatusBadge } from '@/components/ui/status-badge';
import { createColumns } from '@/components/ui/table';
import { BulletList } from '@inflect/ui/components/ui/icons/glyphs';
import { formatDate } from '@inflect/ui/lib/format-date';
import { ERP_REOPENING_CODES } from '@/lib/erp/close/codes';
import { CLOSE_REOPENING_VARIANT, closeCodeKey, closeVariant, type CloseReopeningRow } from '@/lib/erp/close/close-ui';
import type { CloseViewProps } from './CloseClient';
import { ReopeningSheet } from './ReopeningSheet';
import { ReopenModal } from './ReopenModal';
import { useClosePeople } from './use-people';

export function ReopeningsView({ bookId, months, reopenings, loading, rights, filterDefs, strip, notice, refresh }: CloseViewProps) {
    const t = useTranslations('modules');
    const toast = useToast();
    const nameOf = useClosePeople(rights.userId);
    const { state, search } = useFilters();
    const [asking, setAsking] = useState(false);
    const [openId, setOpenId] = useState<string | null>(null);
    const latest = months.find((m) => m.reopenable) ?? null;
    const mayAsk = rights.prepare && latest !== null && !reopenings.some((r) => r.reopeningStatus === 'REQUESTED' && r.periodCode === latest.period.periodCode);
    const opened = reopenings.find((r) => r.id === openId) ?? null;

    const wanted = state.status?.[0];
    const term = search.trim();
    const rows = useMemo(
        () => reopenings.filter((r) => (!wanted || r.reopeningStatus === wanted) && (!term || r.periodCode.includes(term))),
        [reopenings, wanted, term],
    );
    const columns = useMemo(
        () =>
            createColumns<CloseReopeningRow>([
                {
                    id: 'month',
                    header: t('erp.close.months.colMonth'),
                    accessorFn: (r) => r.periodCode,
                    cell: ({ row }) => <span className="font-medium tabular-nums text-content-emphasis">{row.original.periodCode}</span>,
                },
                {
                    id: 'reason',
                    header: t('erp.close.reopen.reason'),
                    cell: ({ row }) => t(`erp.close.reopeningCode.${closeCodeKey(ERP_REOPENING_CODES, row.original.requestCode)}`),
                },
                {
                    id: 'status',
                    header: t('erp.close.months.colState'),
                    accessorFn: (r) => r.reopeningStatus,
                    cell: ({ row }) => (
                        <StatusBadge variant={closeVariant(CLOSE_REOPENING_VARIANT, row.original.reopeningStatus)}>
                            {t(`erp.close.reopeningStatus.${closeCodeKey(CLOSE_REOPENING_VARIANT, row.original.reopeningStatus)}`)}
                        </StatusBadge>
                    ),
                },
                {
                    id: 'askedBy',
                    header: t('erp.close.reopen.colAskedBy'),
                    cell: ({ row }) => <span className="text-content-muted">{nameOf(row.original.requestedByUserId)}</span>,
                },
                {
                    id: 'asked',
                    header: t('erp.close.reopen.colAsked'),
                    accessorFn: (r) => r.createdAt,
                    cell: ({ row }) => <span className="whitespace-nowrap text-content-muted">{formatDate(row.original.createdAt)}</span>,
                },
            ]),
        [t, nameOf],
    );

    const stale = () => {
        setAsking(false);
        toast.error(t('erp.close.refusal.ERP_STALE_VERSION'));
        refresh();
    };
    const narrowed = Boolean(wanted) || term !== '';

    return (
        <EntityListPage<CloseReopeningRow>
            header={{
                title: t('erp.close.title'),
                description: t('erp.close.description'),
                actions: mayAsk ? (
                    <Button variant="primary" icon={<Plus />} onClick={() => setAsking(true)} id="erp-close-reopening-new">
                        {t('erp.close.reopen.newReopening')}
                    </Button>
                ) : undefined,
            }}
            kpis={strip}
            banner={notice}
            filters={{ defs: filterDefs, searchId: 'erp-close-reopenings-search', searchPlaceholder: t('erp.close.reopen.searchPlaceholder') }}
            table={{
                data: rows,
                columns,
                loading,
                getRowId: (r) => r.id,
                selectionEnabled: false,
                onRowClick: (row) => setOpenId(row.original.id),
                'data-testid': 'erp-close-reopenings-table',
                resourceName: (plural) => (plural ? t('erp.close.reopen.resourcePlural') : t('erp.close.reopen.resourceSingular')),
                emptyState: (
                    <EmptyState
                        icon={BulletList}
                        title={narrowed ? t('erp.close.reopen.emptyMatchingTitle') : t('erp.close.reopen.noReopenings')}
                        description={narrowed ? t('erp.close.emptyMatchingDesc') : t('erp.close.reopen.noReopeningsDesc')}
                    />
                ),
            }}
        >
            {asking && bookId && latest && (
                <ReopenModal
                    bookId={bookId}
                    period={latest.period}
                    onClose={() => setAsking(false)}
                    onStale={stale}
                    onDone={() => {
                        setAsking(false);
                        toast.success(t('erp.close.reopen.done'));
                        refresh();
                    }}
                />
            )}
            {opened && bookId && <ReopeningSheet key={opened.id} bookId={bookId} reopening={opened} rights={rights} onClose={() => setOpenId(null)} onChanged={refresh} />}
        </EntityListPage>
    );
}
