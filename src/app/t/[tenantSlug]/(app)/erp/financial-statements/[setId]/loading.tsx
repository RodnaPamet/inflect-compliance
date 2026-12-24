import { getTranslations } from 'next-intl/server';
import { SkeletonDetailTabs } from '@/components/ui/skeleton';

/** Financial statements loading skeleton (Inflect Business P18.3): five tabs, as the page renders. */
export default async function ErpStatementSetLoading() {
    const t = await getTranslations('modules');
    return (
        <div role="status" aria-live="polite" aria-busy="true" aria-label={t('erp.financialStatements.set.loadingAria')} className="space-y-section animate-fadeIn">
            <SkeletonDetailTabs tabCount={5} />
        </div>
    );
}
