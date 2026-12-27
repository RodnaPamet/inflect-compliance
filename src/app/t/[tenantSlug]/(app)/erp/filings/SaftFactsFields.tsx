'use client';

/**
 * The facts the SAF-T rules ask for (Inflect Business P19): the company's size
 * at the end of each year a group is decided by, and turnover only where a
 * group has a threshold for it. A year left out is asked for, never assumed.
 */
import { useTranslations } from 'next-intl';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { ShadedRow } from '@/components/ui/shaded-row';
import { asksTurnover, isFactAmount, isFoundedYear, type SaftDraft, type SaftYearDraft } from '@/lib/erp/filing/scope-form';
import { ERP_COMPANY_SIZES, ERP_SAFT_EXEMPT_KINDS } from '@/lib/erp/filing/scope-rules';
import { ChoiceField, DayField } from '../tax/fields';

export function SaftFactsFields({ id, draft, onChange }: { id: string; draft: SaftDraft; onChange: (draft: SaftDraft) => void }) {
    const t = useTranslations('modules');
    const setYear = (year: number, change: Partial<SaftYearDraft>) =>
        onChange({ ...draft, years: draft.years.map((y) => (y.year === year ? { ...y, ...change } : y)) });
    return (
        <>
            <div className="grid grid-cols-1 gap-default md:grid-cols-2">
                <ChoiceField
                    id={`${id}-vat`}
                    label={t('erp.filings.facts.vatRegistered')}
                    options={(['yes', 'no'] as const).map((v) => ({ value: v, label: t(`erp.filings.facts.${v}`) }))}
                    value={draft.vatRegistered}
                    onChange={(v) => onChange({ ...draft, vatRegistered: v as SaftDraft['vatRegistered'] })}
                />
                <FormField
                    label={t('erp.filings.facts.foundedYear')}
                    description={t('erp.filings.facts.foundedYearHint')}
                    error={isFoundedYear(draft.foundedYear) ? undefined : t('erp.filings.facts.foundedYearWrong')}
                >
                    <Input id={`${id}-founded`} value={draft.foundedYear} onChange={(e) => onChange({ ...draft, foundedYear: e.target.value })} inputMode="numeric" maxLength={4} autoComplete="off" />
                </FormField>
            </div>
            {draft.years.map((y) => (
                <ShadedRow key={y.year} className="space-y-compact">
                    <ChoiceField
                        id={`${id}-size-${y.year}`}
                        label={t('erp.filings.facts.sizeAt', { year: String(y.year) })}
                        options={ERP_COMPANY_SIZES.map((s) => ({ value: s, label: t(`erp.filings.facts.size.${s}`) }))}
                        value={y.size}
                        onChange={(size) => setYear(y.year, { size: size as SaftYearDraft['size'] })}
                        required={false}
                    />
                    {asksTurnover(y) && (
                        <div className="grid grid-cols-1 gap-default md:grid-cols-2">
                            {(['netSales', 'napReceipts'] as const).map((key) => (
                                <FormField
                                    key={key}
                                    label={t(`erp.filings.facts.${key}`)}
                                    description={t(`erp.filings.facts.${key}Hint`)}
                                    error={isFactAmount(y[key]) ? undefined : t('erp.filings.facts.amountWrong')}
                                >
                                    <Input id={`${id}-${key}-${y.year}`} value={y[key]} onChange={(e) => setYear(y.year, { [key]: e.target.value })} inputMode="decimal" maxLength={20} autoComplete="off" />
                                </FormField>
                            ))}
                        </div>
                    )}
                </ShadedRow>
            ))}
            <div className="grid grid-cols-1 gap-default md:grid-cols-2">
                <ChoiceField
                    id={`${id}-exempt`}
                    label={t('erp.filings.facts.exemptKind')}
                    description={t('erp.filings.facts.exemptKindHint')}
                    options={ERP_SAFT_EXEMPT_KINDS.map((k) => ({ value: k, label: t(`erp.filings.facts.exempt.${k}`) }))}
                    value={draft.exemptKind}
                    onChange={(k) => onChange({ ...draft, exemptKind: k as SaftDraft['exemptKind'] })}
                    required={false}
                />
                <DayField
                    id={`${id}-left`}
                    label={t('erp.filings.facts.leftScopeOn')}
                    description={t('erp.filings.facts.leftScopeOnHint')}
                    value={draft.leftScopeOn}
                    onChange={(leftScopeOn) => onChange({ ...draft, leftScopeOn })}
                    required={false}
                />
            </div>
        </>
    );
}
