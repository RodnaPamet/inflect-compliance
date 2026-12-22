import { getTranslations } from 'next-intl/server';
import { SkeletonDetailTabs } from '@/components/ui/skeleton';

/**
 * ERP account ledger loading skeleton (Inflect Business P15.3b). One body,
 * as the account ledger renders.
 */
export default async function ErpAccountLedgerLoading() {
    const t = await getTranslations('modules');
    return (
        <div role="status" aria-live="polite" aria-busy="true" aria-label={t('erp.accountLedger.loadingAria')} className="space-y-section animate-fadeIn">
            <SkeletonDetailTabs tabCount={1} />
        </div>
    );
}
