import { getTranslations } from 'next-intl/server';
import { SkeletonDetailTabs } from '@/components/ui/skeleton';

/** Loading skeleton of a set of records (Inflect Business P27.1): three tabs, as the page renders. */
export default async function ErpMigrationPackLoading() {
    const t = await getTranslations('modules');
    return (
        <div role="status" aria-live="polite" aria-busy="true" aria-label={t('erp.migration.pack.loadingAria')} className="space-y-section animate-fadeIn">
            <SkeletonDetailTabs tabCount={3} />
        </div>
    );
}
