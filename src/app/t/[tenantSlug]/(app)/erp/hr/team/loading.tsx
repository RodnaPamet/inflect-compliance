import { getTranslations } from 'next-intl/server';
import { SkeletonCard, SkeletonPageHeader } from '@/components/ui/skeleton';

export default async function ErpTeamLoading() {
    const t = await getTranslations('modules');
    return (
        <div role="status" aria-live="polite" aria-busy="true" aria-label={t('erp.hrTime.team.loadingAria')} className="space-y-section animate-fadeIn">
            <SkeletonPageHeader />
            <SkeletonCard lines={3} />
            <SkeletonCard lines={3} />
            <SkeletonCard lines={5} />
        </div>
    );
}
