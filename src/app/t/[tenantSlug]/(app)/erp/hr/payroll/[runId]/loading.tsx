import { getTranslations } from 'next-intl/server';
import { SkeletonDetailTabs } from '@/components/ui/skeleton';

/** While a pay run loads. */
export default async function ErpPayRunLoading() {
    const t = await getTranslations('modules');
    return (
        <div role="status" aria-live="polite" aria-busy="true" aria-label={t('erp.payroll.loadingOneAria')} className="space-y-section animate-fadeIn">
            <SkeletonDetailTabs tabCount={4} />
        </div>
    );
}
