import { getTranslations } from 'next-intl/server';

import { SkeletonDetailTabs } from '@/components/pm/skeletons';

/**
 * A PM work item's loading skeleton (Islestone module A3). Without it the
 * route falls back to the list's skeleton. Five tabs, as the detail renders.
 */
export default async function PmWorkItemLoading() {
    const t = await getTranslations('modules');
    return (
        <div role="status" aria-live="polite" aria-busy="true" aria-label={t('pm.workItems.detail.loadingAria')} className="space-y-section animate-fadeIn">
            <SkeletonDetailTabs tabCount={5} />
        </div>
    );
}
