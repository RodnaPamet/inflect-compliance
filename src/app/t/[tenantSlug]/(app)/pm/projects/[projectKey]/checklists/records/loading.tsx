import { getTranslations } from 'next-intl/server';

import { SkeletonDataTable } from '@/components/pm/skeletons';

/** A PM project's checklist records' loading skeleton (Islestone module A33c). */
export default async function PmProjectChecklistRecordsLoading() {
    const t = await getTranslations('modules');
    return (
        <div role="status" aria-live="polite" aria-busy="true" aria-label={t('pm.checklists.loadingAria')} className="space-y-section animate-fadeIn">
            <SkeletonDataTable />
        </div>
    );
}
