import { getTranslations } from 'next-intl/server';
import { SkeletonDetailTabs } from '@/components/ui/skeleton';

/**
 * Marketing list loading skeleton (Inflect Business P09.1b). Without it the
 * route falls back to the hub's, and a table flashing where a list is about
 * to render reads as the wrong page loading.
 */
export default async function CrmMarketingListLoading() {
    const t = await getTranslations('modules');
    return (
        <div role="status" aria-live="polite" aria-busy="true" aria-label={t('crm.marketing.loadingAria')} className="space-y-section animate-fadeIn">
            <SkeletonDetailTabs tabCount={3} />
        </div>
    );
}
