'use client';

/**
 * Timesheets (Islestone module A20c; Islestone's
 * `components/time/TimesheetsView.tsx`, sub-phase 3.4c, same licensor; its
 * owner decisions 256, 266, 269 and 270): the weeks waiting for a decision,
 * oldest first, and those decided in the last 12 weeks.
 *
 *   - A row opens the week in a sheet, read-only: the item-by-day table of My
 *     time, what the person said they did, and Approve, Return or Reopen as the
 *     server offers them for that week (`viewer`).
 *   - Return and Reopen ask for an explanation first; only the person sees it.
 */
import { useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';

import { EntityListPage } from '@/components/layout/EntityListPage';
import type { PageHeaderBack } from '@/components/layout/PageHeader';
import { useDurationText } from '@/components/pm/work-items/fields/EstimateInput';
import { Button } from '@/components/ui/button';
import { useToast } from '@/components/ui/hooks';
import { Sheet } from '@/components/ui/sheet';
import { createColumns, DataTable } from '@/components/ui/table';
import { ToggleGroup } from '@/components/ui/toggle-group';
import type { TimeEntryItem } from '@/lib/pm/time/entries';
import type { TimeAffordances, TimesheetDetailData, TimesheetListRow } from '@/lib/pm/time/timesheets';
import { addDays } from '@/lib/pm/time/week';
import { Heading } from '@inflect/ui/components/ui/typography';
import { formatDate, formatDateRange } from '@inflect/ui/lib/format-date';

import { ExplanationDialog } from './ExplanationDialog';
import { dayHeading } from './time-format';
import { TimeTabs } from './TimeTabs';
import { useTimesheet, useTimesheetList, useTimesheetWrites, type TimesheetsView as View } from './use-timesheets';
import { buildWeekGrid, type WeekRow } from './week-grid-model';

const weekRange = (weekStart: string) => formatDateRange(weekStart, addDays(weekStart, 6));

export function TimesheetsView({ affordances, back }: { affordances: TimeAffordances; back?: PageHeaderBack }) {
    const t = useTranslations('modules.pm.time.timesheets');
    const duration = useDurationText();
    const [view, setView] = useState<View>('SUBMITTED');
    const list = useTimesheetList(view);
    const [openId, setOpenId] = useState<string | null>(null);

    const columns = useMemo(
        () =>
            createColumns<TimesheetListRow>([
                { id: 'person', header: t('col.person'), cell: ({ row }) => <span className="text-content-emphasis">{row.original.personName ?? t('unknownPerson')}</span> },
                { id: 'week', header: t('col.week'), cell: ({ row }) => weekRange(row.original.weekStart) },
                { id: 'total', header: t('col.total'), cell: ({ row }) => <span className="tabular-nums">{duration(row.original.sums.minutes)}</span> },
                { id: 'billable', header: t('col.billable'), cell: ({ row }) => <span className="tabular-nums">{duration(row.original.sums.billableMinutes)}</span> },
                { id: 'submitted', header: t('col.submitted'), cell: ({ row }) => formatDate(row.original.submittedAt) },
                { id: 'status', header: t('col.status'), cell: ({ row }) => t(`status.${row.original.status}`, { name: row.original.decidedByName ?? t('anApprover') }) },
            ]),
        [t, duration],
    );

    return (
        <EntityListPage<TimesheetListRow>
            header={{
                title: t('title'),
                back,
                description: view === 'SUBMITTED' ? t('descriptionPending') : t('descriptionDecided'),
                actions: (
                    <ToggleGroup
                        ariaLabel={t('viewLabel')}
                        options={[
                            { value: 'SUBMITTED', label: t('pending') },
                            { value: 'DECIDED', label: t('decided') },
                        ]}
                        selected={view}
                        selectAction={(v) => setView(v === 'DECIDED' ? 'DECIDED' : 'SUBMITTED')}
                    />
                ),
                back: { smart: true },
            }}
            kpis={<TimeTabs affordances={affordances} />}
            table={{
                data: list.rows,
                columns,
                loading: list.isLoading,
                error: list.error ? t('loadFailed') : undefined,
                getRowId: (r) => r.id,
                selectionEnabled: false,
                onRowClick: (row) => setOpenId(row.original.id),
                emptyState: view === 'SUBMITTED' ? t('emptyPending') : t('emptyDecided'),
                resourceName: (plural: boolean) => (plural ? t('resourcePlural') : t('resource')),
                'data-testid': 'pm-timesheets-table',
            }}
        >
            {list.hasNextPage && (
                <div className="px-4 py-2">
                    <Button variant="secondary" size="sm" text={t('loadMore')} loading={list.loadingMore} onClick={() => void list.loadMore()} />
                    {list.moreFailed && (
                        <p role="alert" className="mt-tight text-sm text-content-error">
                            {t('loadFailed')}
                        </p>
                    )}
                </div>
            )}
            <TimesheetSheet id={openId} onClose={() => setOpenId(null)} />
        </EntityListPage>
    );
}

function TimesheetSheet({ id, onClose }: { id: string | null; onClose: () => void }) {
    const tSheet = useTranslations('modules.pm.time.timesheets');
    const { data: read, error } = useTimesheet(id);
    // While another week is read, the hook still answers the last one.
    const data = id !== null && read?.timesheet.id === id ? read : undefined;
    return (
        <Sheet open={id !== null} onOpenChange={(open: boolean) => !open && onClose()} title={tSheet('sheetTitle')}>
            <Sheet.Header title={data ? tSheet('sheetTitleOf', { person: data.personName ?? tSheet('unknownPerson'), week: weekRange(data.timesheet.weekStart) }) : tSheet('sheetTitle')} />
            <Sheet.Body>
                {!data && error && (
                    <p role="alert" className="text-sm text-content-error">
                        {tSheet('weekLoadFailed')}
                    </p>
                )}
                {data && <TimesheetWeek detail={data} onDone={onClose} />}
            </Sheet.Body>
        </Sheet>
    );
}

/** One week, read-only, and what the server lets this approver do with it. */
function TimesheetWeek({ detail, onDone }: { detail: TimesheetDetailData; onDone: () => void }) {
    const tWeek = useTranslations('modules.pm.time');
    const duration = useDurationText();
    const writes = useTimesheetWrites();
    const toast = useToast();
    const [ask, setAsk] = useState<'return' | 'reopen' | null>(null);
    const [busy, setBusy] = useState(false);
    const { timesheet, entries, sums, viewer } = detail;

    const columns = useMemo(() => {
        const label = (item: TimeEntryItem) => (item.kind === 'visible' ? `${item.key} ${item.title}` : item.kind === 'deleted' ? tWeek('deletedItem') : tWeek('hiddenItem'));
        const { days } = buildWeekGrid({ weekStart: timesheet.weekStart, entries });
        return createColumns<WeekRow>([
            { id: 'item', header: tWeek('myTime.item'), cell: ({ row }) => label(row.original.item) },
            ...days.map((day, i) => ({
                id: day,
                header: dayHeading(day),
                cell: ({ row }: { row: { original: WeekRow } }) => <span className="tabular-nums">{row.original.cells[i]!.minutes > 0 ? duration(row.original.cells[i]!.minutes) : '–'}</span>,
            })),
            { id: 'total', header: tWeek('myTime.total'), cell: ({ row }) => <span className="font-medium tabular-nums">{duration(row.original.total)}</span> },
        ]);
    }, [tWeek, duration, timesheet.weekStart, entries]);
    const rows = useMemo(() => buildWeekGrid({ weekStart: timesheet.weekStart, entries }).rows, [timesheet.weekStart, entries]);
    const described = entries.filter((e) => e.description && e.minutes !== null);

    const approve = async () => {
        setBusy(true);
        const refused = await writes.approve(timesheet);
        setBusy(false);
        if (refused) toast.error(refused);
        else onDone();
    };
    const explain = async (explanation: string): Promise<string | null> => {
        const refused = ask === 'reopen' ? await writes.reopen(timesheet, explanation) : await writes.returnWeek(timesheet, explanation);
        if (!refused) onDone();
        return refused;
    };

    return (
        <div className="space-y-default" data-testid="pm-timesheet-detail">
            <p className="text-sm text-content-muted">{tWeek('timesheets.sums', { total: duration(sums.minutes), billable: duration(sums.billableMinutes), entries: sums.entries })}</p>
            {timesheet.status === 'RETURNED' && timesheet.returnExplanation && (
                <p className="whitespace-pre-wrap break-words text-sm">{tWeek('timesheets.returnedBecause', { explanation: timesheet.returnExplanation })}</p>
            )}
            <DataTable<WeekRow>
                data={rows}
                columns={columns}
                getRowId={(r) => r.key}
                selectionEnabled={false}
                emptyState={tWeek('timesheets.noEntries')}
                resourceName={(plural: boolean) => (plural ? tWeek('timesheets.rowPlural') : tWeek('timesheets.row'))}
                data-testid="pm-timesheet-week-table"
            />
            {described.length > 0 && (
                <section aria-labelledby="pm-timesheet-notes" className="space-y-tight">
                    <Heading level={3} id="pm-timesheet-notes">
                        {tWeek('timesheets.described')}
                    </Heading>
                    <ul className="divide-y divide-border-subtle text-sm">
                        {described.map((e) => (
                            <li key={e.id} className="py-1">
                                <span className="text-content-muted">{[formatDate(e.workDate), duration(e.minutes ?? 0), ...(e.item.kind === 'visible' ? [e.item.key] : [])].join(' · ')}</span>
                                <span className="block whitespace-pre-wrap break-words">{e.description}</span>
                            </li>
                        ))}
                    </ul>
                </section>
            )}
            <div className="flex flex-wrap gap-tight">
                {viewer.approve && <Button id="pm-timesheet-approve" variant="primary" text={tWeek('timesheets.approve')} loading={busy} onClick={() => void approve()} />}
                {viewer.return && <Button id="pm-timesheet-return" variant="secondary" text={tWeek('timesheets.return')} onClick={() => setAsk('return')} />}
                {viewer.reopen && <Button id="pm-timesheet-reopen" variant="secondary" text={tWeek('timesheets.reopen')} onClick={() => setAsk('reopen')} />}
            </div>
            {ask && <ExplanationDialog act={ask} onClose={() => setAsk(null)} onConfirm={explain} />}
        </div>
    );
}
