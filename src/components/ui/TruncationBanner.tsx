'use client';

/**
 * `<TruncationBanner>` — PR-5 list-page banner.
 *
 * Shown above the list table when the SWR backfill hit the
 * `LIST_BACKFILL_CAP` (5000 rows). The intent is to make the
 * truncation explicit instead of silently showing the user a partial
 * list — they need to know that filters / search are required to see
 * the rest of their data.
 *
 * Renders nothing when the cap didn't fire. Callers use the standard
 * SWR result pattern:
 *
 *   const data = useTenantSWR<CappedList<...>>(...);
 *   <TruncationBanner truncated={data?.truncated ?? false} />
 *
 * Visual: subtle warning surface with an icon, the cap value, and a
 * one-line nudge to refine filters. Token-driven so the dark/light
 * theme switch lands automatically.
 *
 * Copy comes from `common.truncationBanner` (it was hard-coded English on
 * every list page). The translator is read only in the TRUNCATED branch, so
 * the usual not-truncated render needs no intl provider — a page test that
 * never trips the cap does not have to supply one.
 */

import { AlertTriangle } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { LIST_BACKFILL_CAP } from '@/lib/list-backfill-cap';

interface Props {
    truncated: boolean;
    /** Override the displayed cap value if a list uses a different limit. */
    cap?: number;
    /**
     * The sentence after the cap. Defaults to "refine your filters", which is
     * wrong on a page that has none: such a page names its own narrowing
     * control here, or passes `false` when it has nothing to offer.
     */
    hint?: string | false;
    /**
     * What the cap cut. `results` (the default) leads with "Showing the first N
     * results", true of a list that stops at N rows. `limit` says only that a
     * read stopped at N: right where N counts something the page does not list,
     * such as the mappings behind a count.
     */
    lead?: 'results' | 'limit';
}

export function TruncationBanner({ truncated, cap = LIST_BACKFILL_CAP, hint, lead = 'results' }: Props) {
    if (!truncated) return null;
    return <TruncationBannerNotice cap={cap} hint={hint} lead={lead} />;
}

function TruncationBannerNotice({ cap, hint, lead }: { cap: number; hint?: string | false; lead: 'results' | 'limit' }) {
    // The message formats the cap for the viewer's locale (`{cap, number}`:
    // "5,000" / "5000"), so the banner needs no `useFormatter` — page tests
    // that mock next-intl with `useTranslations` alone still render it.
    const t = useTranslations('common.truncationBanner');
    return (
        <div
            role="status"
            aria-live="polite"
            data-testid="list-truncation-banner"
            className="mb-3 flex items-start gap-compact rounded-md border border-border-warning bg-bg-warning px-3 py-2 text-sm text-content-warning"
        >
            <AlertTriangle size={16} className="mt-0.5 shrink-0 text-content-warning" aria-hidden="true" />
            <div>
                <span className="font-medium">
                    {lead === 'limit' ? t('limitReached', { cap }) : t('showingFirst', { cap })}
                </span>
                {hint !== false && (
                    <>
                        {' '}
                        <span className="text-content-muted">{hint ?? t('refine')}</span>
                    </>
                )}
            </div>
        </div>
    );
}
