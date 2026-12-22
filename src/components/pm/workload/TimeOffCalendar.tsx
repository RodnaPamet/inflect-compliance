'use client';

/**
 * One person's time off as a grid of dates, a month at a time (Islestone
 * module A21c; Islestone's `components/workload/TimeOffCalendar.tsx`,
 * sub-phase 3.5, same licensor; its owner decisions 286 to 288). A real
 * `role=grid` with a roving tabindex (the arrow keys, Home and End within a
 * week); each date shows its hours or "Whole day", and its type when the
 * server sent one (the person, or a holder of `pm_workload.manage`; decision
 * 287). A writer opens a date to change it in place, or an empty date to add
 * time off from it; "Add time off" opens the range dialog. Removing goes
 * through the undo toast (`use-time-off.ts`).
 *
 * The read covers every date the grid draws, the days before and after the
 * month too, and until it answers no date is said to be free. It carries the
 * holidays of the calendar the person's capacity is counted on, which are shown
 * on their dates (Islestone reads them for the range dialog alone).
 */
import dynamic from 'next/dynamic';
import { useTranslations } from 'next-intl';
import { useRef, useState, type KeyboardEvent } from 'react';

import { dayLabel } from '@/components/pm/time/time-format';
import { Button } from '@/components/ui/button';
import { weekDays, weekStartOf } from '@/lib/pm/time/week';
import type { TimeOffDayData } from '@/lib/pm/workload/types';
import { Heading } from '@inflect/ui/components/ui/typography';
import { cn } from '@inflect/ui/lib/cn';
import { formatMonthYear, formatWeekdayShort } from '@inflect/ui/lib/format-date';

import { useHoursText } from './use-hours-text';
import { useTimeOff } from './use-time-off';
import { addMonths, monthGrid, monthStartOf, monthWindow, rovingTarget, type MonthCell } from './workload-model';

const AddTimeOffDialog = dynamic(() => import('./TimeOffDialogs').then((m) => m.AddTimeOffDialog), { ssr: false });
const EditTimeOffDialog = dynamic(() => import('./TimeOffDialogs').then((m) => m.EditTimeOffDialog), { ssr: false });

