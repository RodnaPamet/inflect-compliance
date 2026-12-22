'use client';

/**
 * My time (Islestone module A19d; Islestone's `components/time/MyTimeView.tsx`,
 * sub-phase 3.4b, same licensor; its owner decisions 260 to 268): the
 * person's Monday-to-Sunday week as a grid, one row per item they recorded
 * time on, seven day cells and a total, and the day totals under them.
 *
 *   - A cell holds the sum of that item's entries that day: opening an empty
 *     cell adds an entry, one with one entry changes it, one with several
 *     lists that day's entries in a sheet (each changed or deleted there).
 *   - "Add time" picks an item and adds an entry; previous and next week and
 *     "This week" move the week, kept in `?week=`.
 *   - The grid is a real `role=grid` with a roving tabindex: the arrow keys,
 *     Home and End move between cells, Enter or Space opens one; every cell
 *     has a label ("TME-12, Tue, 24 November 2026: 1h 30m").
 *   - What it offers is the week's own `viewer`, asked on the server; nothing
 *     here asks a role or a key.
 *
 * Since A20c the week's timesheet has its status line above the grid
 * (`TimesheetStatusLine`); a submitted or approved week takes no change. The
 * tabs lead to Timesheets and Time totals, for whoever is offered them.
 */
import { Plus } from 'lucide-react';
import { usePathname, useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useMemo, useRef, useState, type KeyboardEvent } from 'react';

import { DashboardLayout } from '@/components/layout/DashboardLayout';
import { useDurationText } from '@/components/pm/work-items/fields/EstimateInput';
import { Button } from '@/components/ui/button';
import { Sheet } from '@/components/ui/sheet';
import type { TimeEntryItem } from '@/lib/pm/time/entries';
import type { TimeAffordances } from '@/lib/pm/time/timesheets';
import { addDays, weekStartOf } from '@/lib/pm/time/week';
import { Heading } from '@inflect/ui/components/ui/typography';
import { cn } from '@inflect/ui/lib/cn';
import { formatDateLong, formatDateRange, formatWeekdayShort } from '@inflect/ui/lib/format-date';

import { TimeEntryDialog, type TimeEntryTarget } from './TimeEntryDialog';
import { dayHeading } from './time-format';
import { TimesheetStatusLine } from './TimesheetStatusLine';
import { TimeTabs } from './TimeTabs';
import { useTimeWeek, useTimeWrites } from './use-time';
import { useTimesheetWeek } from './use-timesheets';
import { buildWeekGrid, type WeekCell, type WeekRow } from './week-grid-model';

const COLUMNS = 'grid grid-cols-[minmax(12rem,2fr)_repeat(7,minmax(5.25rem,1fr))_minmax(5.5rem,1fr)]';

