'use client';

/** Which rules the figures follow, and that nobody has confirmed them yet (Inflect Business P19). */
import { useLocale, useTranslations } from 'next-intl';
import type { CitYearWire } from '@/lib/erp/cit/cit-ui';

export function RulesNote({ rules }: { rules: NonNullable<CitYearWire['rules']> }) {
    const t = useTranslations('modules.erp.corporateTax');
    const locale = useLocale();
    const { form } = rules;
    return (
        <div className="space-y-tight text-sm text-content-muted" id="erp-cit-rules">
            <p>
                {form.published ? t('rules.published', { number: form.number, year: String(form.year) }) : t('rules.notPublished', { number: form.number, year: String(form.year), rowsOf: String(form.rowNumbersOf) })}{' '}
                {rules.status === 'NOT_REVIEWED' && t('rules.notReviewed')}
            </p>
            {/* The legal basis is written in the language of the law. */}
            {locale === 'bg' && <p>{rules.basis}</p>}
        </div>
    );
}
