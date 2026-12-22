'use client';

/**
 * The person's running timer on every PM page (Islestone module A19d;
 * Islestone's `components/time/TimerChip.tsx`, sub-phase 3.4b, same licensor;
 * its owner decisions 262 and 263): "TME-12 · 0:42" linking to the item, with
 * Stop, while the timer is on; "Stopped counting at 12 hours" once it reached
 * the cap (no job stops it). One read, `GET /pm/time-entries/timer`, read
 * again on window focus, so a timer started on another device shows within
 * one focus. Read only for a holder of `pm_time.track`.
 *
 * Islestone's sits in its product's top chrome. Here that bar is shared with
 * every other product, so the module's own frames hold this one, a row above
 * the page (`pm/layout.tsx`, `admin/pm/layout.tsx`): it takes no room while no
 * timer is on, and other modules' pages carry none of it.
 */
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';

import { Button } from '@/components/ui/button';
import { useToast } from '@/components/ui/hooks';
import { TIME_LIMITS, type RunningTimerData } from '@/lib/pm/time/entries';
import { usePermissions, useTenantHref } from '@/lib/tenant-context-provider';

import { clockText } from './time-format';
import { useStopTimer } from './use-stop-timer';
import { timeRefusal, useRunningTimer } from './use-time';

export function TimerBar() {
    const tracks = usePermissions().pm_time?.track === true;
    const timer = useRunningTimer(tracks).data?.timer ?? null;
    return timer ? <RunningTimer key={timer.entry.id} timer={timer} /> : null;
}

function RunningTimer({ timer }: { timer: RunningTimerData }) {
    const t = useTranslations('modules.pm.time');
    const tenantHref = useTenantHref();
    const { stop: stopTimer, dialog } = useStopTimer();
    const toast = useToast();
    const [stopping, setStopping] = useState(false);
    // The server's clock, ticking: the browser's moved by the skew the read
    // showed, so a skewed browser clock does not move the count.
    const [now, setNow] = useState(() => Date.parse(timer.serverNow));
    useEffect(() => {
        const skew = Date.parse(timer.serverNow) - Date.now();
        const id = window.setInterval(() => setNow(Date.now() + skew), 15_000);
        return () => window.clearInterval(id);
    }, [timer.serverNow]);

    const stop = async () => {
        setStopping(true);
        try {
            const said = await stopTimer(timer.entry.id);
            if (said) toast.success(said);
        } catch (err) {
            toast.error(timeRefusal(err, t('failed')));
        }
        setStopping(false);
    };

    const minutes = Math.min(TIME_LIMITS.timerCapMinutes, (Math.max(now, Date.parse(timer.serverNow)) - Date.parse(timer.timerStartedAt)) / 60_000);
    const capped = timer.stoppedCounting || minutes >= TIME_LIMITS.timerCapMinutes;
    const label = timer.item.kind === 'visible' ? timer.item.key : timer.item.kind === 'deleted' ? t('deletedItem') : t('hiddenItem');

    return (
        <div role="group" aria-label={t('bar.label', { key: label })} className="no-print mb-default flex shrink-0 flex-wrap items-center gap-tight self-end rounded-lg border border-border-subtle px-3 py-1 text-sm" data-testid="pm-timer-bar">
            {timer.item.kind === 'visible' ? (
                <Link href={tenantHref(`/pm/work-items/${encodeURIComponent(timer.item.key)}`)} className="font-medium text-content-emphasis hover:underline">
                    {label}
                </Link>
            ) : (
                <span className="text-content-muted">{label}</span>
            )}
            <span className="tabular-nums text-content-default">{clockText(minutes)}</span>
            {capped && <span className="text-xs text-content-warning">{t('bar.capped')}</span>}
            <Button variant="ghost" size="sm" text={t('stopTimer')} loading={stopping} onClick={() => void stop()} />
            {dialog}
        </div>
    );
}
