import { getTranslations } from 'next-intl/server';
import { SkeletonDataTable, SkeletonFilterToolbar, SkeletonPageHeader } from '@/components/ui/skeleton';

/** While the log loads. */
export default async function ErpBenefitPaperLogLoading() {
    const t = await getTranslations('modules');
    return (
        <div role="status" aria-live="polite" aria-busy="true" aria-label={t('erp.benefits.log.loadingAria')} className="space-y-section animate-fadeIn">
            <SkeletonPageHeader />
            <SkeletonFilterToolbar />
            <SkeletonDataTable rows={8} cols={6} />
        </div>
    );
}
