import { getTranslations } from 'next-intl/server';

import { SkeletonDataTable, SkeletonPageHeader } from '@/components/ui/skeleton';

/** The company papers list while it is read: header and a five-column table. */
export default async function CompanyPapersLoading() {
    const t = await getTranslations('companyPapers');
    return (
        <div role="status" aria-live="polite" className="space-y-section animate-fadeIn" aria-busy="true" aria-label={t('loadingAria')}>
            <SkeletonPageHeader />
            <SkeletonDataTable rows={10} cols={5} />
        </div>
    );
}
