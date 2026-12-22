import { getTranslations } from 'next-intl/server';
import { SkeletonDataTable, SkeletonPageHeader } from '@/components/ui/skeleton';

/** While the month loads. */
export default async function ErpDeclarationMonthLoading() {
    const t = await getTranslations('modules');
    return (
        <div role="status" aria-live="polite" aria-busy="true" aria-label={t('erp.declarations.monthView.loadingAria')} className="space-y-section animate-fadeIn">
            <SkeletonPageHeader />
            <SkeletonDataTable rows={6} cols={4} />
        </div>
    );
}
