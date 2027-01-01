import { getTranslations } from 'next-intl/server';
import { SkeletonDetailTabs } from '@/components/ui/skeleton';

export default async function ErpBillLoading() {
    const t = await getTranslations('modules');
    return (
        <div role="status" aria-live="polite" aria-busy="true" aria-label={t('erp.bills.detail.loadingAria')} className="space-y-section animate-fadeIn">
            <SkeletonDetailTabs tabCount={2} />
        </div>
    );
}
