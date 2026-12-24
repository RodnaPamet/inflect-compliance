import { getTranslations } from 'next-intl/server';
import { SkeletonDetailTabs } from '@/components/ui/skeleton';

/** Loading skeleton of one move to ERP (Inflect Business P27): four tabs, as the page renders. */
export default async function ErpCutoverDetailLoading() {
    const t = await getTranslations('modules');
    return (
        <div role="status" aria-live="polite" aria-busy="true" aria-label={t('erp.cutover.one.loadingAria')} className="space-y-section animate-fadeIn">
            <SkeletonDetailTabs tabCount={4} />
        </div>
    );
}
