import { getTranslations } from 'next-intl/server';

import { SkeletonDataTable } from '@/components/pm/skeletons';

/** The linked accounts' loading skeleton (Islestone module A38d). */
export default async function PmLinkedAccountsLoading() {
    const t = await getTranslations('modules');
    return (
        <div role="status" aria-live="polite" aria-busy="true" aria-label={t('pm.chat.accounts.loadingAria')} className="space-y-section animate-fadeIn">
            <SkeletonDataTable />
        </div>
    );
}
