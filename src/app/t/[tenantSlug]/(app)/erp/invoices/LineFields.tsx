'use client';

/** One line of an invoice or a note: what was sold, how much of it, at what price, and the VAT on it. */
import { useMemo } from 'react';
import { useLocale } from 'next-intl';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { ShadedRow } from '@/components/ui/shaded-row';
import { Heading } from '@/components/ui/typography';
import { ERP_GROUND_TEXT } from '@/lib/erp/ground-text';
import {
    groundChoices, invoiceMoney, lineAmount, percentShown, vatOf, type InvoiceLineDraft, type VatContext, type VatRateText,
} from '@/lib/erp/invoices-ui';
import { useErpT } from '../_shared/use-erp-ui';
import { ChoiceField } from '../tax/fields';
import { WithProblem } from './form-parts';

const RATES: readonly VatRateText[] = ['2000', '900', '0'];

export function LineFields({ id, line, lineNo, vat, currency, problemAt, onChange, onRemove }: {
    /** The form's own id; the fields are `<id>-line-<n>-<field>`. */
    id: string;
    line: InvoiceLineDraft;
    lineNo: number;
    vat: VatContext;
    currency: string;
    problemAt: (field: string, line?: number) => string | null;
    onChange: (patch: Partial<InvoiceLineDraft>) => void;
    /** Absent for the only line: a document has at least one. */
    onRemove?: () => void;
}) {
    const t = useErpT();
    const locale = useLocale();
    const field = `${id}-line-${lineNo}`;
    const { rate, ground } = vatOf(line, vat);
    const amount = lineAmount(line);
    const language = locale.startsWith('bg') ? 'bg' : 'en';
    const rates = useMemo(
        () => RATES.map((r) => ({ value: r, label: r === '0' ? t('erp.invoices.form.noVat') : t('erp.invoices.form.rate', { rate: percentShown(Number(r), locale) }) })),
        [locale, t],
    );
    const grounds = useMemo(
        () => groundChoices(vat.customer).map((g) => ({ value: g, label: ERP_GROUND_TEXT[g][language] })),
        [language, vat.customer],
    );
    const problem = (name: string) => problemAt(name, lineNo) ?? undefined;
    return (
        <ShadedRow as="li" className="space-y-compact">
            <div className="flex flex-wrap items-center justify-between gap-compact">
                <Heading level={3}>{t('erp.invoices.form.lineHeading', { line: lineNo })}</Heading>
                {onRemove && (
                    <Button variant="ghost" size="sm" onClick={onRemove}>
                        {t('erp.invoices.form.removeLine', { line: lineNo })}
                    </Button>
                )}
            </div>
            <FormField label={t('erp.invoices.field.label')} error={problem('label')} required>
                <Input id={`${field}-label`} maxLength={200} autoComplete="off" value={line.label} onChange={(e) => onChange({ label: e.target.value })} />
            </FormField>
            <div className="grid grid-cols-1 gap-compact sm:grid-cols-2 lg:grid-cols-4">
                <FormField label={t('erp.invoices.field.quantity')} error={problem('quantity')} required>
                    <Input
                        id={`${field}-quantity`}
                        inputMode="decimal"
                        autoComplete="off"
                        maxLength={24}
                        value={line.quantity}
                        onChange={(e) => onChange({ quantity: e.target.value })}
                    />
                </FormField>
                <FormField label={t('erp.invoices.field.unit')} error={problem('unit')} required>
                    <Input id={`${field}-unit`} maxLength={20} autoComplete="off" value={line.unit} onChange={(e) => onChange({ unit: e.target.value })} />
                </FormField>
                <FormField label={t('erp.invoices.field.unitPrice')} error={problem('unitPrice')} required>
                    <Input
                        id={`${field}-unitPrice`}
                        inputMode="decimal"
                        autoComplete="off"
                        maxLength={24}
                        value={line.unitPrice}
                        onChange={(e) => onChange({ unitPrice: e.target.value })}
                    />
                </FormField>
                <FormField label={t('erp.invoices.field.discount')} error={problem('discount')}>
                    <Input
                        id={`${field}-discount`}
                        inputMode="decimal"
                        autoComplete="off"
                        maxLength={6}
                        value={line.discount}
                        onChange={(e) => onChange({ discount: e.target.value })}
                    />
                </FormField>
            </div>
            {vat.registered ? (
                <div className="grid grid-cols-1 gap-compact md:grid-cols-2">
                    <ChoiceField
                        id={`${field}-vatRate`}
                        label={t('erp.invoices.field.vatRate')}
                        options={rates}
                        value={rate}
                        onChange={(next) => {
                            const chosen = RATES.find((r) => r === next);
                            if (chosen) onChange({ vatRate: chosen });
                        }}
                    />
                    {rate === '0' && (
                        <WithProblem problem={problem('ground')}>
                            <ChoiceField
                                id={`${field}-ground`}
                                label={t('erp.invoices.field.ground')}
                                description={t('erp.invoices.form.groundDesc')}
                                options={grounds}
                                value={ground ?? ''}
                                onChange={(next) => {
                                    const chosen = groundChoices(vat.customer).find((g) => g === next);
                                    if (chosen) onChange({ vatRate: '0', ground: chosen });
                                }}
                                search
                            />
                        </WithProblem>
                    )}
                </div>
            ) : (
                <p className="text-sm text-content-muted">{ERP_GROUND_TEXT.NOT_REGISTERED[language]}</p>
            )}
            <p className="text-sm text-content-muted" id={`${field}-amount`}>
                {amount === null ? t('erp.invoices.form.lineAmountWaiting') : t('erp.invoices.form.lineAmount', { amount: invoiceMoney(amount, currency, locale) })}
            </p>
        </ShadedRow>
    );
}
