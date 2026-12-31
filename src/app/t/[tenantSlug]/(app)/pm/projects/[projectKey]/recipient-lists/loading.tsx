import { getTranslations } from 'next-intl/server';

import { SkeletonDataTable } from '@/components/pm/skeletons';

/**
 * A PM project's recipient lists loading skeleton (Islestone module A12g2).
 * Without it the route falls back to the project page's.
 */
export default async function PmProjectRecipientListsLoading() {
    const t = await getTranslations('modules');
    return (
        <div role="status" aria-live="polite" aria-busy="true" aria-label={t('pm.recipientLists.loadingAria')} className="space-y-section animate-fadeIn">
            <SkeletonDataTable />
        </div>
    );
}
