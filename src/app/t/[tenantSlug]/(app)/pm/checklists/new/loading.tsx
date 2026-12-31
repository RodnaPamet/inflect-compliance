import { getTranslations } from 'next-intl/server';

import { SkeletonDetailPage } from '@/components/pm/skeletons';

/** The new checklist's loading skeleton (Islestone module A33c). */
export default async function PmNewChecklistLoading() {
    const t = await getTranslations('modules');
    return (
        <div role="status" aria-live="polite" aria-busy="true" aria-label={t('pm.checklists.loadingAria')} className="space-y-section animate-fadeIn">
            <SkeletonDetailPage />
        </div>
    );
}
