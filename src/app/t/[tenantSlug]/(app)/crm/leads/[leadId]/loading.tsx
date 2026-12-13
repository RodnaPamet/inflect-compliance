import { getTranslations } from 'next-intl/server';
import { SkeletonDetailTabs } from '@/components/ui/skeleton';

/**
 * CRM lead loading skeleton (Inflect Business P03.2b). Without it the route
 * falls back to the inbox's skeleton, and a table flashing where a lead is
 * about to render reads as the wrong page loading. Two tabs, as the page
 * renders.
 */
export default async function CrmLeadLoading() {
    const t = await getTranslations('modules');
    return (
        <div role="status" aria-live="polite" aria-busy="true" aria-label={t('crm.leads.loadingAria')} className="space-y-section animate-fadeIn">
            <SkeletonDetailTabs tabCount={2} />
        </div>
    );
}
