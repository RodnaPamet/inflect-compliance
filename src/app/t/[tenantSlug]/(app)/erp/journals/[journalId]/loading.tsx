import { getTranslations } from 'next-intl/server';
import { SkeletonDetailTabs } from '@/components/ui/skeleton';

/**
 * ERP journal loading skeleton (Inflect Business P15.3b). Two tabs, as the
 * journal page renders.
 */
export default async function ErpJournalLoading() {
    const t = await getTranslations('modules');
    return (
        <div role="status" aria-live="polite" aria-busy="true" aria-label={t('erp.journal.loadingAria')} className="space-y-section animate-fadeIn">
            <SkeletonDetailTabs tabCount={2} />
        </div>
    );
}
