import { getTenantCtx } from '@/app-layer/context';
import { CRM_SEARCH_PER_TYPE_MAX, CRM_SEARCH_QUERY_MAX, searchCrm } from '@/app-layer/usecases/crm/search';
import { CrmSearchClient } from './CrmSearchClient';

export const dynamic = 'force-dynamic';

/**
 * CRM search (Inflect Business P03.2b): leads, deals, accounts and people the caller
 * may see, through the same usecase the search API answers from. A name
 * matches in any case and script; an address, a number or a company number
 * matches only whole, and the results never show the address or number that
 * matched.
 */
export default async function CrmSearchPage({
    params,
    searchParams,
}: {
    params: Promise<{ tenantSlug: string }>;
    searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
    const { tenantSlug } = await params;
    const raw = (await searchParams).q;
    const query = (Array.isArray(raw) ? raw[0] : raw ?? '').trim().slice(0, CRM_SEARCH_QUERY_MAX);
    const ctx = await getTenantCtx({ tenantSlug });
    const result = await searchCrm(ctx, query, { perType: CRM_SEARCH_PER_TYPE_MAX });
    return <CrmSearchClient query={query} result={query ? result : null} />;
}
