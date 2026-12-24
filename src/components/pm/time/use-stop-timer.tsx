'use client';

/**
 * Stopping the person's timer, from the timer bar and an item's Time panel
 * (Islestone module A20e): any refusal goes to the caller, but a day that
 * cannot hold what the timer counted (409 `DAY_FULL`) opens the choice of
 * `StopTimerDialog`. The dialog is read when it is first needed: the timer bar
 * is on every page of the module.
 */
import dynamic from 'next/dynamic';
import { useTranslations } from 'next-intl';
import { useState, type ReactNode } from 'react';

import { ApiClientError } from '@/lib/api-client';

import type { FullDay } from './StopTimerDialog';
import { timeRefusal, useTimeWrites } from './use-time';

const StopTimerDialog = dynamic(() => import('./StopTimerDialog').then((m) => m.StopTimerDialog), { ssr: false });

/** The minutes a full day still holds, or null for any other refusal. */
function remainingOf(err: unknown): number | null {
    const details = err instanceof ApiClientError ? (err.details as { reason?: unknown; remainingMinutes?: unknown } | undefined) : undefined;
    return details?.reason === 'DAY_FULL' && typeof details.remainingMinutes === 'number' ? details.remainingMinutes : null;
}

/** Stop the timer whose entry is `entryId`. `stop` answers what to say (null: nothing) and rejects with any refusal but a full day, which opens `dialog`. */
export function useStopTimer(): { stop: (entryId: string) => Promise<string | null>; dialog: ReactNode } {
    const t = useTranslations('modules.pm.time');
    const writes = useTimeWrites();
    const [full, setFull] = useState<FullDay | null>(null);
    return {
        stop: async (entryId) => {
            try {
                return (await writes.stopTimer()).discarded ? t('discarded') : null;
            } catch (err) {
                const remaining = remainingOf(err);
                if (remaining === null) throw err;
                setFull({ entryId, remaining, sentence: timeRefusal(err, t('failed')) });
                return null;
            }
        },
        dialog: full && <StopTimerDialog full={full} onClose={() => setFull(null)} />,
    };
}
