'use client';

/** The five steps of the year and where each stands (Inflect Business P35), with the next one said in words. */
import { useTranslations } from 'next-intl';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ShadedRow } from '@/components/ui/shaded-row';
import { StatusBadge } from '@/components/ui/status-badge';
import { YEAR_END_STANDING_VARIANT, YEAR_END_STEPS, yearEndNextStep } from '@/lib/erp/year-end/year-end-ui';
import type { YearEndPageProps } from './YearEndClient';

export function StepsStrip({ standings, year }: YearEndPageProps) {
    const t = useTranslations('modules.erp.yearEnd');
    const next = yearEndNextStep(standings);
    return (
        <div className="space-y-default">
            <InlineNotice variant={next ? 'info' : 'success'} id="erp-year-end-next" title={next ? t('next.title', { step: t(`step.${next}`) }) : t('next.allDone', { year })}>
                {next ? t(`next.${next}`) : t('next.allDoneDesc')}
            </InlineNotice>
            <ol className="grid grid-cols-1 gap-compact sm:grid-cols-2 lg:grid-cols-5" id="erp-year-end-steps" aria-label={t('steps')}>
                {YEAR_END_STEPS.map((step, i) => (
                    <ShadedRow as="li" key={step} className="flex items-center justify-between gap-compact text-sm lg:flex-col lg:items-start" data-testid={`erp-year-end-step-${step}`}>
                        <a href={`#erp-year-end-${step}`} className="min-w-0 text-content-emphasis hover:underline">
                            {t('stepNumbered', { number: i + 1, step: t(`step.${step}`) })}
                        </a>
                        <StatusBadge variant={YEAR_END_STANDING_VARIANT[standings[step]]}>{t(`standing.${standings[step]}`)}</StatusBadge>
                    </ShadedRow>
                ))}
            </ol>
        </div>
    );
}
