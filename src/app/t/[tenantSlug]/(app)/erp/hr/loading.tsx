import { getTranslations } from 'next-intl/server';
import { SkeletonDataTable, SkeletonFilterToolbar, SkeletonPageHeader } from '@/components/ui/skeleton';

/** While the employment register loads. */
export default async function ErpHrLoading() {
    const t = await getTranslations('modules');
    return (
        <div role="status" aria-live="polite" aria-busy="true" aria-label={t('erp.hr.loadingAria')} className="space-y-section animate-fadeIn">
            <SkeletonPageHeader />
            <SkeletonFilterToolbar />
            <SkeletonDataTable rows={10} cols={5} />
        </div>
    );
}
