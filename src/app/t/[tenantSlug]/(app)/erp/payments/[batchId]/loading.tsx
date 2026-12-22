import { getTranslations } from 'next-intl/server';
import { SkeletonDetailTabs } from '@/components/ui/skeleton';

/** Payment batch loading skeleton (Inflect Business P21.4), with the tabs a sent batch has. */
export default async function ErpPaymentBatchLoading() {
    const t = await getTranslations('modules');
    return (
        <div role="status" aria-live="polite" aria-busy="true" aria-label={t('erp.payments.batch.loadingAria')} className="space-y-section animate-fadeIn">
            <SkeletonDetailTabs tabCount={3} />
        </div>
    );
}
