'use client';

/**
 * An item's Time panel (Islestone module A19d; Islestone's
 * `work-items/detail/TimePanel.tsx`, sub-phase 3.4b, same licensor; its owner
 * decisions 260 to 267) on the detail's Overview, page and sheet: "Time spent"
 * (everyone's, for a holder of `pm_time.view`; one's own otherwise) beside an
 * hours estimate, "Add time", "Start timer" (or "Timer on" with Stop when the
 * caller's timer is on this item), and the entries newest first, each one's
 * own with Edit and Delete (through the undo toast). Every button follows the
 * GET's `viewer`, asked on the server. The detail mounts it only for a person
 * the server offers time (`WorkItemAffordances.time`): anybody else would be
 * refused with an audited 403.
 */
import { useTranslations } from 'next-intl';
import { useState } from 'react';

import { useDurationText } from '@/components/pm/work-items/fields/EstimateInput';
import { Button } from '@/components/ui/button';
import type { WorkItemTimeData } from '@/lib/pm/time/entries';
import { useTenantContext } from '@/lib/tenant-context-provider';
import { Heading } from '@inflect/ui/components/ui/typography';
import { formatDate } from '@inflect/ui/lib/format-date';

import { TimeEntryDialog, type TimeEntryTarget } from './TimeEntryDialog';
import { todayKey } from './time-format';
import { useStopTimer } from './use-stop-timer';
import { timeRefusal, useRunningTimer, useTimeWrites, useWorkItemTime } from './use-time';

type PanelEntry = WorkItemTimeData['entries'][number];

/** One page of the entries; the last offers the next. */
function EntriesPage({ itemId, cursor, onEdit, onMore, isLast }: { itemId: string; cursor?: string; onEdit: (entry: PanelEntry) => void; onMore: (cursor: string) => void; isLast: boolean }) {
    const tEntries = useTranslations('modules.pm.time');
    const duration = useDurationText();
    const { userId } = useTenantContext();
    const { data } = useWorkItemTime(itemId, cursor);
    const writes = useTimeWrites();
    if (!data) return null;
    return (
        <>
            {data.entries.map((e) => (
                <li key={e.id} className="flex flex-wrap items-baseline gap-x-default gap-y-1 py-1 text-sm" data-testid="pm-time-entry">
                    <span className="text-content-emphasis">{e.personName ?? tEntries('panel.someone')}</span>
                    <span className="text-content-muted">{formatDate(e.workDate)}</span>
                    <span className="font-medium tabular-nums">{duration(e.minutes ?? 0)}</span>
                    {e.billable && <span className="text-xs text-content-muted">{tEntries('billable')}</span>}
                    {e.description && <span className="w-full whitespace-pre-wrap break-words text-content-default">{e.description}</span>}
                    {e.userId === userId && data.viewer.track && (
                        <span className="flex gap-tight">
                            <Button variant="ghost" size="sm" text={tEntries('edit')} aria-label={tEntries('editNamed', { spent: duration(e.minutes ?? 0) })} onClick={() => onEdit(e)} />
                            <Button variant="ghost" size="sm" text={tEntries('delete')} aria-label={tEntries('deleteNamed', { spent: duration(e.minutes ?? 0) })} onClick={() => writes.remove(e)} />
                        </span>
                    )}
                </li>
            ))}
            {isLast && data.pageInfo.hasNextPage && data.pageInfo.nextCursor && (
                <li>
                    <Button variant="ghost" size="sm" text={tEntries('panel.loadMore')} onClick={() => onMore(data.pageInfo.nextCursor!)} />
                </li>
            )}
        </>
    );
}

export interface TimePanelProps {
    itemId: string;
    itemKey: string;
    /** Records their own time (`pm_time.track`): only then is their timer read. */
    tracks: boolean;
    /** The item's estimate where its team estimates in hours. */
    estimateMinutes: number | null;
}

export function TimePanel({ itemId, itemKey, tracks, estimateMinutes }: TimePanelProps) {
    const t = useTranslations('modules.pm.time');
    const duration = useDurationText();
    const { data } = useWorkItemTime(itemId);
    const timer = useRunningTimer(tracks).data?.timer ?? null;
    const writes = useTimeWrites();
    const [cursors, setCursors] = useState<string[]>([]);
    const [target, setTarget] = useState<TimeEntryTarget | null>(null);
    const [notice, setNotice] = useState<string | null>(null);
    const { stop: stopTimer, dialog: stopDialog } = useStopTimer();

    if (!data) return null;
    const spent = data.totalMinutes === null ? t('panel.yourTime', { spent: duration(data.ownMinutes) }) : t('panel.spent', { spent: duration(data.totalMinutes) });
    const timerHere = timer?.entry.workItemId === itemId;

    const act = async (write: () => Promise<string | null>) => {
        try {
            setNotice(await write());
        } catch (err) {
            setNotice(timeRefusal(err, t('failed')));
        }
    };
    const start = () =>
        act(async () => {
            await writes.startTimer(itemId);
            return null;
        });
    const stop = (entryId: string) => act(() => stopTimer(entryId));

    return (
        <section aria-labelledby={`pm-time-${itemId}`} className="space-y-tight" data-testid="pm-time-panel">
            <Heading level={3} as="h2" id={`pm-time-${itemId}`}>
                {t('panel.heading')}
            </Heading>
            <p className="text-sm text-content-default" data-testid="pm-time-summary">
                {spent}
                {estimateMinutes !== null && <span className="text-content-muted"> · {t('panel.estimate', { estimate: duration(estimateMinutes) })}</span>}
            </p>
            {stopDialog}
            {data.viewer.track && (
                <div className="flex flex-wrap items-center gap-tight">
                    <Button variant="secondary" size="sm" text={t('add')} onClick={() => setTarget({ mode: 'add', item: { id: itemId, key: itemKey, billableByDefault: data.billableByDefault }, date: todayKey() })} />
                    {timerHere ? (
                        <>
                            <span className="text-sm text-content-emphasis" role="status">
                                {t('timerOn')}
                            </span>
                            <Button variant="secondary" size="sm" text={t('stopTimer')} onClick={() => void stop(timer.entry.id)} />
                        </>
                    ) : (
                        <Button variant="ghost" size="sm" text={t('startTimer')} onClick={() => void start()} />
                    )}
                </div>
            )}
            {notice && (
                <p role="status" className="text-xs text-content-muted">
                    {notice}
                </p>
            )}
            {data.entries.length === 0 ? (
                <p className="text-sm text-content-muted">{t('panel.none')}</p>
            ) : (
                <ul className="divide-y divide-border-subtle" aria-label={t('panel.entries', { key: itemKey })}>
                    {[undefined, ...cursors].map((cursor, i, all) => (
                        <EntriesPage
                            key={cursor ?? 'first'}
                            itemId={itemId}
                            cursor={cursor}
                            onEdit={(entry) => setTarget({ mode: 'edit', entry, itemLabel: itemKey })}
                            onMore={(next) => setCursors((list) => [...list, next])}
                            isLast={i === all.length - 1}
                        />
                    ))}
                </ul>
            )}
            {target && <TimeEntryDialog target={target} onClose={() => setTarget(null)} />}
        </section>
    );
}
