import { getTranslations } from 'next-intl/server';
import { getTenantCtx } from '@/app-layer/context';
import { listCrmCampaigns } from '@/app-layer/usecases/crm/marketing-campaigns';
import { listCrmMarketingLists } from '@/app-layer/usecases/crm/marketing-lists';
import { listCrmSuppressions } from '@/app-layer/usecases/crm/marketing-suppressions';
import { isCrmCampaignReader, isCrmMarketer, isCrmSuppressionReader, mayLiftCrmSuppression } from '@/app-layer/usecases/crm/policy';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import {
    MARKETING_PAGE_SIZE,
    marketingListPath,
    marketingScopeOf,
    marketingViewOf,
    type CampaignWire,
    type MarketingListWire,
    type SuppressionWire,
} from './marketing-ui';
import { MarketingClient, type MarketingFirstPage } from './MarketingClient';

export const dynamic = 'force-dynamic';

/**
 * CRM marketing (Inflect Business P09.1b, P09.2b): a marketer's lists, the
 * campaigns, and the suppression list. Lists are a marketer's
 * (`crm.campaigns_manage`, in person); campaigns are also an approver's
 * (`crm.campaigns_approve`), who finds there the ones waiting for approval;
 * the suppression list is also a sales manager's, who alone lifts a stop.
 * Anybody else is told so rather than shown an empty page.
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
    const access = { marketer: isCrmMarketer(ctx), campaignReader: isCrmCampaignReader(ctx), suppressionReader: isCrmSuppressionReader(ctx) };
    if (!access.campaignReader && !access.suppressionReader) {
        const t = await getTranslations('modules');
        return <ForbiddenPage message={t('crm.marketing.forbidden')} />;
    }
    const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? null;
    const view = marketingViewOf(first(sp.view), access);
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
            initialLocation={{ view, scope }}
            access={access}
            liftsSuppressions={mayLiftCrmSuppression(ctx)}
        />
    );
}
