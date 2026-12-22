'use client';

/**
 * "Ways to rebalance" under an over-capacity week's items (Islestone module
 * A21c; Islestone's `components/workload/RebalanceWays.tsx`, sub-phase 3.5,
 * same licensor; its owner decisions 283 and 299). Read-only: each line is
 * named by its act ("Assign to Ana", "Move dates to …") and opens an existing
 * confirmation, the assign picker or the timeline's "Change dates"; nothing is
 * written until the person confirms there. What is offered is the server's
 * (`rebalance.offered`, the options it worked out); nothing here asks a role
 * or a key.
 */
import { useTranslations } from 'next-intl';

import { Button } from '@/components/ui/button';
import type { WorkloadRebalance, WorkloadRebalanceItem } from '@/lib/pm/workload/types';
import { Heading } from '@inflect/ui/components/ui/typography';
import { formatDate, formatDateRange } from '@inflect/ui/lib/format-date';

import { useHoursText } from './use-hours-text';

export interface RebalanceWaysProps {
    rebalance: WorkloadRebalance;
    /** The person whose week it is, for "a day Ana is off"; NULL when unnamed. */
    personName: string | null;
    onAssign: (item: WorkloadRebalanceItem, userId: string) => void;
    onMoveDates: (item: WorkloadRebalanceItem) => void;
}

/** "14 – 18 Dec 2026", or one date. */
function datesText(startDate: string | null, dueDate: string | null): string {
    return startDate && dueDate ? formatDateRange(startDate, dueDate) : formatDate(dueDate ?? startDate);
}

export function RebalanceWays({ rebalance, personName, onAssign, onMoveDates }: RebalanceWaysProps) {
    const t = useTranslations('modules.pm.workload.rebalance');
    const hours = useHoursText();
    const { assign, moveDates } = rebalance.offered;
    return (
        <section aria-labelledby="pm-workload-rebalance-heading" className="space-y-default" data-testid="pm-workload-rebalance">
            <div className="space-y-tight">
                <Heading level={3} id="pm-workload-rebalance-heading">
                    {t('heading')}
                </Heading>
                <p className="text-xs text-content-muted">{t('intro')}</p>
                {rebalance.assignUnavailable && <p className="text-xs text-content-muted">{t('assignUnavailable')}</p>}
            </div>
            <ul className="divide-y divide-border-subtle">
                {rebalance.items.map((item) => (
                    <li key={item.id} className="space-y-tight py-2" data-testid="pm-workload-rebalance-item">
                        <p className="text-sm">
                            <span className="font-mono text-xs">{item.key}</span> <span className="text-content-emphasis">{item.title}</span>{' '}
                            <span className="text-content-muted">{t('thisWeek', { hours: hours(item.minutes) })}</span>
                        </p>
                        <div className="flex flex-wrap items-center gap-tight">
                            {assign &&
                                item.assignTo.map((a) => (
                                    <span key={a.userId} className="inline-flex items-center gap-tight">
                                        <Button variant="secondary" size="sm" text={t('assignTo', { name: a.name ?? t('someone') })} onClick={() => onAssign(item, a.userId)} />
                                        <span className="text-xs text-content-muted">{t('free', { hours: hours(a.freeMinutes) })}</span>
                                    </span>
                                ))}
                            {moveDates && item.moveTo && (
                                <Button variant="secondary" size="sm" text={t('moveDates', { dates: datesText(item.moveTo.startDate, item.moveTo.dueDate) })} onClick={() => onMoveDates(item)} />
                            )}
                        </div>
                        {assign && !rebalance.assignUnavailable && item.assignTo.length === 0 && <p className="text-xs text-content-muted">{t('assignNone')}</p>}
                        {moveDates && !item.moveTo && <p className="text-xs text-content-muted">{t('moveNone', { weeks: rebalance.searchWeeks })}</p>}
                    </li>
                ))}
            </ul>
            {rebalance.dueDuringTimeOff.length > 0 && (
                <div className="space-y-tight">
                    <Heading level={3} as="h4">
                        {t('dueDuringTimeOff')}
                    </Heading>
                    <ul className="space-y-tight text-sm" data-testid="pm-workload-rebalance-time-off">
                        {rebalance.dueDuringTimeOff.map((d) => (
                            <li key={d.id}>
                                <span className="font-mono text-xs">{d.key}</span> {t('dueOnDayOff', { title: d.title, date: formatDate(d.dueDate), name: personName ?? t('someone') })}
                            </li>
                        ))}
                    </ul>
                </div>
            )}
        </section>
    );
}
