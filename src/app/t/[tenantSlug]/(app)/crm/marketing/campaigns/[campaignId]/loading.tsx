import { getTranslations } from 'next-intl/server';
import { SkeletonDetailTabs } from '@/components/ui/skeleton';

/**
 * Campaign loading skeleton (Inflect Business P09.2b). Without it the route
 * falls back to the hub's, and a table flashing where a campaign is about to
 * render reads as the wrong page loading.
 */
export default async function CrmCampaignLoading() {
    const t = await getTranslations('modules');
    return (
        <div role="status" aria-live="polite" aria-busy="true" aria-label={t('crm.marketing.campaign.loadingAria')} className="space-y-section animate-fadeIn">
            <SkeletonDetailTabs tabCount={4} />
        </div>
    );
}
