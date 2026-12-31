import { getTranslations } from 'next-intl/server';
import { SkeletonDetailTabs } from '@/components/ui/skeleton';

/** The invoice page while it is read: one column of sections, no tabs. */
export default async function ErpInvoiceLoading() {
    const t = await getTranslations('modules');
    return (
        <div role="status" aria-live="polite" aria-busy="true" aria-label={t('erp.invoices.loadingAria')} className="space-y-section animate-fadeIn">
            <SkeletonDetailTabs tabCount={1} />
        </div>
    );
}
