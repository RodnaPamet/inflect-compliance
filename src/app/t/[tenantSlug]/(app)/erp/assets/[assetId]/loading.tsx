import { getTranslations } from 'next-intl/server';
import { SkeletonDetailTabs } from '@/components/ui/skeleton';

/** Fixed-asset loading skeleton (Inflect Business P18): four tabs, as the page renders. */
export default async function ErpAssetLoading() {
    const t = await getTranslations('modules');
    return (
        <div role="status" aria-live="polite" aria-busy="true" aria-label={t('erp.assetRegister.loading')} className="space-y-section animate-fadeIn">
            <SkeletonDetailTabs tabCount={4} />
        </div>
    );
}
