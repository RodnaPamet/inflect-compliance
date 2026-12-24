'use client';

/**
 * Stating one part of the year's facts (Inflect Business P19). The server
 * keeps one statement for the year and replaces it whole, so every part that
 * is not on this form is sent back exactly as it was read, with the version
 * it was read at.
 */
import { useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { citAmountInput, citFactsPath, isCitFigure } from '@/lib/erp/cit/cit-ui';
import {
    CIT_ACTIVITIES,
    CIT_ADVANCE_REGIMES,
    CIT_DONATION_FIELDS,
    CIT_INTEREST_FIELDS,
    CIT_LOSS_ELECTIONS,
    CIT_OVERPAID_USES,
} from '@/lib/erp/cit/contract';
import { CitFormModal } from './CitFormModal';
import type { CitPageProps } from './CorporateTaxClient';
import { factsForm, factsBody, isSignedFact, type FactsForm } from './facts-form';
import { AmountField, CheckLine, ChoiceField } from './fields';
import type { CitFactPart } from './use-cit-dialog';
import { useCitSend } from './use-cit-send';

/** The picker's own value for a choice nobody has made. */
const NONE = 'NOT_STATED';

export function FactsModal({
    part,
    bookId,
    year,
    data,
    currency,
    onClose,
    onDone,
    onStale,
}: CitPageProps & { part: CitFactPart; onClose: () => void; onDone: (message: string) => void; onStale: () => void }) {
    const t = useTranslations('modules.erp.corporateTax');
    const stated = data.facts;
    // The version and figures this form opened with; a later one is another statement.
    const [version] = useState(stated?.version ?? 0);
    const [form, setForm] = useState<FactsForm>(() => factsForm(stated?.facts ?? null));
    const { saving, error, send } = useCitSend(onStale);
    const set = <K extends keyof FactsForm>(key: K, value: FactsForm[K]) => setForm((f) => ({ ...f, [key]: value }));

    const formedWrong = form.nextYear.formedInYear.trim() !== '' && !(/^\d{4}$/.test(form.nextYear.formedInYear.trim()) && Number(form.nextYear.formedInYear) >= 1900 && Number(form.nextYear.formedInYear) <= Number(year));
    const complete = useMemo(() => {
        if (part === 'year') return form.activity !== '' && (form.advancesDetermined.trim() === '' || isCitFigure(form.advancesDetermined));
        if (part === 'donations') return !form.hasDonations || CIT_DONATION_FIELDS.every((f) => isCitFigure(form.donations[f]));
        if (part === 'interest') return !form.hasInterest || CIT_INTEREST_FIELDS.every((f) => isCitFigure(form.interest[f], isSignedFact(f)));
        return !form.hasNextYear || (isCitFigure(form.nextYear.netSales) && isCitFigure(form.nextYear.forecastProfit) && !formedWrong);
    }, [form, formedWrong, part]);

    const submit = async () => {
        const answer = await send(citFactsPath, { bookId, taxYear: Number(year), ...factsBody(form, citAmountInput), expectedVersion: version }, 'PUT');
        if (answer) onDone(t('facts.saved'));
    };
    const optional = <V extends string>(values: readonly V[], label: (v: V) => string) => [{ value: NONE, label: t('facts.notStated') }, ...values.map((v) => ({ value: v, label: label(v) }))];
    const picked = (value: string) => (value === NONE ? '' : value);

    return (
        <CitFormModal
            id="erp-cit-facts-form"
            title={t(`facts.${part}.formTitle`, { year })}
            description={t(`facts.${part}.desc`)}
            confirmLabel={t('facts.save')}
            disabled={!complete}
            saving={saving}
            error={error}
            onClose={onClose}
            onConfirm={() => void submit()}
        >
            {part === 'year' && (
                <>
                    <ChoiceField
                        id="erp-cit-facts-activity"
                        label={t('facts.activity')}
                        description={t('facts.activityHint')}
                        options={CIT_ACTIVITIES.map((v) => ({ value: v, label: t(`activity.${v}`) }))}
                        value={form.activity}
                        onChange={(v) => set('activity', v)}
                    />
                    <ChoiceField
                        id="erp-cit-facts-loss-election"
                        label={t('facts.lossElection')}
                        description={t('facts.lossElectionHint')}
                        options={optional(CIT_LOSS_ELECTIONS, (v) => t(`lossElection.${v}`))}
                        value={form.lossElection || NONE}
                        onChange={(v) => set('lossElection', picked(v))}
                        required={false}
                    />
                    <ChoiceField
                        id="erp-cit-facts-regime"
                        label={t('facts.advanceRegime')}
                        description={t('facts.advanceRegimeHint', { year })}
                        options={optional(CIT_ADVANCE_REGIMES, (v) => t(`advanceRegime.${v}`))}
                        value={form.advanceRegime || NONE}
                        onChange={(v) => set('advanceRegime', picked(v))}
                        required={false}
                    />
                    <AmountField
                        id="erp-cit-facts-determined"
                        label={t('facts.advancesDetermined')}
                        description={t('facts.advancesDeterminedHint')}
                        currency={currency}
                        value={form.advancesDetermined}
                        onChange={(v) => set('advancesDetermined', v)}
                        required={false}
                    />
                    <ChoiceField
                        id="erp-cit-facts-overpaid"
                        label={t('facts.overpaidUse')}
                        description={t('facts.overpaidUseHint')}
                        options={optional(CIT_OVERPAID_USES, (v) => t(`overpaidUse.${v}`))}
                        value={form.overpaidUse || NONE}
                        onChange={(v) => set('overpaidUse', picked(v))}
                        required={false}
                    />
                </>
            )}
            {part === 'donations' && (
                <>
                    <CheckLine id="erp-cit-facts-has-donations" label={t('donation.has')} checked={form.hasDonations} onChange={(v) => set('hasDonations', v)} />
                    {form.hasDonations &&
                        CIT_DONATION_FIELDS.map((f) => (
                            <AmountField key={f} id={`erp-cit-facts-${f}`} label={t(`donation.${f}`)} currency={currency} value={form.donations[f]} onChange={(v) => set('donations', { ...form.donations, [f]: v })} />
                        ))}
                </>
            )}
            {part === 'interest' && (
                <>
                    <CheckLine id="erp-cit-facts-has-interest" label={t('interest.has')} hint={t('interest.hasHint')} checked={form.hasInterest} onChange={(v) => set('hasInterest', v)} />
                    {form.hasInterest &&
                        CIT_INTEREST_FIELDS.map((f) => (
                            <AmountField
                                key={f}
                                id={`erp-cit-facts-${f}`}
                                kind={isSignedFact(f) ? 'signed' : 'figure'}
                                label={t(`interest.${f}`)}
                                description={f === 'scopedExpense' ? t('interest.scopedExpenseHint') : undefined}
                                currency={currency}
                                value={form.interest[f]}
                                onChange={(v) => set('interest', { ...form.interest, [f]: v })}
                            />
                        ))}
                </>
            )}
            {part === 'nextYear' && (
                <>
                    <CheckLine id="erp-cit-facts-has-next" label={t('nextYear.has')} checked={form.hasNextYear} onChange={(v) => set('hasNextYear', v)} />
                    {form.hasNextYear && (
                        <>
                            <AmountField
                                id="erp-cit-facts-net-sales"
                                label={t('nextYear.netSales', { year: String(Number(year) - 1) })}
                                description={t('nextYear.netSalesHint')}
                                currency={currency}
                                value={form.nextYear.netSales}
                                onChange={(v) => set('nextYear', { ...form.nextYear, netSales: v })}
                            />
                            <AmountField
                                id="erp-cit-facts-forecast"
                                label={t('nextYear.forecastProfit', { year: String(Number(year) + 1) })}
                                currency={currency}
                                value={form.nextYear.forecastProfit}
                                onChange={(v) => set('nextYear', { ...form.nextYear, forecastProfit: v })}
                            />
                            <FormField label={t('field.formedInYear')} description={t('nextYear.formedInYearHint')} error={formedWrong ? t('nextYear.badYear', { year }) : undefined}>
                                <Input
                                    id="erp-cit-facts-formed"
                                    inputMode="numeric"
                                    maxLength={4}
                                    value={form.nextYear.formedInYear}
                                    onChange={(e) => set('nextYear', { ...form.nextYear, formedInYear: e.target.value })}
                                />
                            </FormField>
                            <CheckLine
                                id="erp-cit-facts-quarterly"
                                label={t('nextYear.choosesQuarterly')}
                                hint={t('nextYear.choosesQuarterlyHint')}
                                checked={form.nextYear.choosesQuarterly}
                                onChange={(v) => set('nextYear', { ...form.nextYear, choosesQuarterly: v })}
                            />
                        </>
                    )}
                </>
            )}
        </CitFormModal>
    );
}
