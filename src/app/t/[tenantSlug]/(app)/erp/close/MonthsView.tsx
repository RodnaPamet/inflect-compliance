'use client';

/**
 * The months of a book (Inflect Business P18), newest first, each with where
 * it stands and its newest close. A row with a close opens it. A month is
 * closed in order, so an earlier open month is named when a later one starts.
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
import { CLOSE_MONTH_VARIANT, closeRunHref, mayStartClose, type CloseMonth } from '@/lib/erp/close/close-ui';
import { useGuardedPush } from '@/lib/nav/use-guarded-push';
import { useTenantContext } from '@/lib/tenant-context-provider';
import type { CloseViewProps } from './CloseClient';
import { ReopenModal } from './ReopenModal';
import { StartCloseModal } from './StartCloseModal';
import { useClosePeople } from './use-people';

/** When the newest close last moved: locked, else frozen, else started. */
function lastStep(month: CloseMonth): { key: 'lockedOn' | 'frozenOn' | 'startedOn'; at: string } | null {
    const { run } = month;
    if (!run) return null;
    if (run.lockedAt) return { key: 'lockedOn', at: run.lockedAt };
    if (run.frozenAt) return { key: 'frozenOn', at: run.frozenAt };
    return { key: 'startedOn', at: run.createdAt };
}

