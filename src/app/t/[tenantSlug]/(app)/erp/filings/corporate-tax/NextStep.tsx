'use client';

/** What a person does next with the year, in one sentence, and how final its figures are (Inflect Business P19). */
import { useTranslations } from 'next-intl';
import { InlineNotice, type InlineNoticeVariant } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import { citComputed, type CitStep } from '@/lib/erp/cit/cit-ui';
import { useFilingPeriod } from '../use-filing-words';
import type { CitPageProps } from './CorporateTaxClient';

const TONE: Readonly<Record<CitStep, InlineNoticeVariant>> = {
    NO_RULES: 'warning', MONTHS: 'warning', FACTS: 'warning', BLOCKERS: 'warning', BOOK: 'info', LOCK: 'info', PREPARE: 'success',
};

export function NextStep({ data, step, year, canManage }: CitPageProps & { step: CitStep }) {
    const t = useTranslations('modules.erp.corporateTax');
    const period = useFilingPeriod();
    const basis = citComputed(data)?.basis ?? null;
    const months = step === 'MONTHS' && data.reading.months.length > 0 ? ` ${t('missingMonths', { months: data.reading.months.map((m) => period(m, true)).join(', ') })}` : '';
    const blockers = citComputed(data)?.findings.filter((f) => f.severity === 'BLOCKER').length ?? 0;
    return (
        <InlineNotice
            variant={TONE[step]}
            id="erp-cit-next"
            title={
                <span className="flex flex-wrap items-center gap-compact">
                    <span>{t(`step.${step}`, { year, count: blockers })}</span>
                    {basis && <StatusBadge variant={basis === 'LOCKED' ? 'success' : 'warning'} className="whitespace-normal">{t(`basis.${basis}`)}</StatusBadge>}
                </span>
            }
        >
            {t(`stepDesc.${step}`)}
            {months}
            {!canManage && step !== 'NO_RULES' && step !== 'BLOCKERS' && ` ${t('stepReadOnly')}`}
        </InlineNotice>
    );
}
