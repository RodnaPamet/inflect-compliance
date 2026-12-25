import { getTranslations } from 'next-intl/server';
import { SkeletonDataTable, SkeletonDetailTabs, SkeletonPageHeader } from '@/components/ui/skeleton';

/** While a declaration loads. */
export default async function ErpDeclarationLoading() {
    const t = await getTranslations('modules');
    return (
        <div role="status" aria-live="polite" aria-busy="true" aria-label={t('erp.declarations.loadingAria')} className="space-y-section animate-fadeIn">
            <SkeletonPageHeader />
            <SkeletonDetailTabs tabCount={4} />
            <SkeletonDataTable rows={6} cols={4} />
        </div>
    );
}
