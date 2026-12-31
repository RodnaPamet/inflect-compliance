import { getTranslations } from 'next-intl/server';

import { SkeletonDataTable } from '@/components/pm/skeletons';

/** The Inbox's loading skeleton (Islestone module A12f). */
export default async function PmInboxLoading() {
    const t = await getTranslations('modules');
    return (
        <div role="status" aria-live="polite" aria-busy="true" aria-label={t('pm.inbox.loadingAria')} className="space-y-section animate-fadeIn">
            <SkeletonDataTable />
        </div>
    );
}
