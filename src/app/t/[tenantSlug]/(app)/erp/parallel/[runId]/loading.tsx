import { getTranslations } from 'next-intl/server';
import { SkeletonDetailTabs } from '@/components/ui/skeleton';

/** Trial month loading skeleton (Inflect Business P27.2): two tabs, as the page renders. */
export default async function ErpParallelRunLoading() {
    const t = await getTranslations('modules');
    return (
        <div role="status" aria-live="polite" aria-busy="true" aria-label={t('erp.parallel.run.loading')} className="space-y-section animate-fadeIn">
            <SkeletonDetailTabs tabCount={2} />
        </div>
    );
}
