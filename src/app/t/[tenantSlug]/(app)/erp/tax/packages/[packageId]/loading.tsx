import { getTranslations } from 'next-intl/server';
import { SkeletonDetailTabs } from '@/components/ui/skeleton';

/** VAT and VIES return loading skeleton (Inflect Business P17): five tabs, as the page renders. */
export default async function ErpTaxPackageLoading() {
    const t = await getTranslations('modules');
    return (
        <div role="status" aria-live="polite" aria-busy="true" aria-label={t('erp.taxPackage.loadingAria')} className="space-y-section animate-fadeIn">
            <SkeletonDetailTabs tabCount={5} />
        </div>
    );
}
