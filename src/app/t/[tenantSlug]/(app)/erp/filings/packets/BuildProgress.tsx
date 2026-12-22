'use client';

/** A packet being prepared (Inflect Business P19): that it moves, how many steps are behind it, and that it may be left. */
import { useTranslations } from 'next-intl';
import { ProgressBar } from '@/components/ui/progress-bar';

export function BuildProgress({ steps }: { steps: number }) {
    const t = useTranslations('modules');
    return (
        <div className="space-y-tight" role="status" data-testid="packet-progress">
            <ProgressBar indeterminate size="sm" aria-label={t('erp.filings.build.label')} />
            <p className="text-sm text-content-muted">{t('erp.filings.build.steps', { count: steps })}</p>
        </div>
    );
}
