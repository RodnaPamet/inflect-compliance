import { getTranslations } from 'next-intl/server';

import { SkeletonDetailPage } from '@/components/pm/skeletons';

/** A PM goal's loading skeleton. Without it the route falls back to the Goals page's (Islestone module A16d). */
export default async function PmGoalLoading() {
    const t = await getTranslations('modules');
    return (
        <div role="status" aria-live="polite" aria-busy="true" aria-label={t('pm.goals.goalLoadingAria')} className="space-y-section animate-fadeIn">
            <SkeletonDetailPage />
        </div>
    );
}
