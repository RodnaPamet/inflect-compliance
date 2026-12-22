'use client';

/**
 * "Updates paused" (Islestone module A28a; Islestone's component of the same
 * name, sub-phase 4.3a, same licensor; its owner decision 432): a quiet chip
 * while the tab's change-notice stream has been down for more than 30 seconds.
 * Nothing while connected, and nothing for a hidden tab whose stream was closed
 * on purpose.
 *
 * Islestone's stands beside the bell. That bar is shared with every other
 * product here, so the module's frame holds it, a row above the page beside the
 * running timer: it takes no room while there is nothing to say.
 */
import { useTranslations } from 'next-intl';

import { Tooltip } from '@/components/ui/tooltip';

import { useLiveUpdatesStatus } from './live-updates';

export function UpdatesPausedChip() {
    const { paused } = useLiveUpdatesStatus();
    const t = useTranslations('modules.pm.liveUpdates');
    if (!paused) return null;
    return (
        <div className="flex justify-end pb-tight">
            <Tooltip content={t('pausedTooltip')}>
                <span
                    role="status"
                    tabIndex={0}
                    aria-label={`${t('paused')}. ${t('pausedTooltip')}`}
                    className="inline-flex items-center rounded-full border border-border-subtle px-2 py-0.5 text-xs text-content-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
                >
                    {t('paused')}
                </span>
            </Tooltip>
        </div>
    );
}