export function MyTimeView({ affordances, today, weekStart }: { affordances: TimeAffordances; today: string; weekStart: string }) {
    const t = useTranslations('modules.pm.time');
    const duration = useDurationText();
    const router = useRouter();
    const pathname = usePathname();
    const [week, setWeek] = useState(weekStart);
    const { data: read, error } = useTimeWeek(week);
    // While another week is read, the hook still answers the last one: never show it under this week's dates.
    const data = read?.weekStart === week ? read : undefined;
    const { data: readSheet } = useTimesheetWeek(week);
    const sheet = readSheet?.weekStart === week ? readSheet : undefined;
    const writes = useTimeWrites();
    const [target, setTarget] = useState<TimeEntryTarget | null>(null);
    const [dayCell, setDayCell] = useState<{ row: WeekRow; date: string } | null>(null);
    const [active, setActive] = useState<[number, number] | null>(null);
    const cellRefs = useRef<Map<string, HTMLDivElement | null>>(new Map());

    const grid = useMemo(() => (data ? buildWeekGrid(data) : null), [data]);
    // Until the week's status is read, whether it is frozen is not known.
    const canEdit = (data?.viewer.edit ?? false) && (sheet?.viewer.edit ?? false);

    const goTo = (next: string) => {
        setWeek(next);
        setActive(null);
        router.replace(`${pathname}?week=${next}`, { scroll: false });
    };

    const shortLabel = (item: TimeEntryItem) => (item.kind === 'visible' ? item.key : item.kind === 'deleted' ? t('deletedItem') : t('hiddenItem'));
    const longLabel = (item: TimeEntryItem) => (item.kind === 'visible' ? `${item.key} ${item.title}` : shortLabel(item));
    const dayLabel = (date: string) => `${formatWeekdayShort(date)}, ${formatDateLong(date)}`;

    const openCell = (row: WeekRow, cell: WeekCell) => {
        if (!canEdit) return;
        if (cell.entries.length === 0) {
            // A deleted item, or one out of sight, takes no new time.
            if (row.item.kind !== 'visible') return;
            setTarget({ mode: 'add', item: { id: row.item.id, key: row.item.key, billableByDefault: row.item.billableByDefault }, date: cell.date });
        } else if (cell.entries.length === 1) {
            setTarget({ mode: 'edit', entry: cell.entries[0]!, itemLabel: shortLabel(row.item) });
        } else {
            setDayCell({ row, date: cell.date });
        }
    };

    const onCellKeyDown = (e: KeyboardEvent<HTMLDivElement>, r: number, c: number, row: WeekRow, cell: WeekCell) => {
        if (e.target !== e.currentTarget || !grid) return;
        if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            openCell(row, cell);
            return;
        }
        const next: Record<string, [number, number]> = {
            ArrowRight: [r, Math.min(6, c + 1)],
            ArrowLeft: [r, Math.max(0, c - 1)],
            ArrowDown: [Math.min(grid.rows.length - 1, r + 1), c],
            ArrowUp: [Math.max(0, r - 1), c],
            Home: [r, 0],
            End: [r, 6],
        };
        const to = next[e.key];
        if (!to) return;
        e.preventDefault();
        setActive(to);
        cellRefs.current.get(`${to[0]}:${to[1]}`)?.focus();
    };

    const range = formatDateRange(week, addDays(week, 6));
    const thisWeek = weekStartOf(today);
    // The one cell in the tab order: the last one used, else today's in the first row, else the first.
    const [tabRow, tabColumn] = active && grid && active[0] < grid.rows.length ? active : [0, Math.max(0, grid?.days.indexOf(today) ?? 0)];
    // The day's entries as the week reads now, so one deleted from the sheet leaves it.
    const dayEntries = dayCell ? (grid?.rows.find((r) => r.key === dayCell.row.key)?.cells.find((c) => c.date === dayCell.date)?.entries ?? []) : [];

    return (
        <DashboardLayout
            header={{
                title: t('myTime.title'),
                description: t('myTime.description'),
                actions: canEdit ? (
                    <Button variant="primary" icon={<Plus className="size-4" aria-hidden />} text={t('add')} onClick={() => setTarget({ mode: 'add', item: null, date: week === thisWeek ? today : week })} />
                ) : undefined,
            }}
            data-testid="pm-my-time"
        >
            <TimeTabs affordances={affordances} />
            <div className="flex flex-wrap items-center gap-tight">
                <Button variant="secondary" size="sm" text={t('myTime.previousWeek')} onClick={() => goTo(addDays(week, -7))} />
                <Button variant="secondary" size="sm" text={t('myTime.thisWeek')} disabled={week === thisWeek} onClick={() => goTo(thisWeek)} />
                <Button variant="secondary" size="sm" text={t('myTime.nextWeek')} onClick={() => goTo(addDays(week, 7))} />
                <Heading level={3} as="h2" data-testid="pm-my-time-range">
                    {range}
                </Heading>
            </div>
            {sheet && <TimesheetStatusLine key={week} week={sheet} />}
            {!data &&
                (error ? (
                    <p role="alert" className="text-sm text-content-error">
                        {t('myTime.loadFailed')}
                    </p>
                ) : (
                    <p className="text-sm text-content-muted" aria-busy="true">
                        {t('myTime.loading')}
                    </p>
                ))}
            {grid && grid.rows.length === 0 && (
                <p className="text-sm text-content-muted" data-testid="pm-my-time-empty">
                    {t('myTime.empty')}
                </p>
            )}
            {grid && grid.rows.length > 0 && (
                <div className="overflow-x-auto">
                    <div role="grid" aria-label={t('myTime.gridLabel', { range })} className="min-w-[56rem] whitespace-nowrap text-sm" data-testid="pm-my-time-grid">
                        <div role="rowgroup">
                            <div role="row" className={cn(COLUMNS, 'border-b border-border-subtle text-xs font-medium text-content-muted')}>
                                <div role="columnheader" className="px-2 py-1">
                                    {t('myTime.item')}
                                </div>
                                {grid.days.map((d) => (
                                    <div key={d} role="columnheader" className={cn('px-2 py-1 text-right', d === today && 'text-content-emphasis')}>
                                        {dayHeading(d)}
                                    </div>
                                ))}
                                <div role="columnheader" className="px-2 py-1 text-right">
                                    {t('myTime.total')}
                                </div>
                            </div>
                        </div>
                        <div role="rowgroup">
                            {grid.rows.map((row, r) => (
                                <div key={row.key} role="row" className={cn(COLUMNS, 'border-b border-border-subtle')}>
                                    <div role="rowheader" className="truncate px-2 py-2 text-content-emphasis" title={longLabel(row.item)}>
                                        {longLabel(row.item)}
                                    </div>
                                    {row.cells.map((cell, c) => (
                                        <div
                                            key={cell.date}
                                            ref={(el) => {
                                                cellRefs.current.set(`${r}:${c}`, el);
                                            }}
                                            role="gridcell"
                                            tabIndex={r === tabRow && c === tabColumn ? 0 : -1}
                                            aria-label={t(cell.timerOn ? 'myTime.cellLabelTimer' : 'myTime.cellLabel', {
                                                item: shortLabel(row.item),
                                                day: dayLabel(cell.date),
                                                spent: cell.minutes > 0 ? duration(cell.minutes) : t('myTime.noTime'),
                                            })}
                                            data-testid={`pm-my-time-cell-${r}-${c}`}
                                            className={cn(
                                                'px-2 py-2 text-right tabular-nums outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]',
                                                canEdit && 'cursor-pointer hover:bg-bg-muted',
                                                cell.minutes === 0 && 'text-content-subtle',
                                            )}
                                            onClick={() => {
                                                setActive([r, c]);
                                                openCell(row, cell);
                                            }}
                                            onKeyDown={(e) => onCellKeyDown(e, r, c, row, cell)}
                                        >
                                            {cell.minutes > 0 ? duration(cell.minutes) : '–'}
                                            {cell.timerOn && <span className="ml-1 text-xs text-content-emphasis">{t('timerOn')}</span>}
                                        </div>
                                    ))}
                                    <div role="gridcell" className="px-2 py-2 text-right font-medium tabular-nums">
                                        {duration(row.total)}
                                    </div>
                                </div>
                            ))}
                        </div>
                        <div role="rowgroup">
                            <div role="row" className={cn(COLUMNS, 'font-medium')} data-testid="pm-my-time-totals">
                                <div role="rowheader" className="px-2 py-2">
                                    {t('myTime.dayTotals')}
                                </div>
                                {grid.dayTotals.map((m, i) => (
                                    <div key={grid.days[i]} role="gridcell" className="px-2 py-2 text-right tabular-nums">
                                        {duration(m)}
                                    </div>
                                ))}
                                <div role="gridcell" className="px-2 py-2 text-right tabular-nums" data-testid="pm-my-time-week-total">
                                    {duration(grid.total)}
                                </div>
                            </div>
                        </div>
                    </div>
                </div>
            )}
            {target && <TimeEntryDialog target={target} onClose={() => setTarget(null)} />}
            <Sheet open={dayCell !== null} onOpenChange={(open: boolean) => !open && setDayCell(null)} title={t('myTime.dayEntries')}>
                <Sheet.Header title={dayCell ? t('myTime.dayEntriesOf', { item: shortLabel(dayCell.row.item), day: dayLabel(dayCell.date) }) : t('myTime.dayEntries')} />
                <Sheet.Body>
                    <ul className="divide-y divide-border-subtle" aria-label={t('myTime.dayEntries')}>
                        {dayCell &&
                            dayEntries.map((e) => (
                                <li key={e.id} className="flex flex-wrap items-baseline gap-default py-2 text-sm">
                                    <span className="font-medium tabular-nums">{duration(e.minutes ?? 0)}</span>
                                    {e.billable && <span className="text-xs text-content-muted">{t('billable')}</span>}
                                    {e.description && <span className="w-full whitespace-pre-wrap break-words">{e.description}</span>}
                                    {canEdit && (
                                        <span className="flex gap-tight">
                                            <Button
                                                variant="ghost"
                                                size="sm"
                                                text={t('edit')}
                                                aria-label={t('editNamed', { spent: duration(e.minutes ?? 0) })}
                                                onClick={() => {
                                                    setTarget({ mode: 'edit', entry: e, itemLabel: shortLabel(dayCell.row.item) });
                                                    setDayCell(null);
                                                }}
                                            />
                                            <Button variant="ghost" size="sm" text={t('delete')} aria-label={t('deleteNamed', { spent: duration(e.minutes ?? 0) })} onClick={() => writes.remove(e)} />
                                        </span>
                                    )}
                                </li>
                            ))}
                    </ul>
                    {dayCell && dayEntries.length === 0 && <p className="text-sm text-content-muted">{t('myTime.dayEmpty')}</p>}
                </Sheet.Body>
            </Sheet>
        </DashboardLayout>
    );
}
