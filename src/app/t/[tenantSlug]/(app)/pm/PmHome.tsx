'use client';

/**
 * The PM module's home (Islestone; module map, F1): its name and what it is
 * for. Nothing of the module's data exists yet; A3 brings My Work here.
 */
import { useTranslations } from 'next-intl';
import { DashboardLayout } from '@/components/layout/DashboardLayout';
import { SendFeedback } from '@/components/pm/feedback/SendFeedback';

export function PmHome({ feedbackHref }: { /** The form "Send feedback" opens (9.1), when the deployment names one. */ feedbackHref?: string }) {
    const t = useTranslations('modules');
    return (
        <DashboardLayout
            data-testid="pm-home"
            header={{
                title: t('pm.home.title'),
                description: t('pm.home.description'),
                actions: feedbackHref ? <SendFeedback href={feedbackHref} /> : undefined,
            }}
        >
            <p className="text-sm text-content-muted" id="pm-home-empty">
                {t('pm.home.empty')}
            </p>
        </DashboardLayout>
    );
}
