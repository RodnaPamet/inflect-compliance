'use client';

/** The file as it is opened (Infleqt Audit 6b): its sheet or its letters and separator, and the row that names its columns. */
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { FormSection } from '@/components/ui/form-section';
import { TextLink } from '@/components/ui/text-link';
import type { DatasetPreview } from '@/app-layer/usecases/audit-dataset-import';
import { formatBytes } from '@/lib/format-bytes';
import { CSV_DELIMITERS, CSV_ENCODINGS } from '@/lib/tabular/csv-text';

import { WHOLE_CHOICE } from '../../requests/_components/request-types';
import { useDatasetWords } from '../_components/dataset-ui';

/** How the file is looked at. Each choice opens it again. */
export interface Look {
    sheet?: string;
    headerLine?: number;
    encoding?: (typeof CSV_ENCODINGS)[number];
    delimiter?: (typeof CSV_DELIMITERS)[number];
}

const DELIMITER_KEY = { '\t': 'tab', ';': 'semicolon', '|': 'pipe', ',': 'comma' } as const satisfies Record<(typeof CSV_DELIMITERS)[number], string>;
const HEADER_CELLS_SHOWN = 6;

export function FileSection({ tenantSlug, preview, onLook }: { tenantSlug: string; preview: DatasetPreview; onLook: (look: Look) => void }) {
    const { t, locale, number } = useDatasetWords();
    const { csv, sheets, headers, headerLine, top, file, request } = preview;
    const pick = (options: ComboboxOption[], value: string | null) => options.find((option) => option.value === value) ?? null;

    const sheetOptions = sheets.map(({ name, hidden }) => ({ value: name, label: hidden ? t('new.sheetHidden', { name }) : name }));
    const encodingOptions = CSV_ENCODINGS.map((encoding) => ({ value: encoding, label: t(`new.encodingOf.${encoding}`) }));
    const delimiterOptions = CSV_DELIMITERS.map((delimiter) => ({ value: delimiter, label: t(`new.delimiterOf.${DELIMITER_KEY[delimiter]}`) }));
    const headerOptions = top.map(({ line, cells }) => {
        const filled = cells.map((cell) => cell.trim()).filter(Boolean);
        const shown = filled.slice(0, HEADER_CELLS_SHOWN).join(', ').slice(0, 120);
        return { value: String(line), label: t('new.headerRow', { line: number(line), cells: filled.length > HEADER_CELLS_SHOWN ? `${shown}…` : shown }) };
    });

    return (
        <FormSection title={t('new.fileSection')} data-testid="client-data-file-section">
            <p className="text-sm text-content-muted wrap-anywhere">
                {t('new.from', { name: file.name, size: formatBytes(file.bytes, locale), number: request.number })}{' '}
                <TextLink href={`/t/${tenantSlug}/audits/requests/${encodeURIComponent(request.id)}`}>{request.title}</TextLink>
            </p>
            <div className="grid grid-cols-1 gap-default md:grid-cols-2">
                {sheets.length > 1 && (
                    <FormField label={t('new.sheet')}>
                        <Combobox
                            id="client-data-sheet"
                            options={sheetOptions}
                            selected={pick(sheetOptions, preview.sheet)}
                            setSelected={(option) => option && option.value !== preview.sheet && onLook({ sheet: option.value })}
                            hideSearch={sheets.length <= 8}
                            matchTriggerWidth
                            forceDropdown
                            {...WHOLE_CHOICE}
                            caret
                        />
                    </FormField>
                )}
                {csv && (
                    <>
                        <FormField label={t('new.encoding')} description={csv.encodingCertain ? undefined : t('new.encodingHint')}>
                            <Combobox
                                id="client-data-encoding"
                                options={encodingOptions}
                                selected={pick(encodingOptions, csv.encoding)}
                                // The other separator may only have been found because of the wrong letters.
                                setSelected={(option) => option && option.value !== csv.encoding && onLook({ encoding: option.value as Look['encoding'], delimiter: undefined })}
                                hideSearch
                                matchTriggerWidth
                                forceDropdown
                                {...WHOLE_CHOICE}
                                caret
                            />
                        </FormField>
                        <FormField label={t('new.delimiter')}>
                            <Combobox
                                id="client-data-delimiter"
                                options={delimiterOptions}
                                selected={pick(delimiterOptions, csv.delimiter)}
                                setSelected={(option) => option && option.value !== csv.delimiter && onLook({ delimiter: option.value as Look['delimiter'], headerLine: undefined })}
                                hideSearch
                                matchTriggerWidth
                                forceDropdown
                                {...WHOLE_CHOICE}
                                caret
                            />
                        </FormField>
                    </>
                )}
            </div>
            <FormField label={t('new.header')} description={t('new.headerHint')}>
                <Combobox
                    id="client-data-header"
                    options={headerOptions}
                    selected={pick(headerOptions, String(headerLine))}
                    setSelected={(option) => option && Number(option.value) !== headerLine && onLook({ headerLine: Number(option.value) })}
                    hideSearch
                    matchTriggerWidth
                    forceDropdown
                    {...WHOLE_CHOICE}
                    caret
                />
            </FormField>
            <p className="text-sm text-content-default wrap-anywhere" id="client-data-found">
                {t('new.found', { count: headers.length, names: headers.map((header, i) => header || t('new.columnNo', { number: i + 1 })).join(', ') })}
            </p>
        </FormSection>
    );
}
