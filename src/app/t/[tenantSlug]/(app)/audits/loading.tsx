import { getTranslations } from 'next-intl/server';
import {
    SkeletonPageHeader,
    SkeletonFilterToolbar,
    SkeletonDataTable,
} from '@/components/ui/skeleton';

/**
 * Audits loading skeleton — the list page's own shape: header, filter
 * toolbar, then the audits table.
 */
export default async function AuditsLoading() {
    const t = await getTranslations('audits');
    return (
        <div role="status" aria-live="polite" className="space-y-section animate-fadeIn" aria-busy="true" aria-label={t('loadingAria')}>
            <SkeletonPageHeader />
            <SkeletonFilterToolbar />
            <SkeletonDataTable rows={8} cols={7} />
        </div>
    );
}
