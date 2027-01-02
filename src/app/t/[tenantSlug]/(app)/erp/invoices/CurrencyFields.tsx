'use client';

/**
 * The currency of an invoice and, for one in neither euro nor lev, what one
 * euro was in it. The European Central Bank's rate is only offered: a person
 * takes it or types another, and the document prints its VAT in euro by it.
 */
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { INVOICE_CURRENCIES, NO_RATE, type RateDraft } from '@/lib/erp/invoices-ui';
import { needsEurRate } from '@/lib/erp/pricing';
import { RateProposal } from '../_shared/RateProposal';
import { SelectField } from '../_shared/SelectField';
import { useErpT } from '../_shared/use-erp-ui';
import { DayField } from '../tax/fields';
import { WithProblem } from './form-parts';

const CHOICES = INVOICE_CURRENCIES.map((c) => ({ value: c, label: c }));

export function CurrencyFields({ id, currency, onCurrency, rate, onRate, taxPointDay, problemAt }: {
    id: string;
    currency: string;
    /** Left out where the sale itself says its currency. */
    onCurrency?: (next: string) => void;
    rate: RateDraft;
    onRate: (next: RateDraft) => void;
    taxPointDay: string;
    problemAt: (field: string) => string | null;
}) {
    const t = useErpT();
    const foreign = needsEurRate(currency);
    if (!onCurrency && !foreign) return null;
    return (
        <div className="grid grid-cols-1 gap-default md:grid-cols-3">
            {onCurrency && (
                <SelectField
                    id={`${id}-currency`}
                    label={t('erp.bills.field.currency')}
                    options={CHOICES}
                    value={currency}
                    onChange={(next) => {
                        if (!next || next === currency) return;
                        onCurrency(next);
                        onRate(NO_RATE);
                    }}
                    required
                    search
                />
            )}
            {foreign && (
                <>
                    <WithProblem problem={problemAt('eurRate')}>
                        <FormField label={t('erp.bills.field.eurRate', { currency })} required hint={t('erp.invoices.form.rateHint')}>
                            <Input
                                id={`${id}-eurRate`}
                                inputMode="decimal"
                                maxLength={20}
                                value={rate.eurRate}
                                onChange={(e) => onRate({ ...rate, eurRate: e.target.value, eurRateSource: 'TYPED' })}
                            />
                        </FormField>
                    </WithProblem>
                    <WithProblem problem={problemAt('eurRateDay')}>
                        <DayField
                            id={`${id}-eurRateDay`}
                            label={t('erp.bills.field.eurRateDay')}
                            value={rate.eurRateDay}
                            onChange={(eurRateDay) => onRate({ ...rate, eurRateDay, eurRateSource: 'TYPED' })}
                        />
                    </WithProblem>
                    <RateProposal
                        id={`${id}-rate`}
                        currency={currency}
                        day={taxPointDay}
                        taken={rate.eurRateSource === 'ECB'}
                        onTake={(ecb) => onRate({ eurRate: ecb.unitsPerEuro, eurRateDay: ecb.rateDay, eurRateSource: 'ECB' })}
                    />
                </>
            )}
        </div>
    );
}
