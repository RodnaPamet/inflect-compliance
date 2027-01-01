'use client';

/**
 * The company's deadlines in one list (Inflect Business P30): the next one
 * first, each with its authority, its day, how it stands and its task. A day
 * nobody confirmed says so. Opening a line shows the text it rests on.
 *
 * It opens on what is still ahead or unanswered; the whole year is one click
 * away. The company, the year, the filters and the view live in the URL.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { formatDate } from '@inflect/ui/lib/format-date';
import { BulletList, Plus } from '@inflect/ui/components/ui/icons/glyphs';
import { EntityListPage } from '@/components/layout/EntityListPage';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { FilterProvider, useFilterContext, useFilters } from '@/components/ui/filter';
import { useToast } from '@/components/ui/hooks';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import { createColumns } from '@/components/ui/table';
import { ToggleGroup } from '@/components/ui/toggle-group';
import { deadlinesPath, DUTY_SHOWN_VARIANT, dutyKey, dutyShown, isComing, type DeadlinesWire, type DutyRowWire } from '@/lib/erp/duties/duties-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useErpT } from '../_shared/use-erp-ui';
import { DutySheet } from './DutySheet';
import { buildErpDeadlineFilters, ERP_DEADLINE_FILTER_KEYS, type DeadlineFilterOptions } from './filter-defs';
import { NoteEventModal } from './NoteEventModal';
import { useDutyPeriod } from './use-duty-period';

type View = 'coming' | 'all';

interface Props {
    books: Array<{ id: string; code: string; entityLabel: string; archived: boolean }>;
    initialBookId: string | null;
    initialYear: string;
    years: string[];
    today: string;
    initialView: View;
    serverFilters: Record<string, string>;
    deadlines: DeadlinesWire | null;
    userId: string;
}

function useFilterDefs(options: DeadlineFilterOptions) {
    const t = useErpT();
    const tGroup = useTranslations('common.filterGroups');
    return useMemo(() => buildErpDeadlineFilters(t, (k) => tGroup(k as Parameters<typeof tGroup>[0]), options), [t, tGroup, options]);
}

export function DeadlinesClient(props: Props) {
    const { books, years, serverFilters } = props;
    const defs = useFilterDefs(useMemo(() => ({ books, years }), [books, years]));
    const filterCtx = useFilterContext(defs, [...ERP_DEADLINE_FILTER_KEYS], { serverFilters });
    return (
        <FilterProvider value={filterCtx}>
            <DeadlinesInner {...props} defs={defs} />
        </FilterProvider>
    );
}

function writeView(view: View): void {
    const url = new URL(window.location.href);
    if (view === 'coming') url.searchParams.delete('view');
    else url.searchParams.set('view', view);
    window.history.replaceState(window.history.state, '', url.toString());
}

function DutyBadge({ row, today }: { row: DutyRowWire; today: string }) {
    const t = useErpT();
    const value = dutyShown(row, today);
    return <StatusBadge variant={DUTY_SHOWN_VARIANT[value]}>{t(`erp.deadlines.shown.${value}`)}</StatusBadge>;
}

function DeadlinesInner({ books, initialBookId, initialYear, today, initialView, deadlines, userId, defs }: Props & { defs: ReturnType<typeof buildErpDeadlineFilters> }) {
    const t = useErpT();
    const toast = useToast();
    const period = useDutyPeriod();
    const { state } = useFilters();
    const [view, setView] = useState<View>(initialView);
    const [openKey, setOpenKey] = useState<string | null>(null);
    const [noting, setNoting] = useState(false);
    useEffect(() => {
        const sync = () => setView(new URLSearchParams(window.location.search).get('view') === 'all' ? 'all' : 'coming');
        window.addEventListener('popstate', sync);
        return () => window.removeEventListener('popstate', sync);
    }, []);
    const show = useCallback((next: View) => {
        writeView(next);
        setView(next);
    }, []);

    const bookId = state.book?.[0] ?? initialBookId;
    const year = state.year?.[0] ?? initialYear;
    const book = books.find((b) => b.id === bookId) ?? null;
    const read = useTenantSWR<DeadlinesWire>(bookId ? deadlinesPath(bookId, year) : null, {
        fallbackData: bookId === initialBookId && year === initialYear && deadlines ? deadlines : undefined,
    });
    const { mutate } = read;
    const data = read.data ?? null;
    const authority = state.authority?.[0];
    const standing = state.standing?.[0];
    const rows = useMemo(
        () => (data?.rows ?? []).filter((r) => (view === 'all' || standing || isComing(r, today)) && (!authority || r.authority === authority) && (!standing || dutyShown(r, today) === standing)),
        [data, view, authority, standing, today],
    );
    const opened = data?.rows.find((r) => dutyKey(r) === openKey) ?? null;
    const mayWrite = Boolean(data?.can.record) && !book?.archived;

    const columns = useMemo(
        () =>
            createColumns<DutyRowWire>([
                {
                    id: 'due',
                    header: t('erp.deadlines.col.due'),
                    accessorFn: (r) => r.dueDay,
                    cell: ({ row: { original: r } }) => (
                        <span className="flex flex-col whitespace-nowrap">
                            <span className={r.overdue ? 'text-content-error' : 'text-content-default'}>{formatDate(r.dueDay)}</span>
                            {r.doubts.length > 0 ? (
                                <span className="text-xs text-content-warning">{t('erp.deadlines.unconfirmed')}</span>
                            ) : (
                                r.moved && <span className="text-xs text-content-muted">{t('erp.deadlines.movedFrom', { day: formatDate(r.nominalDay) })}</span>
                            )}
                        </span>
                    ),
                },
                {
                    id: 'duty',
                    header: t('erp.deadlines.col.duty'),
                    accessorFn: (r) => r.code,
                    cell: ({ row: { original: r } }) => (
                        <span className="flex flex-col">
                            <span className="font-medium text-content-emphasis">{t(`erp.deadlines.duty.${r.code}`)}</span>
                            <span className="text-xs text-content-muted">{r.count === null ? period(r.period) : t('erp.deadlines.events', { count: r.count })}</span>
                        </span>
                    ),
                },
                {
                    id: 'authority',
                    header: t('erp.deadlines.col.authority'),
                    accessorFn: (r) => r.authority,
                    cell: ({ row }) => <span className="text-content-muted">{t(`erp.deadlines.authority.${row.original.authority}`)}</span>,
                },
                {
                    id: 'standing',
                    header: t('erp.deadlines.col.standing'),
                    accessorFn: (r) => dutyShown(r, today),
                    cell: ({ row }) => <DutyBadge row={row.original} today={today} />,
                },
                {
                    id: 'task',
                    header: t('erp.deadlines.col.task'),
                    accessorFn: (r) => r.task?.key ?? '',
                    cell: ({ row }) => <span className="text-content-muted">{row.original.task?.key ?? '—'}</span>,
                },
            ]),
        [t, period, today],
    );

    const banner = read.error ? (
        <InlineNotice variant="error" id="erp-deadlines-notice">{t('erp.deadlines.loadFailed')}</InlineNotice>
    ) : data ? (
        <InlineNotice variant="info" id="erp-deadlines-notice">
            {t('erp.deadlines.notReviewed', { day: formatDate(data.rules.readOn) })} {!data.employmentShown && t('erp.deadlines.employmentHidden')}
            {data.truncated && ` ${t('erp.deadlines.truncated')}`}
        </InlineNotice>
    ) : undefined;
    const empty = !bookId
        ? { title: t('erp.filings.noBooks'), description: t('erp.filings.noBooksDesc') }
        : { title: t('erp.deadlines.emptyTitle'), description: t('erp.deadlines.emptyDesc') };

    return (
        <EntityListPage<DutyRowWire>
            header={{
                title: t('erp.deadlines.title'),
                description: t('erp.deadlines.description'),
                actions: mayWrite ? (
                    <Button variant="secondary" icon={<Plus />} id="erp-deadlines-note" onClick={() => setNoting(true)}>
                        {t('erp.deadlines.note.action')}
                    </Button>
                ) : undefined,
            }}
            banner={banner}
            filters={{
                defs,
                toolbarActions: (
                    <ToggleGroup
                        ariaLabel={t('erp.deadlines.view.label')}
                        options={(['coming', 'all'] as const).map((value) => ({ value, label: t(`erp.deadlines.view.${value}`), id: `erp-deadlines-view-${value}` }))}
                        selected={view}
                        selectAction={(next) => show(next === 'all' ? 'all' : 'coming')}
                    />
                ),
            }}
            table={{
                data: rows,
                columns,
                loading: Boolean(bookId) && !data && !read.error,
                getRowId: dutyKey,
                selectionEnabled: false,
                onRowClick: ({ original }) => setOpenKey(dutyKey(original)),
                'data-testid': 'erp-deadlines-table',
                resourceName: (plural) => t(plural ? 'erp.deadlines.resourcePlural' : 'erp.deadlines.resourceSingular'),
                emptyState: <EmptyState icon={BulletList} title={empty.title} description={empty.description} />,
            }}
        >
            {opened && bookId && (
                <DutySheet
                    key={dutyKey(opened)}
                    row={opened}
                    bookId={bookId}
                    today={today}
                    userId={userId}
                    canRecord={mayWrite}
                    canOpenTask={opened.taskable && !book?.archived}
                    onClose={() => setOpenKey(null)}
                    onChanged={() => void mutate()}
                />
            )}
            {noting && bookId && (
                <NoteEventModal
                    bookId={bookId}
                    today={today}
                    health={Boolean(data?.can.noteHealth)}
                    onClose={() => setNoting(false)}
                    onDone={() => {
                        setNoting(false);
                        toast.success(t('erp.deadlines.note.done'));
                        void mutate();
                    }}
                />
            )}
        </EntityListPage>
    );
}
