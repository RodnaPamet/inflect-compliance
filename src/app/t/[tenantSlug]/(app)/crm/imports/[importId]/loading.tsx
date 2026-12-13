import { getTranslations } from 'next-intl/server';
import { SkeletonDetailTabs } from '@/components/ui/skeleton';

/**
 * CRM import loading skeleton (Inflect Business P03.3c). Without it the
 * route falls back to the import list's, and a table flashing where an
 * import is about to render reads as the wrong page loading.
 */
export default async function CrmImportLoading() {
    const t = await getTranslations('modules');
    return (
        <div role="status" aria-live="polite" aria-busy="true" aria-label={t('crm.imports.loadingAria')} className="space-y-section animate-fadeIn">
            <SkeletonDetailTabs tabCount={3} />
        </div>
    );
}
