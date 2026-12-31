import { getTranslations } from 'next-intl/server';

import { SkeletonDataTable } from '@/components/pm/skeletons';

/** A PM project's status reports' loading skeleton (Islestone module 7.4b). Without it the route falls back to the Status page's. */
export default async function PmStatusReportsLoading() {
    const t = await getTranslations('modules');
    return (
        <div role="status" aria-live="polite" aria-busy="true" aria-label={t('pm.statusReports.loadingAria')} className="space-y-section animate-fadeIn">
            <SkeletonDataTable />
        </div>
    );
}
