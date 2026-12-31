'use client';

/**
 * A week of one person's workload (Islestone module A21c; Islestone's
 * `components/workload/WorkloadCellSheet.tsx`, sub-phase 3.5, same licensor;
 * its owner decisions 292 to 296 and 299): the week's capacity, allocation and
 * time-off dates with their hours (never a type), then the items that fill it
 * (key, title, hours this week, dates, why), most minutes first, each opening
 * the item's sheet. The items are listed only for a reader of work items,
 * which the server decides (`itemsShown`). For an over-capacity week, "Ways to
 * rebalance" under the table: what the server worked out, each line opening an
 * existing confirmation.
 */
import { useTranslations } from 'next-intl';
import { useMemo } from 'react';

import { Sheet } from '@/components/ui/sheet';
import { DataTable, createColumns } from '@/components/ui/table';
import type { WorkloadCellItem, WorkloadRebalanceItem } from '@/lib/pm/workload/types';
import { Heading } from '@inflect/ui/components/ui/typography';
import { formatDate, formatDateCompact, formatDateRange } from '@inflect/ui/lib/format-date';

import { RebalanceWays } from './RebalanceWays';
import { useHoursText } from './use-hours-text';
import { useWorkloadCell } from './use-workload';

/** The open cell (`userId` may be `unassigned`), with the row's name for the title. */
export interface OpenWorkloadCell {
    userId: string;
    week: string;
    name: string;
    unassigned: boolean;
}

export interface WorkloadCellSheetProps {
    /** `null` closes the sheet. */
    cell: OpenWorkloadCell | null;
    onClose: () => void;
    /** Open an item's sheet; absent when the page cannot show one. */
    onOpenItem?: (id: string) => void;
    /** "Assign to …": open the assign picker with the person chosen. */
    onAssign?: (item: WorkloadRebalanceItem, userId: string) => void;
    /** "Move dates": open "Change dates" with the dates found. */
    onMoveDates?: (item: WorkloadRebalanceItem) => void;
}

export function WorkloadCellSheet({ cell, onClose, onOpenItem, onAssign, onMoveDates }: WorkloadCellSheetProps) {
    const t = useTranslations('modules.pm.workload.cell');
    const hours = useHoursText();
    const { data, error, isLoading } = useWorkloadCell(cell ? { userId: cell.userId, week: cell.week } : null);

    const columns = useMemo(
        () =>
            createColumns<WorkloadCellItem>([
                { id: 'key', header: t('col.key'), cell: ({ row }) => <span className="font-mono text-xs">{row.original.key}</span> },
                { id: 'title', header: t('col.title'), cell: ({ row }) => row.original.title },
                {
                    id: 'hours',
                    header: t('col.hours'),
                    cell: ({ row }) => (
                        <span className="tabular-nums">
                            {hours(row.original.minutes)}
                            <span className="block text-xs text-content-muted">{t('remaining', { remaining: hours(row.original.remainingMinutes), estimate: hours(row.original.estimateMinutes) })}</span>
                        </span>
                    ),
                },
                {
                    id: 'dates',
                    header: t('col.dates'),
                    cell: ({ row }) => {
                        const { startDate, dueDate } = row.original;
                        return startDate && dueDate ? formatDateRange(startDate, dueDate) : formatDate(dueDate ?? startDate);
                    },
                },
                {
                    id: 'why',
                    header: t('col.why'),
                    cell: ({ row }) => {
                        const item = row.original;
                        if (item.reason === 'OVERDUE') return t('why.OVERDUE');
                        if (item.reason === 'ONE_DAY') return t('why.ONE_DAY', { date: formatDateCompact(item.from) });
                        return t('why.SPREAD', { count: item.workingDays, from: formatDateCompact(item.from), to: formatDateCompact(item.to) });
                    },
                },
            ]),
        [hours, t],
    );

    const week = cell ? formatDate(cell.week) : '';
    const title = cell ? (cell.unassigned ? t('titleUnassigned', { week }) : t('title', { name: cell.name, week })) : '';

    return (
        <Sheet open={cell !== null} onOpenChange={(open: boolean) => !open && onClose()} title={title} size="lg">
            <Sheet.Header title={title} />
            <Sheet.Body>
                <div className="space-y-default" data-testid="pm-workload-cell-sheet">
                    {error && (
                        <p role="alert" className="text-sm text-content-error">
                            {t('loadFailed')}
                        </p>
                    )}
                    {isLoading && !data && (
                        <p className="text-sm text-content-muted" aria-busy="true">
                            {t('loading')}
                        </p>
                    )}
                    {data && (
                        <>
                            <div className="space-y-tight text-sm">
                                <p className="font-medium text-content-emphasis" data-testid="pm-workload-cell-summary">
                                    {data.capacityMinutes === null
                                        ? t('summaryUnassigned', { allocated: hours(data.allocatedMinutes) })
                                        : data.overMinutes > 0
                                          ? t('summaryOver', { allocated: hours(data.allocatedMinutes), capacity: hours(data.capacityMinutes), over: hours(data.overMinutes) })
                                          : t('summary', { allocated: hours(data.allocatedMinutes), capacity: hours(data.capacityMinutes) })}
                                </p>
                                {!data.active && <p className="text-content-muted">{t(data.withoutSeat ? 'withoutSeat' : 'inactive')}</p>}
                                {data.timeOff.length > 0 && (
                                    <p className="text-content-muted">
                                        {t('timeOff', {
                                            dates: data.timeOff.map((d) => t('timeOffDay', { date: formatDateCompact(d.day), value: d.minutes === null ? t('wholeDay') : hours(d.minutes) })).join(', '),
                                        })}
                                    </p>
                                )}
                            </div>
                            <Heading level={3}>{t('itemsHeading')}</Heading>
                            {data.itemsShown ? (
                                <>
                                    {(data.items.length > 0 || data.otherProjectsMinutes === 0) && (
                                        <DataTable<WorkloadCellItem>
                                            data={data.items}
                                            columns={columns}
                                            getRowId={(r) => r.id}
                                            onRowClick={onOpenItem ? (row) => onOpenItem(row.original.id) : undefined}
                                            selectionEnabled={false}
                                            emptyState={t('empty')}
                                            resourceName={(plural) => (plural ? t('resourcePlural') : t('resource'))}
                                            data-testid="pm-workload-cell-table"
                                        />
                                    )}
                                    {data.moreItems > 0 && <p className="text-xs text-content-muted">{t('moreItems', { count: data.moreItems })}</p>}
                                </>
                            ) : (
                                <p className="text-sm text-content-muted">{t('itemsHidden')}</p>
                            )}
                            {data.otherProjectsMinutes > 0 && (
                                <p className="text-sm text-content-default tabular-nums" data-testid="pm-workload-cell-other-projects">
                                    {t('otherProjects', { hours: hours(data.otherProjectsMinutes) })}
                                </p>
                            )}
                            {data.rebalance && onAssign && onMoveDates && <RebalanceWays rebalance={data.rebalance} personName={data.name} onAssign={onAssign} onMoveDates={onMoveDates} />}
                            {data.rebalanceNote === 'TOO_FAR_AHEAD' && <p className="text-xs text-content-muted">{t('rebalanceTooFar')}</p>}
                        </>
                    )}
                </div>
            </Sheet.Body>
        </Sheet>
    );
}
