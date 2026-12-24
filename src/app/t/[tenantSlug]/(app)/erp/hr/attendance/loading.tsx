import { getTranslations } from 'next-intl/server';
import { SkeletonDataTable, SkeletonFilterBar, SkeletonPageHeader } from '@/components/ui/skeleton';

export default async function ErpAttendanceLoading() {
    const t = await getTranslations('modules');
    return (
        <div role="status" aria-live="polite" aria-busy="true" aria-label={t('erp.hrTime.attendance.loadingAria')} className="space-y-section animate-fadeIn">
            <SkeletonPageHeader />
            <SkeletonFilterBar />
            <SkeletonDataTable rows={10} cols={6} />
        </div>
    );
}
