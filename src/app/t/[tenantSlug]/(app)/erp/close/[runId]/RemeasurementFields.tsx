'use client';

/**
 * What a remeasurement asks a person for (Inflect Business P18): the closing
 * rate of each open currency and the accounts the differences go to. The
 * server computes the entry; nothing is estimated here.
 */
import { useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { CLOSE_BALANCE_KINDS, closeAmountInput, type CloseBalanceKind } from '@/lib/erp/close/close-ui';
import { isRateText } from '@/lib/erp/ledger';
import { ChoiceField } from '../fields';
import { accountOption, type CloseAccount } from './use-close-accounts';

const VALUATION_FIELD = { RECEIVABLE: 'receivable', PAYABLE: 'payable', BANK: 'bank' } as const;

export interface RemeasurementForm {
    rates: Readonly<Record<string, string>>;
    valuation: Readonly<Partial<Record<CloseBalanceKind, string>>>;
    gain: string;
    loss: string;
}
export const blankRemeasurement = (currencies: readonly string[]): RemeasurementForm => ({
    rates: Object.fromEntries(currencies.map((c) => [c, ''])),
    valuation: {},
    gain: '',
    loss: '',
});

/** A rate as either reader writes it: "1,95583" is "1.95583". */
const rateText = (text: string) => closeAmountInput(text);

/** Ready once every rate reads, both difference accounts are named, and each balance known to be open has its account. */
export function remeasurementReady(form: RemeasurementForm, kinds: readonly CloseBalanceKind[]): boolean {
    const rates = Object.values(form.rates);
    return rates.length > 0 && rates.every((r) => isRateText(rateText(r))) && Boolean(form.gain && form.loss) && kinds.every((k) => form.valuation[k]);
}

export function remeasurementBody(form: RemeasurementForm) {
    return {
        rates: Object.entries(form.rates).map(([currency, rate]) => ({ currency, rate: rateText(rate) })),
        valuation: Object.fromEntries(CLOSE_BALANCE_KINDS.flatMap((k) => (form.valuation[k] ? [[VALUATION_FIELD[k], form.valuation[k]]] : []))),
        gain: form.gain,
        loss: form.loss,
    };
}

export function RemeasurementFields({
    currency,
    kinds,
    accounts,
    form,
    onChange,
}: {
    /** The book's currency for the month. */
    currency: string;
    /** The kinds of balance known to be open; none when the reading names none. */
    kinds: readonly CloseBalanceKind[];
    accounts: readonly CloseAccount[];
    form: RemeasurementForm;
    onChange: (form: RemeasurementForm) => void;
}) {
    const t = useTranslations('modules');
    const [added, setAdded] = useState('');
    const balance = useMemo(() => accounts.filter((a) => a.statementLine?.startsWith('BS.')).map(accountOption), [accounts]);
    const result = useMemo(() => accounts.filter((a) => a.statementLine?.startsWith('PL.')).map(accountOption), [accounts]);
    const code = added.trim().toUpperCase();
    const mayAdd = /^[A-Z]{3}$/.test(code) && code !== currency && form.rates[code] === undefined;
    return (
        <div className="space-y-default" id="erp-close-remeasurement">
            <p className="text-sm text-content-muted">{t('erp.close.remeasure.intro', { currency })}</p>
            {Object.entries(form.rates).map(([foreign, rate]) => (
                <FormField key={foreign} label={t('erp.close.remeasure.rate', { currency, foreign })} description={t('erp.close.remeasure.rateHint')} required>
                    <Input
                        id={`erp-close-rate-${foreign}`}
                        inputMode="decimal"
                        value={rate}
                        onChange={(e) => onChange({ ...form, rates: { ...form.rates, [foreign]: e.target.value } })}
                    />
                </FormField>
            ))}
            <div className="flex flex-wrap items-end gap-compact">
                <div className="min-w-0 flex-1">
                    <FormField label={t('erp.close.remeasure.addCurrency')} description={t('erp.close.remeasure.addCurrencyHint')}>
                        <Input id="erp-close-rate-new" value={added} maxLength={3} onChange={(e) => setAdded(e.target.value)} />
                    </FormField>
                </div>
                <Button
                    variant="secondary"
                    id="erp-close-rate-add"
                    disabled={!mayAdd}
                    onClick={() => {
                        onChange({ ...form, rates: { ...form.rates, [code]: '' } });
                        setAdded('');
                    }}
                >
                    {t('erp.close.remeasure.add')}
                </Button>
            </div>
            {(kinds.length > 0 ? kinds : CLOSE_BALANCE_KINDS).map((kind) => (
                <ChoiceField
                    key={kind}
                    id={`erp-close-valuation-${kind}`}
                    search
                    required={kinds.length > 0}
                    label={t(`erp.close.remeasure.valuation.${kind}`)}
                    description={t('erp.close.remeasure.valuationHint')}
                    options={balance}
                    value={form.valuation[kind] ?? ''}
                    onChange={(value) => onChange({ ...form, valuation: { ...form.valuation, [kind]: value || undefined } })}
                />
            ))}
            {(['gain', 'loss'] as const).map((field) => (
                <ChoiceField
                    key={field}
                    id={`erp-close-fx-${field}`}
                    search
                    label={t(`erp.close.remeasure.${field}`)}
                    options={result}
                    value={form[field]}
                    onChange={(value) => onChange({ ...form, [field]: value })}
                />
            ))}
        </div>
    );
}
