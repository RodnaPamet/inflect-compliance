import { getTranslations } from 'next-intl/server';
import { SkeletonDetailTabs } from '@/components/ui/skeleton';

/** While one document loads. */
export default async function ErpBenefitDocumentLoading() {
    const t = await getTranslations('modules');
    return (
        <div role="status" aria-live="polite" aria-busy="true" aria-label={t('erp.benefits.loadingOneAria')} className="space-y-section animate-fadeIn">
            <SkeletonDetailTabs tabCount={0} />
        </div>
    );
}
