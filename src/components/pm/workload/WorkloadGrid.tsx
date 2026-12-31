'use client';

/**
 * The Workload page's grid (Islestone module A21c; Islestone's
 * `components/workload/WorkloadGrid.tsx`, sub-phase 3.5, same licensor; its
 * owner decisions 284 to 286 and 292 to 297). A real `role=grid`: rows people
 * (then the "Unassigned" row), columns weeks, a roving tabindex with arrow,
 * Home and End keys (as My time's grid), the pure layout in
 * `workload-model.ts`.
 *
 * Each cell shows "34h / 40h", a bar whose width and colour (`useHeatScale`)
 * follow allocated ÷ capacity, a red edge and "Over by 6h" when over, the
 * filtered project's or team's share as a second figure, and a mark for time
 * off; the text always carries the meaning, colour never alone. Enter, Space
 * or a click opens the week's items. A row ends with what could not be
 * placed: No dates, Not estimated, Points work and Later.
 */
import { useTranslations } from 'next-intl';
import { useRef, useState, type KeyboardEvent } from 'react';

import { useHeatScale } from '@inflect/ui/components/ui/charts/use-heat-scale';
import { cn } from '@inflect/ui/lib/cn';
import { formatDate, formatDateCompact } from '@inflect/ui/lib/format-date';

import { useHoursText } from './use-hours-text';
import { fillRatio, rovingTarget, type WorkloadCell, type WorkloadRow } from './workload-model';

export interface WorkloadGridProps {
    weeks: readonly string[];
    rows: readonly WorkloadRow[];
    rangeLabel: string;
    /** The filtered project's or team's name, when a filter reports a share. */
    shareScope: string | null;
    /** Open the week's items (the cell sheet). */
    onOpenCell: (row: WorkloadRow, cell: WorkloadCell) => void;
}

/** Empty to full: a constant, so the scale is not worked out again on every render. */
const HEAT_DOMAIN: [number, number] = [0, 1];

