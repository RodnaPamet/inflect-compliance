'use client';

/**
 * One hit of a search in the PM module (Islestone module A11c; a file of its own
 * since 6.5c): the record as a link, its key, and for a text where it stands in
 * the record, with a line of it.
 */
import { useTranslations } from 'next-intl';

import { TextLink } from '@/components/ui/text-link';
import type { SearchHit } from '@/lib/pm/search/types';

/** A hit found in a text, not in its title or key: the row says where. */
const TEXT_SOURCES = ['description', 'body', 'comment', 'attachment'] as const;

export function SearchHitRow({ hit }: { hit: SearchHit }) {
    const tHit = useTranslations('modules.pm.search');
    const place = TEXT_SOURCES.find((s) => s === hit.matchedIn);
    return (
        <li className="space-y-tight py-tight text-sm">
            <div className="flex flex-wrap items-baseline gap-compact">
                <TextLink href={hit.href} className="min-w-0 wrap-anywhere">
                    {hit.title}
                </TextLink>
                {hit.subtitle && <span className="text-xs text-content-muted">{hit.subtitle}</span>}
            </div>
            {place && (
                <p className="break-words text-xs text-content-muted">
                    {tHit(`matchedIn.${place}`)}
                    {hit.snippet ? `: ${hit.snippet}` : ''}
                </p>
            )}
        </li>
    );
}
