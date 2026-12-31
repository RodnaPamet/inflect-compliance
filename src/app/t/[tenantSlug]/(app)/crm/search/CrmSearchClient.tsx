'use client';

/**
 * CRM search results (Inflect Business P03.2b). The query is a plain GET form,
 * so a search is a link that can be shared and reloaded; the results come
 * from the server page. Each group says when it holds more matches than it
 * shows, and how every hit matched, never the address or number itself.
 */
import Link from 'next/link';
import { DashboardLayout } from '@/components/layout/DashboardLayout';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Heading } from '@/components/ui/typography';
import { EmptyState } from '@/components/ui/empty-state';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Input } from '@/components/ui/input';
import { StatusBadge } from '@/components/ui/status-badge';
import type { CrmSearchHit, CrmSearchResult } from '@/app-layer/usecases/crm/search';
import { ACCOUNT_STATUS_VARIANT, LEAD_STATUS_VARIANT, type CrmAccountStatusValue, type CrmLeadStatusValue } from '../_shared/crm-ui';
import { STAGE_KIND_VARIANT, type CrmStageKindValue } from '../deals/deal-ui';
import { useCrmHref, useCrmT } from '../_shared/use-crm-ui';

type Group = 'leads' | 'accounts' | 'people' | 'deals';

/** A deal opens beside its list; every other record has a page. */
const GROUP_PATH: Record<Group, string> = { leads: 'crm/leads/', accounts: 'crm/accounts/', people: 'crm/people/', deals: 'crm/deals?deal=' };

export function CrmSearchClient({ query, result }: { query: string; result: CrmSearchResult | null }) {
    const t = useCrmT();
    const href = useCrmHref();
    const total = result ? result.leads.length + result.accounts.length + result.people.length + result.deals.length : 0;

    const status = (group: Group, hit: CrmSearchHit) => {
        if (!hit.status) return null;
        if (group === 'leads') {
            const s = hit.status as CrmLeadStatusValue;
            return <StatusBadge variant={LEAD_STATUS_VARIANT[s] ?? 'neutral'} size="sm">{t(`crm.leads.status.${s}`)}</StatusBadge>;
        }
        if (group === 'deals') {
            const k = hit.status as CrmStageKindValue;
            return <StatusBadge variant={STAGE_KIND_VARIANT[k] ?? 'neutral'} size="sm">{t(`crm.deals.kind.${k}`)}</StatusBadge>;
        }
        const s = hit.status as CrmAccountStatusValue;
        return <StatusBadge variant={ACCOUNT_STATUS_VARIANT[s] ?? 'neutral'} size="sm">{t(`crm.accounts.status.${s}`)}</StatusBadge>;
    };

    const section = (group: Group, hits: CrmSearchHit[], truncated: boolean) => (
        <Card className="space-y-compact" data-testid={`crm-search-${group}`}>
            <Heading level={3}>
                {t(`crm.search.group.${group}`)} <span className="text-content-muted">({hits.length}{truncated ? '+' : ''})</span>
            </Heading>
            {hits.length === 0 ? (
                <p className="text-sm text-content-muted">{t('crm.search.groupEmpty')}</p>
            ) : (
                <ul className="divide-y divide-border-subtle">
                    {hits.map((hit) => (
                        <li key={hit.id} className="flex flex-wrap items-center gap-compact py-tight text-sm">
                            <Link href={href(`${GROUP_PATH[group]}${hit.id}`)} className="font-medium text-content-default hover:underline" id={`crm-search-hit-${hit.id}`}>
                                {hit.title || t('crm.leads.untitled')}
                            </Link>
                            {hit.subtitle && <span className="text-content-muted">{hit.subtitle}</span>}
                            {status(group, hit)}
                            <span className="text-xs text-content-muted">
                                {t('crm.search.matchedBy', { basis: hit.basis.map((b) => t(`crm.search.basis.${b}`)).join(', ') })}
                            </span>
                        </li>
                    ))}
                </ul>
            )}
            {truncated && <p className="text-xs text-content-muted">{t('crm.search.truncated')}</p>}
        </Card>
    );

    return (
        <DashboardLayout
            data-testid="crm-search"
            header={{ title: t('crm.search.title'), description: t('crm.search.description') }}
        >
            <form method="get" action={href('crm/search')} className="flex flex-col gap-compact sm:flex-row sm:items-end" role="search">
                <label className="flex-1 space-y-tight text-sm">
                    <span className="text-content-muted">{t('crm.search.label')}</span>
                    <Input id="crm-search-q" name="q" defaultValue={query} maxLength={200} placeholder={t('crm.search.placeholder')} autoComplete="off" />
                </label>
                <Button type="submit" variant="secondary" id="crm-search-submit">
                    {t('crm.search.submit')}
                </Button>
            </form>
            {result === null ? (
                <p className="text-sm text-content-muted">{t('crm.search.hint')}</p>
            ) : total === 0 ? (
                <EmptyState variant="no-results" title={t('crm.search.emptyTitle')} description={t('crm.search.emptyDesc', { query })} data-testid="crm-search-empty" />
            ) : (
                <div className="space-y-default">
                    {(result.truncated.leads || result.truncated.accounts || result.truncated.people || result.truncated.deals) && (
                        <InlineNotice variant="info" id="crm-search-truncated">
                            {t('crm.search.truncatedNotice')}
                        </InlineNotice>
                    )}
                    {section('leads', result.leads, result.truncated.leads)}
                    {section('accounts', result.accounts, result.truncated.accounts)}
                    {section('people', result.people, result.truncated.people)}
                    {section('deals', result.deals, result.truncated.deals)}
                </div>
            )}
        </DashboardLayout>
    );
}