export function WorkloadGrid({ weeks, rows, rangeLabel, shareScope, onOpenCell }: WorkloadGridProps) {
    const t = useTranslations('modules.pm.workload.grid');
    const hours = useHoursText();
    const heat = useHeatScale({ domain: HEAT_DOMAIN, idPrefix: 'pm-workload' });
    const [active, setActive] = useState<[number, number]>([0, 0]);
    const refs = useRef(new Map<string, HTMLDivElement>());
    const tabRow = Math.min(active[0], Math.max(0, rows.length - 1));
    const tabColumn = Math.min(active[1], Math.max(0, weeks.length - 1));

    const onKeyDown = (e: KeyboardEvent<HTMLDivElement>, r: number, c: number, row: WorkloadRow, cell: WorkloadCell) => {
        if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onOpenCell(row, cell);
            return;
        }
        const target = rovingTarget(e.key, r, c, rows.length, weeks.length);
        if (!target) return;
        e.preventDefault();
        setActive(target);
        refs.current.get(target.join(':'))?.focus();
    };

    // Time off that takes no hours, on a holiday or at a weekend, is not said here: "Time off 0h" explains nothing.
    // The name says what the cell shows in the cell's own words and order, so a person who speaks to the screen can say what they see.
    const labelOf = (row: WorkloadRow, cell: WorkloadCell): string => {
        const week = formatDate(cell.week);
        const allocated = hours(cell.allocatedMinutes);
        let label = row.unassigned ? t('cellLabelUnassigned', { week, allocated }) : t('cellLabel', { name: row.name, week, allocated, capacity: hours(cell.capacityMinutes) });
        if (cell.overMinutes > 0) label += t('cellLabelOver', { over: hours(cell.overMinutes) });
        if (cell.shareMinutes !== null && shareScope) label += t('cellLabelShare', { share: hours(cell.shareMinutes), allocated, scope: shareScope });
        if (cell.timeOffMinutes > 0) label += t('cellLabelOff', { count: cell.timeOffDays.length, off: hours(cell.timeOffMinutes) });
        return label;
    };

    return (
        <div className="overflow-x-auto">
            <div role="grid" aria-label={t('gridLabel', { range: rangeLabel })} className="text-sm" style={{ minWidth: `${21 + 6 * weeks.length}rem` }} data-testid="pm-workload-grid">
                <div role="rowgroup">
                    <div role="row" className="flex border-b border-border-subtle text-xs font-medium text-content-muted">
                        <div role="columnheader" className="w-44 shrink-0 px-2 py-1">
                            {t('person')}
                        </div>
                        {weeks.map((w) => (
                            <div key={w} role="columnheader" className="min-w-24 flex-1 px-2 py-1 text-right">
                                {t('weekOf', { date: formatDateCompact(w) })}
                            </div>
                        ))}
                        <div role="columnheader" className="w-40 shrink-0 px-2 py-1">
                            {t('figures')}
                        </div>
                    </div>
                </div>
                <div role="rowgroup">
                    {rows.map((row, r) => (
                        <div key={row.userId} role="row" className={cn('flex border-b border-border-subtle', row.unassigned && 'bg-bg-muted')} data-testid={`pm-workload-row-${row.userId}`}>
                            <div role="rowheader" className="w-44 shrink-0 truncate px-2 py-2 text-content-emphasis" title={row.name}>
                                {row.name}
                                {!row.active && <span className="block text-xs text-content-muted">{t(row.withoutSeat ? 'noSeat' : 'inactive')}</span>}
                                {row.unassigned && <span className="block text-xs text-content-muted">{t('unassignedNote')}</span>}
                            </div>
                            {row.cells.map((cell, c) => {
                                const over = cell.overMinutes > 0;
                                const ratio = fillRatio(cell);
                                return (
                                    <div
                                        key={cell.week}
                                        ref={(el) => {
                                            if (el) refs.current.set(`${r}:${c}`, el);
                                            else refs.current.delete(`${r}:${c}`);
                                        }}
                                        role="gridcell"
                                        tabIndex={r === tabRow && c === tabColumn ? 0 : -1}
                                        aria-label={labelOf(row, cell)}
                                        onFocus={() => setActive([r, c])}
                                        onKeyDown={(e) => onKeyDown(e, r, c, row, cell)}
                                        onClick={() => onOpenCell(row, cell)}
                                        className={cn(
                                            'min-w-24 flex-1 cursor-pointer border-l-2 px-2 py-2 text-right tabular-nums outline-none hover:bg-bg-muted focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--ring)]',
                                            over ? 'border-border-error' : 'border-transparent',
                                            !row.unassigned && cell.capacityMinutes === 0 && cell.allocatedMinutes === 0 && 'text-content-muted',
                                        )}
                                        data-testid={`pm-workload-cell-${row.userId}-${cell.week}`}
                                        data-over={over ? 'true' : undefined}
                                    >
                                        <div aria-hidden="true">
                                            {row.unassigned ? hours(cell.allocatedMinutes) : t('cellText', { allocated: hours(cell.allocatedMinutes), capacity: hours(cell.capacityMinutes) })}
                                        </div>
                                        {!row.unassigned && (
                                            <div aria-hidden="true" className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-bg-subtle">
                                                <div
                                                    className={cn('h-full rounded-full', over && 'bg-[var(--content-error)]')}
                                                    style={{ width: `${Math.round(ratio * 100)}%`, ...(over ? {} : { backgroundColor: heat.colorFor(ratio) }) }}
                                                />
                                            </div>
                                        )}
                                        {over && (
                                            <div aria-hidden="true" className="text-xs font-medium text-content-error">
                                                {t('overBy', { over: hours(cell.overMinutes) })}
                                            </div>
                                        )}
                                        {cell.shareMinutes !== null && shareScope && (
                                            <div aria-hidden="true" className="text-xs text-content-muted">
                                                {t('share', { share: hours(cell.shareMinutes), allocated: hours(cell.allocatedMinutes), scope: shareScope })}
                                            </div>
                                        )}
                                        {cell.timeOffMinutes > 0 && (
                                            <div aria-hidden="true" className="text-xs text-content-muted">
                                                {t('timeOffMark', { off: hours(cell.timeOffMinutes) })}
                                            </div>
                                        )}
                                    </div>
                                );
                            })}
                            <div role="gridcell" className="w-40 shrink-0 px-2 py-2 text-xs text-content-muted" data-testid={`pm-workload-figures-${row.userId}`}>
                                {row.noDates.count > 0 && <span className="block">{t('noDates', { count: row.noDates.count, hours: hours(row.noDates.minutes) })}</span>}
                                {row.notEstimated > 0 && <span className="block">{t('notEstimated', { count: row.notEstimated })}</span>}
                                {row.pointsWork.count > 0 && <span className="block">{t('pointsWork', { count: row.pointsWork.count, points: row.pointsWork.points })}</span>}
                                {row.later > 0 && <span className="block">{t('later', { hours: hours(row.later) })}</span>}
                            </div>
                        </div>
                    ))}
                </div>
            </div>
        </div>
    );
}
