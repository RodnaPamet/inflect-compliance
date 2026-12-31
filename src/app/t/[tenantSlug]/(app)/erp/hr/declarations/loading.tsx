import { getTranslations } from 'next-intl/server';
import { SkeletonDataTable, SkeletonFilterToolbar, SkeletonPageHeader } from '@/components/ui/skeleton';

/** While the declarations load. */
export default async function ErpDeclarationsLoading() {
    const t = await getTranslations('modules');
    return (
        <div role="status" aria-live="polite" aria-busy="true" aria-label={t('erp.declarations.loadingAria')} className="space-y-section animate-fadeIn">
            <SkeletonPageHeader />
            <SkeletonFilterToolbar />
            <SkeletonDataTable rows={8} cols={5} />
        </div>
    );
}
