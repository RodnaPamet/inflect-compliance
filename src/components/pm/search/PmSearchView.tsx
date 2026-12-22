'use client';

/**
 * The PM module's search results (Islestone module A11c). The query is a plain
 * GET form, so a search is a link that can be shared and reloaded; the results
 * come from the server page, ranked. Each hit says where it matched, with a
 * line of the text for a description or a comment; each group says when more
 * match than are shown.
 */
import Link from 'next/link';
import { useTranslations } from 'next-intl';

import { DashboardLayout } from '@/components/layout/DashboardLayout';
import { RecentMatchesNote } from '@/components/pm/work-items/RecentMatchesNote';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { Heading } from '@/components/ui/typography';
import { MAX_QUERY_LENGTH, type SearchHit, type SearchResponse } from '@/lib/pm/search/types';
import { useTenantHref } from '@/lib/tenant-context-provider';

const KINDS = ['workItem', 'project'] as const;
type Kind = (typeof KINDS)[number];

export function PmSearchView({ query, answer }: { query: string; answer: SearchResponse | null }) {
    const tSearch = useTranslations('modules.pm.search');
    const tenantHref = useTenantHref();

    const row = (hit: SearchHit) => (
        <li key={hit.id} className="space-y-tight py-tight text-sm">
            <div className="flex flex-wrap items-baseline gap-compact">
                <Link href={hit.href} className="min-w-0 break-words font-medium text-content-emphasis hover:underline">
                    {hit.title}
                </Link>
                {hit.subtitle && <span className="text-xs text-content-muted">{hit.subtitle}</span>}
            </div>
            {(hit.matchedIn === 'description' || hit.matchedIn === 'comment') && (
                <p className="break-words text-xs text-content-muted">
                    {tSearch(`matchedIn.${hit.matchedIn}`)}
                    {hit.snippet ? `: ${hit.snippet}` : ''}
                </p>
            )}
        </li>
    );

    const group = (kind: Kind, hits: SearchHit[]) =>
        hits.length === 0 ? null : (
            <Card key={kind} className="space-y-compact" data-testid={`pm-search-${kind}`}>
                <Heading level={2}>{tSearch(`group.${kind}`)}</Heading>
                <ul className="divide-y divide-border-subtle">{hits.map(row)}</ul>
                {answer?.meta.truncated && hits.length >= answer.meta.perTypeLimit && <p className="text-xs text-content-muted">{tSearch('capped', { count: answer.meta.perTypeLimit })}</p>}
            </Card>
        );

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
            ) : answer.hits.length === 0 ? (
                <EmptyState variant="no-results" title={tSearch('emptyTitle')} description={tSearch('emptyDescription', { query })} data-testid="pm-search-empty" />
            ) : (
                <div className="space-y-default">
                    {answer.meta.contentMatchesBounded && <RecentMatchesNote />}
                    {KINDS.map((kind) => group(kind, answer.hits.filter((h) => h.type === kind)))}
                </div>
            )}
        </DashboardLayout>
    );
}
