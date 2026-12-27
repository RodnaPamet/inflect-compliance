'use client';

/**
 * How the file is written (Infleqt Audit 6b): the currency, VAT, the decimals,
 * the dates and what each movement does. Only what this file leaves open is
 * asked; after a refused try everything may be, because the rows further down
 * were not like the first ones.
 */
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { FormSection } from '@/components/ui/form-section';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Input } from '@/components/ui/input';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import type { DatasetPreview } from '@/app-layer/usecases/audit-dataset-import';
import { DATASET_CURRENCIES } from '@/lib/audit-datasets/currencies';
import { asksDecimals, asksMoney, asksVatBasis, dayFormatsOf, hasNumbers, type ImportDraft, type VatBasis } from '@/lib/audit-datasets/import-draft';
import { MOVEMENT_FLOWS } from '@/lib/audit-datasets/kinds';
import type { MovementFlow } from '@/lib/audit-datasets/reading';
import { DAY_FORMATS, type DayFormat, type DecimalStyle } from '@/lib/tabular/values';

import { WHOLE_CHOICE } from '../../requests/_components/request-types';
import { useDatasetWords } from '../_components/dataset-ui';

const DATES_KEY = { 'dd.mm.yyyy': 'dmyDots', 'yyyy-mm-dd': 'ymd', 'dd/mm/yyyy': 'dmySlash', 'mm/dd/yyyy': 'mdySlash' } as const satisfies Record<DayFormat, string>;
const CURRENCIES: ComboboxOption[] = DATASET_CURRENCIES.map((code) => ({ value: code, label: code }));

function Choice<T extends string>({ id, label, value, choices, hint, required = true, onChoose }: { id: string; label: string; value: T | null; choices: readonly { value: T; label: string }[]; hint?: string; required?: boolean; onChoose: (value: T) => void }) {
    return (
        <FormField label={label} description={hint} required={required}>
            <RadioGroup id={id} value={value ?? ''} onValueChange={(next) => onChoose(next as T)} className="space-y-compact">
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
    const { t } = useDatasetWords();
    const formats = dayFormatsOf(draft, preview);
    const moves = draft.kind === 'STOCK_MOVEMENTS';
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
                                        {...WHOLE_CHOICE}
                                        caret
                                    />
                                </FormField>
                            </li>
                        ))}
                    </ul>
                </div>
            )}
            <div className="grid grid-cols-1 gap-default md:grid-cols-2">
                {moves && draft.flowBy === 'TYPE' && draft.types.some(({ flow }) => flow === 'OUT') && (
                    <Choice
                        id="client-data-out-written"
                        label={t('new.outWritten')}
                        value={draft.outWritten}
                        choices={(['POSITIVE', 'NEGATIVE'] as const).map((value) => ({ value, label: t(`new.outWrittenOf.${value}`) }))}
                        onChoose={(outWritten) => onChange({ outWritten })}
                    />
                )}
                {moves && draft.flowBy === 'SIGN' && draft.mapping.amount && (
                    <Choice
                        id="client-data-signed"
                        label={t('new.signed')}
                        value={draft.signedAmounts}
                        choices={(['SIGNED', 'POSITIVE'] as const).map((value) => ({ value, label: t(`new.signedOf.${value}`) }))}
                        onChoose={(signedAmounts) => onChange({ signedAmounts })}
                    />
                )}
                {asksMoney(draft) && (
                    <FormField label={t('new.currency')} description={t('new.currencyHint')} required>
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
                            {...WHOLE_CHOICE}
                            caret
                        />
                    </FormField>
                )}
                {asksVatBasis(draft) && (
                    <Choice<VatBasis>
                        id="client-data-vat"
                        label={t('new.vat')}
                        value={draft.vatBasis}
                        choices={(['EXCLUDED', 'INCLUDED'] as const).map((value) => ({ value, label: t(`new.vatOf.${value}`) }))}
                        onChoose={(vatBasis) => onChange({ vatBasis })}
                    />
                )}
                {(asksDecimals(draft, preview) || (again && hasNumbers(draft, preview))) && (
                    <Choice<DecimalStyle>
                        id="client-data-decimals"
                        label={t('new.decimals')}
                        hint={asksDecimals(draft, preview) ? t('new.decimalsHint') : undefined}
                        // After a refused try it may be answered, though the first rows do not ask.
                        required={asksDecimals(draft, preview)}
                        value={draft.decimalStyle}
                        choices={(['comma', 'point'] as const).map((value) => ({ value, label: t(`new.decimalsOf.${value}`) }))}
                        onChoose={(decimalStyle) => onChange({ decimalStyle })}
                    />
                )}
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
            </div>
            {again && moves && draft.flowBy === 'TYPE' && draft.types.some(({ flow }) => flow === null) && (
                <InlineNotice variant="info" id="client-data-new-types">
                    {t('new.earlierList')}
                </InlineNotice>
            )}
        </FormSection>
    );
}
