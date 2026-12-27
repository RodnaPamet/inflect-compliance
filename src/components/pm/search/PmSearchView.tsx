'use client';

/**
 * The PM module's search results (Islestone modules A11c, A11d and A32g). The query is a plain
 * GET form, so a search is a link that can be shared and reloaded; the results
 * come from the server page, ranked. Each hit says where it matched, with a
 * line of the text for a description, a page, a comment or a file's name; each group says when more
 * match than are shown. What is only related in meaning comes after them, in a
 * group of its own, once the page is there (6.5c).
 */
import { useTranslations } from 'next-intl';
import dynamic from 'next/dynamic';

import { DashboardLayout } from '@/components/layout/DashboardLayout';
import { RecentMatchesNote } from '@/components/pm/work-items/RecentMatchesNote';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { Heading } from '@/components/ui/typography';
import { MAX_QUERY_LENGTH, type SearchHit, type SearchResponse } from '@/lib/pm/search/types';
import { useTenantHref } from '@/lib/tenant-context-provider';

import { SearchHitRow } from './SearchHitRow';

/** What is near in meaning (6.5c); loaded and asked for only where the deployment opened that search. */
const RelatedToSearch = dynamic(() => import('./RelatedByMeaning').then((m) => m.RelatedToSearch), { ssr: false });

type Kind = SearchHit['type'];

interface PmSearchViewProps {
    query: string;
    /** Work items and projects; null before a search. */
    answer: SearchResponse | null;
    /** Pages (A11d); null before a search, and for a person who may not read pages. */
    pages: SearchResponse | null;
    /** Ask what is related in meaning too (6.5c): the deployment opened it, and the query is no record's key. */
    related?: boolean;
}

export function PmSearchView({ query, answer, pages, related = false }: PmSearchViewProps) {
    const tSearch = useTranslations('modules.pm.search');
    const tenantHref = useTenantHref();

    const group = (kind: Kind, from: SearchResponse | null) => {
        const hits = from?.hits.filter((h) => h.type === kind) ?? [];
        if (!from || hits.length === 0) return null;
        return (
            <Card key={kind} className="space-y-compact" data-testid={`pm-search-${kind}`}>
                <Heading level={2}>{tSearch(`group.${kind}`)}</Heading>
                <ul className="divide-y divide-border-subtle">
                    {hits.map((hit) => (
                        <SearchHitRow key={hit.id} hit={hit} />
                    ))}
                </ul>
                {from.meta.truncated && hits.length >= from.meta.perTypeLimit && <p className="text-xs text-content-muted">{tSearch('capped', { count: from.meta.perTypeLimit })}</p>}
                {kind === 'page' && from.meta.contentMatchesBounded && (
                    <p role="note" className="text-xs text-content-muted">
                        {tSearch('recentPages')}
                    </p>
                )}
            </Card>
        );
    };

    return (
        <DashboardLayout data-testid="pm-search" header={{ title: tSearch('title'), description: tSearch('description') }}>
            <form method="get" action={tenantHref('/pm/search')} className="flex flex-col gap-compact sm:flex-row sm:items-end" role="search">
                <label className="flex-1 space-y-tight text-sm">
                    <span className="text-content-muted">{tSearch('label')}</span>
                    <Input id="pm-search-q" name="q" defaultValue={query} maxLength={MAX_QUERY_LENGTH} placeholder={tSearch('placeholder')} autoComplete="off" />
                </label>
                <Button type="submit" variant="secondary" id="pm-search-submit">
                    {tSearch('submit')}
                </Button>
            </form>
            {answer === null ? (
                <p className="text-sm text-content-muted">{tSearch('hint')}</p>
            ) : answer.hits.length + (pages?.hits.length ?? 0) === 0 ? (
                <EmptyState variant="no-results" title={tSearch('emptyTitle')} description={tSearch('emptyDescription', { query })} data-testid="pm-search-empty" />
            ) : (
                <div className="space-y-default">
                    {answer.meta.contentMatchesBounded && <RecentMatchesNote />}
                    {group('workItem', answer)}
                    {group('project', answer)}
                    {group('page', pages)}
                </div>
            )}
            {answer !== null && related && <RelatedToSearch query={query} known={[...answer.hits, ...(pages?.hits ?? [])]} />}
        </DashboardLayout>
    );
}
