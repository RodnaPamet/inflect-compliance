'use client';

/**
 * The PM module's home (Islestone; module map, F1): its name and what it is
 * for. Nothing of the module's data exists yet; A3 brings My Work here.
 */
import { useTranslations } from 'next-intl';
import { DashboardLayout } from '@/components/layout/DashboardLayout';

export function PmHome() {
    const t = useTranslations('modules');
    return (
        <DashboardLayout
            data-testid="pm-home"
            header={{
                title: t('pm.home.title'),
                description: t('pm.home.description'),
            }}
        >
            <p className="text-sm text-content-muted" id="pm-home-empty">
                {t('pm.home.empty')}
            </p>
        </DashboardLayout>
    );
}
