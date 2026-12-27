'use client';

/**
 * How the file is written (Infleqt Audit 6b): the currency, VAT, the decimals,
 * the dates and what each movement does. Only what this file leaves open is
 * asked, and what a check found further down. A guess the file speaks against is
 * said beside the answer.
 */
import { Checkbox } from '@/components/ui/checkbox';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { FormSection } from '@/components/ui/form-section';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Input } from '@/components/ui/input';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import type { DatasetPreview } from '@/app-layer/usecases/audit-dataset-import';
import { DATASET_CURRENCIES } from '@/lib/audit-datasets/currencies';
import {
    asksDaysConfirmed,
    asksDecimals,
    asksMoney,
    asksOutWritten,
    asksSignedAmounts,
    asksTotals,
    asksVatBasis,
    dayFormatsOf,
    daysOfTwoKinds,
    headersThatDiffer,
    outSigns,
    returnSigns,
    type ImportDraft,
    type VatBasis,
} from '@/lib/audit-datasets/import-draft';
import { MOVEMENT_FLOWS } from '@/lib/audit-datasets/kinds';
import type { MappedField, MovementFlow } from '@/lib/audit-datasets/reading';
import type { Signs } from '@/lib/audit-datasets/sample-reading';
import { DAY_FORMATS, parseDecimal, type DayFormat, type DecimalStyle } from '@/lib/tabular/values';

import { useDatasetWords, wholeChoice } from '../_components/dataset-ui';

const DATES_KEY = { 'dd.mm.yyyy': 'dmyDots', 'yyyy-mm-dd': 'ymd', 'dd/mm/yyyy': 'dmySlash', 'mm/dd/yyyy': 'mdySlash' } as const satisfies Record<DayFormat, string>;
const CURRENCIES: ComboboxOption[] = DATASET_CURRENCIES.map((code) => ({ value: code, label: code }));

function Choice<T extends string>({ id, label, value, choices, hint, warning, onChoose }: { id: string; label: string; value: T | null; choices: readonly { value: T; label: string }[]; hint?: string; warning?: string; onChoose: (value: T) => void }) {
    return (
        <FormField label={label} description={warning ? <span className="text-content-warning wrap-anywhere">{warning}</span> : hint} required>
            <RadioGroup id={id} aria-label={label} value={value ?? ''} onValueChange={(next) => onChoose(next as T)} className="space-y-compact">
                {choices.map((choice) => (
                    <label key={choice.value} className="flex cursor-pointer items-start gap-compact text-sm" htmlFor={`${id}-${choice.value}`}>
                        <RadioGroupItem value={choice.value} id={`${id}-${choice.value}`} />
                        <span className="text-content-default">{choice.label}</span>
                    </label>
                ))}
            </RadioGroup>
        </FormField>
    );
}

