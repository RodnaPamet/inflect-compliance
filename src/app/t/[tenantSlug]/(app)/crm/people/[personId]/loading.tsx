import { getTranslations } from 'next-intl/server';
import { SkeletonDetailTabs } from '@/components/ui/skeleton';

/**
 * CRM person loading skeleton (Inflect Business P03.2b). Two tabs, as the
 * profile renders.
 */
export default async function CrmPersonLoading() {
    const t = await getTranslations('modules');
    return (
        <div role="status" aria-live="polite" aria-busy="true" aria-label={t('crm.people.loadingAria')} className="space-y-section animate-fadeIn">
            <SkeletonDetailTabs tabCount={2} />
        </div>
    );
}
