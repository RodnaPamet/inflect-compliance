'use client';

/** One numbered step of the year with its badge and its action (Inflect Business P35). */
import type { ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { StatusBadge } from '@/components/ui/status-badge';
import { YEAR_END_STANDING_VARIANT, YEAR_END_STEPS, type YearEndStep } from '@/lib/erp/year-end/year-end-ui';
import { Section } from '../financial-statements/fields';
import type { YearEndPageProps } from './YearEndClient';

export function StepSection({ step, standings, action, children }: Pick<YearEndPageProps, 'standings'> & { step: YearEndStep; action?: ReactNode; children: ReactNode }) {
    const t = useTranslations('modules.erp.yearEnd');
    return (
        <Section
            id={`erp-year-end-${step}`}
            title={t('stepNumbered', { number: YEAR_END_STEPS.indexOf(step) + 1, step: t(`step.${step}`) })}
            description={t(`stepDesc.${step}`)}
            action={
                <div className="flex flex-wrap items-center gap-compact">
                    <StatusBadge variant={YEAR_END_STANDING_VARIANT[standings[step]]}>{t(`standing.${standings[step]}`)}</StatusBadge>
                    {action}
                </div>
            }
        >
            {children}
        </Section>
    );
}
