import { getTranslations } from 'next-intl/server';

import { SkeletonCard } from '@/components/pm/skeletons';

/**
 * A PM intake form's loading skeleton (Islestone module A8c). Without it the
 * route falls back to the Forms page's. A form, as the page renders.
 */
export default async function PmFormLoading() {
    const t = await getTranslations('modules');
    return (
        <div role="status" aria-live="polite" aria-busy="true" aria-label={t('pm.intake.form.loadingAria')} className="space-y-section animate-fadeIn">
            <SkeletonCard />
        </div>
    );
}
