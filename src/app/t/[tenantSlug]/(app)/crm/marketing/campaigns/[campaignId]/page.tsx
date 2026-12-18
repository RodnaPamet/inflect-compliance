import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { getTenantCtx } from '@/app-layer/context';
import { getCrmCampaignDetail } from '@/app-layer/usecases/crm/campaign-decisions';
import { isCrmCampaignReader, isCrmMarketer } from '@/app-layer/usecases/crm/policy';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { NotFoundError } from '@/lib/errors/types';
import { CampaignClient } from './CampaignClient';

export const dynamic = 'force-dynamic';

/**
 * One campaign (Inflect Business P09.2b): its message in both languages, the
 * frozen audience, the approval and its history, and how its sending stands.
 * A marketer's or an approver's page, in person; the campaign is read through
 * the usecase its API uses, and the page then reads the API. Every action is
 * offered as the read's `can` says, so nothing on it is refused by the server.
 */
export default async function CrmCampaignPage({ params }: { params: Promise<{ tenantSlug: string; campaignId: string }> }) {
    const { tenantSlug, campaignId } = await params;
    const ctx = await getTenantCtx({ tenantSlug });
    if (!isCrmCampaignReader(ctx)) {
        const t = await getTranslations('modules');
        return <ForbiddenPage message={t('crm.marketing.campaign.forbidden')} />;
    }
    let detail;
    try {
        detail = await getCrmCampaignDetail(ctx, campaignId);
    } catch (err) {
        if (err instanceof NotFoundError) notFound();
        throw err;
    }
    return <CampaignClient initial={detail} marketer={isCrmMarketer(ctx)} />;
}
