'use client';

/**
 * Which column of the file is which field (Infleqt Audit 6b). Under each chosen
 * column stand three of its values, so a wrong guess is seen; under one the file
 * does not have, what the audit will do without.
 */
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { FormSection } from '@/components/ui/form-section';
import { InlineNotice } from '@/components/ui/inline-notice';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Heading } from '@/components/ui/typography';
import type { DatasetPreview } from '@/app-layer/usecases/audit-dataset-import';
import { eitherFields, fieldsToMap, requiredFields, type ImportDraft } from '@/lib/audit-datasets/import-draft';
import type { MappedField } from '@/lib/audit-datasets/reading';

import { useDatasetWords, wholeChoice } from '../_components/dataset-ui';

const NOT_IN_FILE = '';
const FLOWS = ['SIGN', 'COLUMNS', 'TYPE'] as const;

export function ColumnsSection({
    draft,
    preview,
    suggestedFrom,
    onColumn,
    onFlowBy,
}: {
    draft: ImportDraft;
    preview: DatasetPreview;
    /** Where the filled-in columns come from; null once they are the person's own. */
    suggestedFrom: DatasetPreview['suggestions'][number]['from'] | null;
    onColumn: (field: MappedField, column: number | null) => void;
    onFlowBy: (flowBy: ImportDraft['flowBy']) => void;
}) {
    const { t, field: fieldName } = useDatasetWords();
    const { headers, columns } = preview;
    const kind = draft.kind!;
    const required = requiredFields(draft);
    const either = eitherFields(kind).flat().filter((field, i, all) => all.indexOf(field) === i && !required.includes(field));
    const needed = [...required, ...either];
    const optional = fieldsToMap(draft).filter((field) => !needed.includes(field));

    const inFile: ComboboxOption[] = headers.map((header, i) => ({ value: String(i + 1), label: header || t('new.columnNo', { number: i + 1 }) }));

    const without = (field: MappedField): string | undefined => {
        const key = kind === 'SALES_LINES' && field === 'amount' ? 'salesAmount' : kind === 'SALES_LINES' && field === 'unitCost' ? 'salesUnitCost' : field;
        return t.has(`new.without.${key}`) ? t(`new.without.${key}`) : undefined;
    };

    const picker = (field: MappedField) => {
        const column = draft.mapping[field]?.column;
        const must = required.includes(field);
        const samples = column === undefined ? [] : (columns[column - 1]?.samples ?? []);
        const options = must ? inFile : [{ value: NOT_IN_FILE, label: t('new.notInFile') }, ...inFile];
        const chosen = options.find(({ value }) => value === (column === undefined ? NOT_IN_FILE : String(column))) ?? null;
        return (
            <FormField
                key={field}
                label={fieldName(field, kind)}
                required={must}
                description={
                    column === undefined ? (
                        must ? undefined : without(field)
                    ) : samples.length > 0 ? (
                        <span className="wrap-anywhere">{t('new.samples', { values: samples.join(' · ') })}</span>
                    ) : (
                        t('new.samplesNone')
                    )
                }
            >
                <Combobox
                    id={`client-data-column-${field}`}
                    options={options}
                    selected={chosen}
                    setSelected={(option) => option && onColumn(field, option.value === NOT_IN_FILE ? null : Number(option.value))}
                    placeholder={t('new.columnChoose')}
                    searchPlaceholder={t('new.columnSearch')}
                    emptyState={t('new.columnNone')}
                    hideSearch={options.length <= 8}
                    matchTriggerWidth
                    forceDropdown
                    {...wholeChoice(fieldName(field, kind), chosen?.label as string | undefined)}
                    caret
                />
            </FormField>
        );
    };

    return (
        <FormSection title={t('new.columnsSection')} description={t('new.columnsHint')} data-testid="client-data-columns-section">
            {suggestedFrom && Object.keys(draft.mapping).length > 0 && (
                <InlineNotice variant="info" id="client-data-suggested">
                    {t(`new.suggested.${suggestedFrom}`)}
                </InlineNotice>
            )}
            {kind === 'STOCK_MOVEMENTS' && (
                <FormField label={t('new.flow')} required>
                    <RadioGroup id="client-data-flow" aria-label={t('new.flow')} value={draft.flowBy} onValueChange={(by) => onFlowBy(by as ImportDraft['flowBy'])} className="space-y-compact">
                        {FLOWS.map((by) => (
                            <label key={by} className="flex cursor-pointer items-start gap-compact text-sm" htmlFor={`client-data-flow-${by}`}>
                                <RadioGroupItem value={by} id={`client-data-flow-${by}`} />
                                <span className="text-content-default">{t(`new.flowOf.${by}`)}</span>
                            </label>
                        ))}
                    </RadioGroup>
                </FormField>
            )}
            <Heading level={3} as="h4" className="text-sm">{t('new.needed')}</Heading>
            {(kind === 'SALES_LINES' || kind === 'PURCHASE_COSTS') && <p className="text-sm text-content-muted">{t(`new.either.${kind}`)}</p>}
            <div className="grid grid-cols-1 gap-default md:grid-cols-2">{needed.map(picker)}</div>
            <Heading level={3} as="h4" className="text-sm">{t('new.optional')}</Heading>
            <div className="grid grid-cols-1 gap-default md:grid-cols-2">{optional.map(picker)}</div>
        </FormSection>
    );
}
