'use client';
/**
 * My Day (Infleqt Audit 4Ud, #6447; decisions 112-115): the person's
 * requests that are overdue, due today and due in the next seven days, each
 * with the working days left, beside the request list for an auditor and for
 * a Client.
 *
 * Two ways in, one content:
 *   - `MyDayRail`: a docked, foldable column beside the list at `xl` and
 *     wider (`AsidePanel`, which remembers the fold per page);
 *   - `MyDaySummary`: below `xl`, a short line ABOVE the list with the
 *     counts, which opens the same content in a sheet. The aside's own
 *     trigger is switched off (`belowXlFallback="none"`), because the aside stacks
 *     under the list there.
 *
 * The data is read on the server (`evidence-request-my-day.ts`), in the
 * person's own day; nothing here works out a date.
 */
import { useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';

import type { MyDay, MyDayGroup, MyDayItem } from '@/app-layer/usecases/evidence-request-my-day';
import { AsidePanel } from '@/components/ui/aside-panel';
import { Sheet } from '@/components/ui/sheet';
import { ShadedRow } from '@/components/ui/shaded-row';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import { formatDate } from '@inflect/ui/lib/format-date';
import { cn } from '@inflect/ui/lib/cn';

type GroupKey = 'overdue' | 'dueToday' | 'upcoming' | 'toDecide';
const GROUPS: readonly GroupKey[] = ['overdue', 'dueToday', 'upcoming', 'toDecide'];

export interface MyDayProps {
    /** Prefix of every id and test id, e.g. `evidence-requests` or `client-requests`. */
    idPrefix: string;
    myDay: MyDay;
    hrefOf: (requestId: string) => string;
}

/** A calendar day, written for reading (noon UTC, so no zone moves it). */
function dayText(day: string): string {
    return formatDate(`${day}T12:00:00.000Z`);
}

function groupOf(myDay: MyDay, key: GroupKey): MyDayGroup | null {
    return myDay[key];
}

/** Whether anything at all needs the person. */
export function myDayIsEmpty(myDay: MyDay): boolean {
    return GROUPS.every((k) => (groupOf(myDay, k)?.count ?? 0) === 0);
}

function WhenChip({ item, today }: { item: MyDayItem; today: string }) {
    const t = useTranslations('myDay');
    if (item.due === null || item.workingDays === null) return null;
    if (item.due < today) {
        const late = -item.workingDays;
        return (
            <StatusBadge size="sm" icon={null} variant="error" className="tabular-nums">
                {late > 0 ? t('late', { count: late }) : t('lateNoWorkingDay')}
            </StatusBadge>
        );
    }
    if (item.due === today) {
        return (
            <StatusBadge size="sm" icon={null} variant="warning">
                {t('dueTodayChip')}
            </StatusBadge>
        );
    }
    return (
        <StatusBadge size="sm" icon={null} variant="neutral" className="tabular-nums">
            {item.workingDays > 0 ? t('left', { count: item.workingDays }) : t('noneLeft')}
        </StatusBadge>
    );
}

/** The groups and their requests: the same in the rail and in the sheet. */
export function MyDayContent({ idPrefix, myDay, hrefOf }: MyDayProps) {
    const t = useTranslations('myDay');
    const shown = GROUPS.filter((k) => (groupOf(myDay, k)?.count ?? 0) > 0);
    return (
        <div id={`${idPrefix}-my-day`} data-testid={`${idPrefix}-my-day`} className="space-y-default text-sm">
            <p className="text-content-muted">{t('today', { day: dayText(myDay.today) })}</p>
            {shown.length === 0 && (
                <p data-testid={`${idPrefix}-my-day-empty`} className="text-content-muted">
                    {t('empty', { days: myDay.horizonDays })}
                </p>
            )}
            {shown.map((key) => {
                const group = groupOf(myDay, key)!;
                const headingId = `${idPrefix}-my-day-${key}-heading`;
                return (
                    <section
                        key={key}
                        aria-labelledby={headingId}
                        data-testid={`${idPrefix}-my-day-${key}`}
                        data-count={group.count}
                        className="space-y-tight"
                    >
                        <Heading level={3} id={headingId} className="flex items-center gap-tight">
                            <span>{t(`group.${key}`, { days: myDay.horizonDays })}</span>
                            <StatusBadge size="sm" icon={null} className="tabular-nums">
                                {group.count}
                            </StatusBadge>
                        </Heading>
                        <ul className="space-y-tight">
                            {group.items.map((item) => (
                                <ShadedRow as="li" padding="sm" key={item.id} data-request-id={item.id}>
                                    <Link
                                        href={hrefOf(item.id)}
                                        className="font-medium text-content-emphasis underline-offset-2 hover:underline wrap-anywhere"
                                    >
                                        {item.label} - {item.title}
                                    </Link>
                                    <div className="mt-tight flex flex-wrap items-center gap-tight text-xs text-content-muted">
                                        <span className="wrap-anywhere">{item.auditTitle}</span>
                                        {item.due && <span className="tabular-nums">{t('due', { day: dayText(item.due) })}</span>}
                                        <WhenChip item={item} today={myDay.today} />
                                    </div>
                                </ShadedRow>
                            ))}
                        </ul>
                        {group.count > group.items.length && (
                            <p className="text-xs text-content-muted">{t('more', { count: group.count - group.items.length })}</p>
                        )}
                    </section>
                );
            })}
            <p className="text-xs text-content-muted">{t('zone', { zone: myDay.timeZone })}</p>
        </div>
    );
}

/** The docked column, at `xl` and wider. */
export function MyDayRail(props: MyDayProps) {
    const t = useTranslations('myDay');
    return (
        <AsidePanel title={t('title')} surfaceKey={`${props.idPrefix}-my-day`} belowXlFallback="none">
            <MyDayContent {...props} />
        </AsidePanel>
    );
}

/** Below `xl`: the counts above the list, opening the same content in a sheet. */
export function MyDaySummary(props: MyDayProps) {
    const t = useTranslations('myDay');
    const [open, setOpen] = useState(false);
    const { myDay, idPrefix } = props;
    const parts = GROUPS.flatMap((k) => {
        const count = groupOf(myDay, k)?.count ?? 0;
        return count > 0 ? [t(`count.${k}`, { count, days: myDay.horizonDays })] : [];
    });
    return (
        <div className="xl:hidden">
            <button
                type="button"
                id={`${idPrefix}-my-day-summary`}
                data-testid={`${idPrefix}-my-day-summary`}
                onClick={() => setOpen(true)}
                className={cn(
                    'flex w-full min-w-0 flex-wrap items-center gap-x-compact gap-y-tight rounded-lg border border-border-subtle bg-bg-default px-default py-compact text-left text-sm',
                    'hover:bg-bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                )}
            >
                <span className="font-medium text-content-emphasis">{t('title')}</span>
                <span className="text-content-muted">
                    {parts.length > 0 ? parts.join(' · ') : t('empty', { days: myDay.horizonDays })}
                </span>
            </button>
            <Sheet open={open} onOpenChange={setOpen} title={t('title')}>
                <Sheet.Header>
                    <Sheet.Title>{t('title')}</Sheet.Title>
                </Sheet.Header>
                <Sheet.Body>
                    <MyDayContent {...props} idPrefix={`${idPrefix}-sheet`} />
                </Sheet.Body>
            </Sheet>
        </div>
    );
}
