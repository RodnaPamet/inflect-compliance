import { getTranslations } from 'next-intl/server';
import { SkeletonCard, SkeletonPageHeader } from '@/components/ui/skeleton';

/** While a person's own payslips load. */
export default async function ErpOwnPayslipsLoading() {
    const t = await getTranslations('modules');
    return (
        <div role="status" aria-live="polite" aria-busy="true" aria-label={t('erp.payroll.own.loadingAria')} className="space-y-section animate-fadeIn">
            <SkeletonPageHeader />
            <SkeletonCard lines={6} />
        </div>
    );
}
