import { getTranslations } from 'next-intl/server';
import { getTenantCtx } from '@/app-layer/context';
import { listCrmCampaigns } from '@/app-layer/usecases/crm/marketing-campaigns';
import { listCrmMarketingLists } from '@/app-layer/usecases/crm/marketing-lists';
import { listCrmSuppressions } from '@/app-layer/usecases/crm/marketing-suppressions';
import { isCrmMarketer, isCrmSuppressionReader, mayLiftCrmSuppression } from '@/app-layer/usecases/crm/policy';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import {
    MARKETING_PAGE_SIZE,
    marketingListPath,
    marketingRecordIdOf,
    marketingScopeOf,
    marketingViewOf,
    type CampaignWire,
    type MarketingListWire,
    type SuppressionWire,
} from './marketing-ui';
import { MarketingClient, type MarketingFirstPage } from './MarketingClient';

export const dynamic = 'force-dynamic';

/**
 * CRM marketing (Inflect Business P09.1b): a marketer's lists and draft
 * campaigns, and the suppression list. Lists and campaigns are a marketer's
 * (`crm.campaigns_manage`, in person); the suppression list is also a sales
 * manager's, who alone lifts a stop. Anybody else is told so rather than
 * shown an empty page.
 *
 * The view in the URL is read here, through the usecase its API uses; the
 * browser then asks the API with the same path.
 */
export default async function CrmMarketingPage({
    params,
    searchParams,
}: {
    params: Promise<{ tenantSlug: string }>;
    searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
    const { tenantSlug } = await params;
    const sp = await searchParams;
    const ctx = await getTenantCtx({ tenantSlug });
    if (!isCrmSuppressionReader(ctx)) {
        const t = await getTranslations('modules');
        return <ForbiddenPage message={t('crm.marketing.forbidden')} />;
    }
    const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? null;
    const marketer = isCrmMarketer(ctx);
    const view = marketingViewOf(first(sp.view), marketer);
    const scope = marketingScopeOf(first(sp.scope));

    let page: MarketingFirstPage;
    if (view === 'lists') {
        const read = await listCrmMarketingLists(ctx, { status: scope === 'past' ? 'ARCHIVED' : 'ACTIVE', limit: MARKETING_PAGE_SIZE });
        page = { view, items: read.items as MarketingListWire[], nextCursor: read.nextCursor };
    } else if (view === 'campaigns') {
        const read = await listCrmCampaigns(ctx, { ...(scope === 'past' ? { status: 'ARCHIVED' as const } : {}), limit: MARKETING_PAGE_SIZE });
        page = { view, items: read.items as CampaignWire[], nextCursor: read.nextCursor };
    } else {
        const read = await listCrmSuppressions(ctx, { currentOnly: scope === 'current', limit: MARKETING_PAGE_SIZE });
        page = { view, items: read.items as SuppressionWire[], nextCursor: read.nextCursor };
    }

    return (
        <MarketingClient
            initial={page}
            initialPath={marketingListPath(view, scope)}
            initialLocation={{ view, scope, campaign: view === 'campaigns' ? marketingRecordIdOf(first(sp.campaign)) : null }}
            marketer={marketer}
            liftsSuppressions={mayLiftCrmSuppression(ctx)}
        />
    );
}
