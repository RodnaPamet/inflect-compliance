'use client';

/**
 * The note that a search matched more descriptions and comments than are
 * ranked (Islestone module A11c; Islestone's `RecentMatchesNote.tsx`, its owner
 * decision 250, same licensor): the ones shown are the most recently written.
 * Under the filters of a work-item list, in each My Work section and on the
 * search page, whenever the read says `contentMatchesBounded`.
 */
import { useTranslations } from 'next-intl';

export function RecentMatchesNote() {
    const tNote = useTranslations('modules.pm.workItems');
    return (
        <p role="note" className="text-xs text-content-muted">
            {tNote('list.recentMatches')}
        </p>
    );
}
