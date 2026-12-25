'use client';

/**
 * What is related in meaning (Islestone module 6.5c), under the words' results
 * on the search page and at the end of a work item's Links tab. Rendered only
 * where the deployment opened that search, so nothing is asked elsewhere.
 *
 * "Related" is not "found": the group stands apart from the results, and says
 * that its texts may not hold the words, or have to do with the item.
 *
 *   - On the search page it is asked for after the page is there, and comes in
 *     below everything that stands. No answer, or nothing related, shows
 *     nothing: the page promised none. A screen reader is told when it comes.
 *   - On an item the person opened the tab it is in, so it says what came of it:
 *     nothing related, or no answer, with a way to ask again.
 *
 * It is not asked again on focus or when a record changes: every request embeds a
 * text on a service the whole deployment shares. A change of the person's access
 * asks it again, as every read of the module (`live-updates.tsx`), and what an
 * earlier answer held is not shown once a later one failed.
 */
import { useTranslations } from 'next-intl';
import { useId, useRef } from 'react';

import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Heading } from '@/components/ui/typography';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { relatedBeside, type RelatedAnswer } from '@/lib/pm/search/related';
import type { SearchHit } from '@/lib/pm/search/types';

import { SearchHitRow } from './SearchHitRow';

const useRelated = (path: string) =>
    useTenantSWR<RelatedAnswer>(path, { revalidateOnFocus: false, revalidateOnReconnect: false, shouldRetryOnError: false, keepPreviousData: false, dedupingInterval: 60_000 });

/** Related to the words of a search. `known`: the hits the page shows already, left out here. */
export function RelatedToSearch({ query, known }: { query: string; known: readonly SearchHit[] }) {
    const tRelated = useTranslations('modules.pm.search.related');
    const { data, error } = useRelated(`/pm/search/related?${new URLSearchParams({ only: 'meaning', q: query })}`);
    const hits = data && !error ? relatedBeside(data, known) : [];
    return (
        <>
            {/* There before the answer, so that what comes into it is read out. */}
            <p role="status" className="sr-only">
                {hits.length > 0 ? tRelated('arrived', { count: hits.length }) : ''}
            </p>
            {hits.length > 0 && (
                <Card className="space-y-compact" data-testid="pm-search-related">
                    <Heading level={2}>{tRelated('title')}</Heading>
                    <p className="text-xs text-content-muted">{tRelated('besideSearch')}</p>
                    <ul className="divide-y divide-border-subtle">
                        {hits.map((hit) => (
                            <SearchHitRow key={hit.id} hit={hit} />
                        ))}
                    </ul>
                </Card>
            )}
        </>
    );
}

/** Related to a work item. */
export function RelatedToItem({ workItemId }: { workItemId: string }) {
    const tRelated = useTranslations('modules.pm.search.related');
    const { data, error, isValidating, mutate } = useRelated(`/pm/work-items/${encodeURIComponent(workItemId)}/related`);
    const section = useRef<HTMLElement>(null);
    const headingId = useId();

    const askAgain = () => {
        // The button goes while it is asked; the focus stays in the section.
        section.current?.focus();
        void mutate();
    };
    const body = () => {
        if (error || !data?.meta.byMeaning) {
            if (isValidating) return <Skeleton className="h-16 w-full" aria-busy="true" />;
            return (
                <div className="space-y-tight">
                    <p role="status" className="text-sm text-content-muted">
                        {tRelated('unanswered')}
                    </p>
                    <Button variant="secondary" size="sm" text={tRelated('retry')} onClick={askAgain} />
                </div>
            );
        }
        if (data.hits.length === 0) {
            return (
                <p role="status" className="text-sm text-content-muted">
                    {tRelated('none')}
                </p>
            );
        }
        return (
            <>
                <p className="text-xs text-content-muted">{tRelated('besideItem')}</p>
                <ul className="divide-y divide-border-subtle" aria-labelledby={headingId}>
                    {data.hits.map((hit) => (
                        <SearchHitRow key={hit.id} hit={hit} />
                    ))}
                </ul>
            </>
        );
    };
    return (
        <section ref={section} tabIndex={-1} aria-labelledby={headingId} className="space-y-tight" data-testid="pm-item-related">
            <Heading level={3} as="h2" id={headingId}>
                {tRelated('title')}
            </Heading>
            {body()}
        </section>
    );
}