export function ReadingSection({ draft, preview, again, onChange }: { draft: ImportDraft; preview: DatasetPreview; again: boolean; onChange: (change: Partial<ImportDraft>) => void }) {
    const { t, decimal, field: fieldName } = useDatasetWords();
    const formats = dayFormatsOf(draft, preview);
    const moves = draft.kind === 'STOCK_MOVEMENTS';
    const headerOf = (field: MappedField) => draft.mapping[field]?.header ?? '';
    const against = headersThatDiffer(draft);
    const says = (fields: MappedField[], key: 'new.headerCurrency' | 'new.headerVat') => (fields.length > 0 ? t(key, { columns: fields.map((field) => `“${headerOf(field)}”`).join(', ') }) : undefined);
    const currencyAgainst = says(against.currency, 'new.headerCurrency');
    const mixed = ({ negative, positive }: Signs) => (negative > 0 && positive > 0 ? t('new.signsMixed', { negative, positive }) : undefined);
    const readAs = (example: string, style: DecimalStyle) => {
        const read = parseDecimal(example, { style, extraDecimals: 'round' });
        const separator = style === 'comma' ? ',' : '.';
        return read.ok ? t(example.includes(separator) ? 'new.decimalsPart' : 'new.decimalsThousands', { value: decimal(read.value) }) : t(`new.decimalsOf.${style}`);
    };
    const twoKinds = daysOfTwoKinds(draft, preview);
    const line = (text: string) => (/^\d{1,9}$/.test(text) && Number(text) > 0 ? Number(text) : null);

    return (
        <FormSection title={t('new.readSection')} data-testid="client-data-reading-section">
            {moves && draft.flowBy === 'TYPE' && (
                <div className="space-y-default" id="client-data-types">
                    <div>
                        <p className="text-sm font-medium text-content-emphasis">{t('new.types')}</p>
                        <p className="text-xs text-content-muted">{draft.mapping.movementType ? t('new.typesHint') : t('new.typesNone')}</p>
                    </div>
                    <ul className="space-y-compact">
                        {draft.types.map(({ type, flow }, i) => (
                            <li key={type}>
                                <FormField label={<span className="wrap-anywhere">{type}</span>} className="max-w-xl">
                                    <Combobox
                                        id={`client-data-type-${i}`}
                                        options={MOVEMENT_FLOWS.map((value) => ({ value, label: t(`flowName.${value}`) }))}
                                        selected={flow ? { value: flow, label: t(`flowName.${flow}`) } : null}
                                        setSelected={(option) => option && onChange({ types: draft.types.map((known, at) => (at === i ? { type, flow: option.value as MovementFlow } : known)) })}
                                        placeholder={t('new.typePlaceholder')}
                                        hideSearch
                                        matchTriggerWidth
                                        forceDropdown
                                        {...wholeChoice(type, flow && t(`flowName.${flow}`))}
                                        caret
                                    />
                                </FormField>
                            </li>
                        ))}
                    </ul>
                </div>
            )}
            <div className="grid grid-cols-1 gap-default md:grid-cols-2">
                {asksOutWritten(draft) && (
                    <Choice
                        id="client-data-out-written"
                        label={t('new.outWritten')}
                        hint={mixed(outSigns(draft, preview))}
                        value={draft.outWritten}
                        choices={(['POSITIVE', 'NEGATIVE'] as const).map((value) => ({ value, label: t(`new.outWrittenOf.${value}`) }))}
                        onChoose={(outWritten) => onChange({ outWritten })}
                    />
                )}
                {asksSignedAmounts(draft) && (
                    <Choice
                        id="client-data-signed"
                        label={t('new.signed')}
                        hint={mixed(returnSigns(draft, preview))}
                        value={draft.signedAmounts}
                        choices={(['SIGNED', 'POSITIVE'] as const).map((value) => ({ value, label: t(`new.signedOf.${value}`) }))}
                        onChoose={(signedAmounts) => onChange({ signedAmounts })}
                    />
                )}
                {asksMoney(draft) && (
                    <FormField label={t('new.currency')} description={currencyAgainst ? <span className="text-content-warning wrap-anywhere">{currencyAgainst}</span> : t('new.currencyHint')} required>
                        <Combobox
                            id="client-data-currency"
                            options={CURRENCIES}
                            selected={CURRENCIES.find(({ value }) => value === draft.currency) ?? null}
                            setSelected={(option) => onChange({ currency: option?.value ?? null })}
                            placeholder={t('new.currencyPlaceholder')}
                            searchPlaceholder={t('new.currencySearch')}
                            emptyState={t('new.currencyNone')}
                            matchTriggerWidth
                            forceDropdown
                            {...wholeChoice(t('new.currency'), draft.currency)}
                            caret
                        />
                    </FormField>
                )}
                {asksVatBasis(draft) && (
                    <Choice<VatBasis>
                        id="client-data-vat"
                        label={t('new.vat')}
                        warning={says(against.vatBasis, 'new.headerVat')}
                        value={draft.vatBasis}
                        choices={(['EXCLUDED', 'INCLUDED'] as const).map((value) => ({ value, label: t(`new.vatOf.${value}`) }))}
                        onChoose={(vatBasis) => onChange({ vatBasis })}
                    />
                )}
                {asksDecimals(draft, preview).map(({ field, example }) => (
                    <Choice<DecimalStyle>
                        key={field}
                        id={`client-data-decimals-${field}`}
                        label={t('new.decimals', { field: fieldName(field, draft.kind), example })}
                        hint={t('new.decimalsHint')}
                        value={draft.decimalStyles[field] ?? null}
                        choices={(['comma', 'point'] as const).map((value) => ({ value, label: readAs(example, value) }))}
                        onChoose={(style) => onChange({ decimalStyles: { ...draft.decimalStyles, [field]: style } })}
                    />
                ))}
                {(formats.length > 1 || (again && formats.length > 0)) && (
                    <Choice<DayFormat>
                        id="client-data-dates"
                        label={t('new.dates')}
                        hint={formats.length > 1 ? t('new.datesHint') : undefined}
                        value={draft.dayFormat}
                        choices={(again ? DAY_FORMATS : formats).map((value) => ({ value, label: t(`new.datesOf.${DATES_KEY[value]}`) }))}
                        onChoose={(dayFormat) => onChange({ dayFormat })}
                    />
                )}
            </div>
            {(twoKinds.length > 0 || asksDaysConfirmed(draft, preview)) && (
                <InlineNotice variant="warning" id="client-data-two-kinds-of-days">
                    {twoKinds.map(({ field, header, ownDays, texts }) => (
                        <p key={field} className="wrap-anywhere">{t('new.daysMixed', { column: header, own: ownDays, texts })}</p>
                    ))}
                    {asksDaysConfirmed(draft, preview) && (
                        <>
                            <p>{t('new.daysSwapped')}</p>
                            <label className="mt-tight flex items-start gap-compact text-sm text-content-default" htmlFor="client-data-days-confirmed">
                                <Checkbox id="client-data-days-confirmed" className="mt-0.5" checked={draft.daysConfirmed} onCheckedChange={(on) => onChange({ daysConfirmed: on === true })} />
                                <span>{t('new.daysConfirm')}</span>
                            </label>
                        </>
                    )}
                </InlineNotice>
            )}
            <div className="space-y-tight">
                <div className="grid grid-cols-1 gap-default sm:grid-cols-2">
                    <FormField label={t('new.firstLine')}>
                        <Input id="client-data-first-line" inputMode="numeric" autoComplete="off" value={draft.firstDataLine ?? ''} onChange={(e) => onChange({ firstDataLine: line(e.target.value) })} />
                    </FormField>
                    <FormField label={t('new.lastLine')}>
                        <Input id="client-data-last-line" inputMode="numeric" autoComplete="off" value={draft.lastDataLine ?? ''} onChange={(e) => onChange({ lastDataLine: line(e.target.value) })} />
                    </FormField>
                </div>
                <p className="text-xs text-content-muted">{t('new.linesHint')}</p>
                {asksTotals(draft, preview) && (
                    <label className="flex items-start gap-compact text-sm text-content-default" htmlFor="client-data-totals">
                        <Checkbox id="client-data-totals" className="mt-0.5" checked={draft.totalsAreItems} onCheckedChange={(on) => onChange({ totalsAreItems: on === true })} />
                        <span>
                            {t('new.totalsAreItems')}
                            <span className="block text-xs text-content-muted">{t('new.totalsAreItemsHint')}</span>
                        </span>
                    </label>
                )}
            </div>
            {again && moves && draft.flowBy === 'TYPE' && draft.types.some(({ flow }) => flow === null) && (
                <InlineNotice variant="info" id="client-data-new-types">
                    {t('new.earlierList')}
                </InlineNotice>
            )}
        </FormSection>
    );
}