export function MonthsView({ bookId, months, reopenings, loading, rights, filterDefs, strip, notice, refresh }: CloseViewProps) {
    const t = useTranslations('modules');
    const toast = useToast();
    const push = useGuardedPush();
    const { tenantSlug } = useTenantContext();
    const nameOf = useClosePeople(rights.userId);
    const { state, search } = useFilters();
    const [starting, setStarting] = useState<string | null>(null);
    const [reopening, setReopening] = useState<CloseMonth | null>(null);
    const startable = useMemo(() => (rights.prepare ? months.filter(mayStartClose) : []), [months, rights.prepare]);
    const asked = useMemo(() => new Set(reopenings.filter((r) => r.reopeningStatus === 'REQUESTED').map((r) => r.periodCode)), [reopenings]);
    const open = (runId: string) => bookId && push(closeRunHref(tenantSlug, bookId, runId));

    const wanted = state.state?.[0];
    const term = search.trim();
    const rows = useMemo(
        () => months.filter((m) => (!wanted || m.state === wanted) && (!term || m.period.periodCode.includes(term))),
        [months, wanted, term],
    );

    const columns = useMemo(
        () =>
            createColumns<CloseMonth>([
                {
                    id: 'month',
                    header: t('erp.close.months.colMonth'),
                    accessorFn: (m) => m.period.periodCode,
                    cell: ({ row }) => (
                        <span className="flex flex-wrap items-center gap-tight">
                            <span className="font-medium tabular-nums text-content-emphasis">{row.original.period.periodCode}</span>
                            {row.original.next && <span className="text-xs text-content-muted">{t('erp.close.months.nextHint')}</span>}
                        </span>
                    ),
                },
                {
                    id: 'state',
                    header: t('erp.close.months.colState'),
                    accessorFn: (m) => m.state,
                    cell: ({ row }) => <StatusBadge variant={CLOSE_MONTH_VARIANT[row.original.state]}>{t(`erp.close.monthState.${row.original.state}`)}</StatusBadge>,
                },
                {
                    id: 'close',
                    header: t('erp.close.months.colClose'),
                    cell: ({ row }) => {
                        const { run } = row.original;
                        if (!run) return <span className="text-content-muted">{t('erp.close.months.notStarted')}</span>;
                        return run.closeStatus === 'REOPENED' ? t('erp.close.months.reopenedClose', { revision: run.revision }) : t('erp.close.months.closeNo', { revision: run.revision });
                    },
                },
                {
                    id: 'step',
                    header: t('erp.close.months.colStep'),
                    cell: ({ row }) => {
                        const step = lastStep(row.original);
                        return step ? (
                            <span className="whitespace-nowrap text-content-muted">{t(`erp.close.months.${step.key}`, { day: formatDate(step.at) })}</span>
                        ) : (
                            <span className="text-content-muted">—</span>
                        );
                    },
                },
                {
                    id: 'startedBy',
                    header: t('erp.close.months.colStartedBy'),
                    cell: ({ row }) => <span className="text-content-muted">{nameOf(row.original.run?.startedByUserId ?? null)}</span>,
                },
                {
                    id: 'actions',
                    header: '',
                    cell: ({ row }) => {
                        const month = row.original;
                        const code = month.period.periodCode;
                        if (!rights.prepare) return null;
                        if (month.reopenable && asked.has(code)) return <span className="text-xs text-content-muted">{t('erp.close.months.reopenAsked')}</span>;
                        const act = month.next && mayStartClose(month) ? 'start' : month.reopenable ? 'reopen' : null;
                        if (!act) return null;
                        return (
                            <Button
                                variant="secondary"
                                size="sm"
                                id={`erp-close-${act}-${code}`}
                                onClick={(e) => {
                                    e.stopPropagation();
                                    if (act === 'start') setStarting(code);
                                    else setReopening(month);
                                }}
                            >
                                {t(`erp.close.months.${act}`)}
                            </Button>
                        );
                    },
                },
            ]),
        [t, nameOf, rights.prepare, asked],
    );

    const stale = () => {
        setReopening(null);
        toast.error(t('erp.close.refusal.ERP_STALE_VERSION'));
        refresh();
    };
    const narrowed = Boolean(wanted) || term !== '';
    const empty = !bookId
        ? { title: t('erp.close.noBooks'), description: t('erp.close.noBooksDesc') }
        : narrowed
          ? { title: t('erp.close.months.emptyMatchingTitle'), description: t('erp.close.emptyMatchingDesc') }
          : { title: t('erp.close.months.noMonths'), description: t('erp.close.months.noMonthsDesc') };

    return (
        <EntityListPage<CloseMonth>
            header={{
                title: t('erp.close.title'),
                description: t('erp.close.description'),
                actions:
                    startable.length > 0 ? (
                        <Button
                            variant="primary"
                            icon={<Plus />}
                            onClick={() => setStarting((startable.find((m) => m.next) ?? startable[startable.length - 1]).period.periodCode)}
                            id="erp-close-new"
                        >
                            {t('erp.close.months.newClose')}
                        </Button>
                    ) : undefined,
            }}
            kpis={strip}
            banner={notice}
            filters={{ defs: filterDefs, searchId: 'erp-close-months-search', searchPlaceholder: t('erp.close.months.searchPlaceholder') }}
            table={{
                data: rows,
                columns,
                loading,
                getRowId: (m) => m.period.id,
                selectionEnabled: false,
                onRowClick: (row) => row.original.run && open(row.original.run.id),
                'data-testid': 'erp-close-months-table',
                resourceName: (plural) => (plural ? t('erp.close.months.resourcePlural') : t('erp.close.months.resourceSingular')),
                emptyState: <EmptyState icon={BulletList} title={empty.title} description={empty.description} />,
            }}
        >
            {starting && bookId && (
                <StartCloseModal
                    bookId={bookId}
                    months={startable}
                    nextCode={months.find((m) => m.next)?.period.periodCode ?? null}
                    initial={starting}
                    userId={rights.userId}
                    onClose={() => setStarting(null)}
                    onDone={open}
                />
            )}
            {reopening && bookId && (
                <ReopenModal
                    bookId={bookId}
                    period={reopening.period}
                    onClose={() => setReopening(null)}
                    onStale={stale}
                    onDone={() => {
                        setReopening(null);
                        toast.success(t('erp.close.reopen.done'));
                        refresh();
                    }}
                />
            )}
        </EntityListPage>
    );
}