export function TimeOffCalendar({
    userId,
    personId,
    today,
    canWrite,
    idPrefix,
    addVariant = 'primary',
}: {
    /** Another member's dates; one's own when absent. */
    userId?: string;
    /** The person whose dates these are, to tell what someone else recorded apart. */
    personId: string;
    today: string;
    canWrite: boolean;
    idPrefix: string;
    /** `secondary` where the page has another main act. */
    addVariant?: 'primary' | 'secondary';
}) {
    const t = useTranslations('modules.pm.workload.timeOff');
    const hours = useHoursText();
    const [month, setMonth] = useState(monthStartOf(today));
    const [active, setActive] = useState<[number, number] | null>(null);
    const [adding, setAdding] = useState<string | null>(null);
    const [editing, setEditing] = useState<TimeOffDayData | null>(null);
    const refs = useRef(new Map<string, HTMLDivElement>());
    const { data, error, isLoading } = useTimeOff(monthWindow(month), userId);
    const grid = monthGrid(month, data?.days ?? []);
    const monthLabel = formatMonthYear(month);
    const holidays = new Set(data?.calendar.holidays);

    const goTo = (next: string) => {
        setMonth(next);
        setActive(null);
    };
    const open = ({ date, timeOff }: MonthCell) => {
        if (!canWrite || !data) return;
        if (timeOff) setEditing(timeOff);
        else setAdding(date);
    };

    /** Where Tab enters the grid: today when it is drawn, else the first of the month. */
    const entry = (): [number, number] => {
        const week = grid.findIndex((cells) => cells.some((c) => c.date === today));
        return week === -1 ? [0, grid[0]!.findIndex((c) => c.inMonth)] : [week, grid[week]!.findIndex((c) => c.date === today)];
    };
    const [tabWeek, tabDay] = active ?? entry();

    const onKeyDown = (e: KeyboardEvent<HTMLDivElement>, w: number, i: number, cell: MonthCell) => {
        if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            open(cell);
            return;
        }
        const target = rovingTarget(e.key, w, i, grid.length, 7);
        if (!target) return;
        e.preventDefault();
        setActive(target);
        refs.current.get(target.join(':'))?.focus();
    };

    const valueOf = (d: TimeOffDayData) => (d.minutes === null ? t('wholeDay') : hours(d.minutes));
    const labelOf = ({ date, timeOff }: MonthCell): string => {
        const day = dayLabel(date);
        if (!data) return day;
        const holiday = holidays.has(date) ? [t('holiday')] : [];
        if (!timeOff) return [t('cellNone', { date: day }), ...holiday].join(', ');
        const said = [t('cellLabel', { date: day, value: valueOf(timeOff) }), ...holiday];
        if (timeOff.type) said.push(t(`type.${timeOff.type}`));
        if (timeOff.updatedByUserId !== personId) said.push(t('addedForPerson'));
        return said.join(', ');
    };

    return (
        <div className="space-y-default">
            <div className="flex flex-wrap items-center gap-tight">
                <Button variant="secondary" size="sm" text={t('previousMonth')} onClick={() => goTo(addMonths(month, -1))} />
                <Button variant="secondary" size="sm" text={t('nextMonth')} onClick={() => goTo(addMonths(month, 1))} />
                <Heading level={3} data-testid={`${idPrefix}-month`}>
                    {monthLabel}
                </Heading>
                {canWrite && (
                    <Button
                        id={`${idPrefix}-add`}
                        variant={addVariant}
                        size="sm"
                        text={t('add')}
                        onClick={() => setAdding(monthStartOf(today) === month ? today : month)}
                        className="ml-auto"
                    />
                )}
            </div>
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
            <div role="grid" aria-label={t('gridLabel', { month: monthLabel })} className="text-sm" data-testid={`${idPrefix}-grid`}>
                <div role="row" className="grid grid-cols-7 border-b border-border-subtle text-xs font-medium text-content-muted">
                    {weekDays(weekStartOf(month)).map((d) => (
                        <div key={d} role="columnheader" className="px-1 py-1">
                            {formatWeekdayShort(d)}
                        </div>
                    ))}
                </div>
                {grid.map((week, w) => (
                    <div key={week[0]!.date} role="row" className="grid grid-cols-7 border-b border-border-subtle">
                        {week.map((cell, i) => {
                            const off = cell.timeOff;
                            return (
                                <div
                                    key={cell.date}
                                    ref={(el) => {
                                        if (el) refs.current.set(`${w}:${i}`, el);
                                        else refs.current.delete(`${w}:${i}`);
                                    }}
                                    role="gridcell"
                                    tabIndex={w === tabWeek && i === tabDay ? 0 : -1}
                                    aria-label={labelOf(cell)}
                                    aria-current={cell.date === today ? 'date' : undefined}
                                    onFocus={() => setActive([w, i])}
                                    onClick={() => open(cell)}
                                    onKeyDown={(e) => onKeyDown(e, w, i, cell)}
                                    className={cn(
                                        'min-h-14 min-w-0 px-1 py-1 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--ring)]',
                                        !cell.inMonth && 'text-content-muted',
                                        canWrite && 'cursor-pointer hover:bg-bg-muted',
                                        off && 'bg-bg-subtle',
                                        cell.date === today && 'font-semibold',
                                    )}
                                    data-testid={`${idPrefix}-day-${cell.date}`}
                                >
                                    <span aria-hidden="true" className="block text-xs">
                                        {Number(cell.date.slice(8))}
                                    </span>
                                    {holidays.has(cell.date) && (
                                        <span aria-hidden="true" className="block break-words text-xs text-content-muted">
                                            {t('holiday')}
                                        </span>
                                    )}
                                    {off && (
                                        <span aria-hidden="true" className="block break-words text-xs text-content-emphasis">
                                            {valueOf(off)}
                                            {off.type && <span className="block text-content-muted">{t(`type.${off.type}`)}</span>}
                                            {off.updatedByUserId !== personId && <span className="block text-content-muted">{t('addedForPerson')}</span>}
                                        </span>
                                    )}
                                </div>
                            );
                        })}
                    </div>
                ))}
            </div>
            {adding && <AddTimeOffDialog onClose={() => setAdding(null)} userId={userId} initialFrom={adding} />}
            {editing && <EditTimeOffDialog onClose={() => setEditing(null)} userId={userId} day={editing} />}
        </div>
    );
}
