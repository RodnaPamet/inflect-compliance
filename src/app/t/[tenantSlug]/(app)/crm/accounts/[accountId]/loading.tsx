import { getTranslations } from 'next-intl/server';
import { SkeletonDetailTabs } from '@/components/ui/skeleton';

/**
 * CRM account loading skeleton (Inflect Business P03.2b). Without it the
 * route falls back to the customer list's skeleton. Five tabs, as the profile
 * renders.
 */
export default async function CrmAccountLoading() {
    const t = await getTranslations('modules');
    return (
        <div role="status" aria-live="polite" aria-busy="true" aria-label={t('crm.accounts.loadingAria')} className="space-y-section animate-fadeIn">
            <SkeletonDetailTabs tabCount={5} />
        </div>
    );
}
