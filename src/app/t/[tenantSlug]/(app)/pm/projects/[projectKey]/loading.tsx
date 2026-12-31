import { getTranslations } from 'next-intl/server';

import { SkeletonDataTable } from '@/components/pm/skeletons';

/**
 * A PM project's loading skeleton (Islestone module A3). Without it the route
 * falls back to the projects list's skeleton. A list, as the page renders.
 */
export default async function PmProjectLoading() {
    const t = await getTranslations('modules');
    return (
        <div role="status" aria-live="polite" aria-busy="true" aria-label={t('pm.workItems.list.loadingAria')} className="space-y-section animate-fadeIn">
            <SkeletonDataTable />
        </div>
    );
}
