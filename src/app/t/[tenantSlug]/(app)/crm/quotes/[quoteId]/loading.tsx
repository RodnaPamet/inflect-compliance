import { getTranslations } from 'next-intl/server';
import { SkeletonDetailTabs } from '@/components/ui/skeleton';

/**
 * CRM quote loading skeleton (Inflect Business P06.3c). Four tabs, as the
 * quote page renders.
 */
export default async function CrmQuoteLoading() {
    const t = await getTranslations('modules');
    return (
        <div role="status" aria-live="polite" aria-busy="true" aria-label={t('crm.quotes.loadingAria')} className="space-y-section animate-fadeIn">
            <SkeletonDetailTabs tabCount={4} />
        </div>
    );
}
