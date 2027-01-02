'use client';

/** The taxes on expenses of the year (чл. 204 ЗКПО; Inflect Business P35.2): what was spent, what it was reduced by, and the tax of each kind. */
import { useLocale, useTranslations } from 'next-intl';
import { InlineEmptyState } from '@/components/ui/inline-empty-state';
import { ShadedRow } from '@/components/ui/shaded-row';
import type { CitExpenseTaxes } from '@/lib/erp/cit/contract';
import { CIT_EXPENSE_KINDS } from '@/lib/erp/cit/expense-tax';
import { Fact, Section } from './fields';

export function ExpenseTaxes({ taxes, money }: { taxes: CitExpenseTaxes | null; money: (minor: string) => string }) {
    const t = useTranslations('modules.erp.corporateTax');
    const locale = useLocale();
    if (!taxes) return null;
    return (
        <Section id="erp-cit-expense-taxes" title={t('expenseTax.title')} description={t('expenseTax.desc')}>
            {taxes.lines.length === 0 ? (
                <InlineEmptyState title={t('expenseTax.noTaxes')} description={t('expenseTax.noTaxesHint')} />
            ) : (
                <>
                    <ul className="space-y-compact">
                        {taxes.lines.map((l) => {
                            const kind = CIT_EXPENSE_KINDS.find((k) => k === l.kind);
                            return (
                                <ShadedRow as="li" key={l.kind} className="space-y-compact text-sm" data-testid={`erp-cit-expense-tax-${l.kind}`}>
                                    <p className="font-medium text-content-emphasis">{kind ? t(`expenseKind.${kind}`) : l.kind}</p>
                                    <dl className="grid grid-cols-2 gap-compact md:grid-cols-4">
                                        <Fact label={t('expenseTax.spent')} value={money(l.spentMinor)} />
                                        <Fact label={t('expenseTax.less')} value={money(l.lessMinor)} />
                                        <Fact label={t('expenseTax.base')} value={money(l.baseMinor)} />
                                        <Fact label={t('expenseTax.tax', { rate: new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(l.rateBp / 100) })} value={money(l.taxMinor)} />
                                    </dl>
                                </ShadedRow>
                            );
                        })}
                    </ul>
                    <dl>
                        <Fact label={t('expenseTax.total')} value={money(taxes.totalMinor)} />
                    </dl>
                </>
            )}
        </Section>
    );
}
