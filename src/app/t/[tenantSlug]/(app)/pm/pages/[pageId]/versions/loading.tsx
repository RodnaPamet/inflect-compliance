import { getTranslations } from 'next-intl/server';

import { SkeletonDetailPage } from '@/components/pm/skeletons';

/** A PM page's versions' loading skeleton (Islestone module A27b). */
export default async function PmPageVersionsLoading() {
    const t = await getTranslations('modules');
    return (
        <div role="status" aria-live="polite" aria-busy="true" aria-label={t('pm.pages.versions.loadingAria')} className="space-y-section animate-fadeIn">
            <SkeletonDetailPage />
        </div>
    );
}
