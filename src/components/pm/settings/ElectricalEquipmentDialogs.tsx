'use client';

/**
 * The equipment library's two dialogs (Islestone module A34c; Islestone's
 * `src/components/settings/ElectricalEquipmentSettings.tsx`, sub-phase 4.6b, same
 * licensor; its owner decisions 413, 567 and 568), in a file of their own so the
 * page loads the electrical spec and its validators only when one is opened:
 *
 *   - `EquipmentFormDialog`: one entry's names, its kind's values and its remark,
 *     added, or changed on the version it was read at (`If-Match`). Nothing is sent
 *     while a value is refused.
 *   - `EquipmentImportDialog`: "Import CSV", one kind, a file or its text,
 *     previewed by the parser the server uses, then all or nothing.
 */
import { useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';

import { useEquipmentWrites } from '@/components/pm/canvas/electrical/use-equipment-library';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { FilePicker } from '@/components/ui/file-picker';
import { FormField } from '@/components/ui/form-field';
import { useToast } from '@/components/ui/hooks';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { type ApiClientError, refusalReasonOf } from '@/lib/pm/data/api-client';
import {
    EQUIPMENT_CSV_MAX_CHARS,
    EQUIPMENT_IMPORT_MAX_ROWS,
    equipmentCsvHeader,
    EQUIPMENT_REMARK_COLUMN,
    EQUIPMENT_REMARK_MAX,
    equipmentFields,
    optionKey,
    parseEquipmentCsv,
    parseFieldValue,
    type CsvProblem,
    type EquipmentEntry,
    type EquipmentValues,
    type ValueProblem,
} from '@/lib/pm/electrical/equipment';
import { ELECTRICAL_FIELDS, ELECTRICAL_TEXT_MAX, EQUIPMENT_KIND_IDS, type ElectricalFieldName, type ElectricalFieldSpec, type EquipmentKind } from '@/lib/pm/electrical/spec';

import { refusalText } from './settings-data';
import { SettingsFormModal } from './SettingsFormModal';

/** The form's typed text per field, as the person left it. */
type Drafts = Partial<Record<ElectricalFieldName, string>>;

/** Add an entry (`entry` null) or change the one given, opened as it was read. */
export function EquipmentFormDialog({ entry, onClose }: { entry: EquipmentEntry | null; onClose: () => void }) {
    const t = useTranslations('modules.pm.settings.electricalEquipment');
    const tCommon = useTranslations('modules.pm.settings.common');
    const tKinds = useTranslations('modules.pm.electrical.symbols');
    const toast = useToast();
    const writes = useEquipmentWrites();
    const [kind, setKind] = useState<EquipmentKind>(entry?.kind ?? 'pv-module');
    const [manufacturer, setManufacturer] = useState(entry?.manufacturer ?? '');
    const [model, setModel] = useState(entry?.model ?? '');
    const [remark, setRemark] = useState(entry?.remark ?? '');
    const [drafts, setDrafts] = useState<Drafts>(() => Object.fromEntries(Object.entries(entry?.values ?? {}).map(([name, v]) => [name, String(v)])) as Drafts);
    const [problems, setProblems] = useState<Partial<Record<ElectricalFieldName, ValueProblem>>>({});
    const kindOptions = useMemo<ComboboxOption[]>(() => EQUIPMENT_KIND_IDS.map((k) => ({ value: k, label: tKinds(k) })), [tKinds]);

    const submit = async (): Promise<string | null> => {
        if (!manufacturer.trim() || !model.trim()) return t('namesRequired');
        const values: EquipmentValues = {};
        const found: Partial<Record<ElectricalFieldName, ValueProblem>> = {};
        for (const name of equipmentFields(kind)) {
            const parsed = parseFieldValue(drafts[name] ?? '', ELECTRICAL_FIELDS[name] as ElectricalFieldSpec);
            if (!parsed.ok) found[name] = parsed.problem;
            else if (parsed.value !== undefined) values[name] = parsed.value;
        }
        setProblems(found);
        if (Object.keys(found).length > 0) return t('valuesInvalid');
        try {
            if (!entry) {
                await writes.create({ kind, manufacturer: manufacturer.trim(), model: model.trim(), values, remark: remark.trim() || null });
                toast.success(t('created', { name: `${manufacturer.trim()} ${model.trim()}` }));
            } else {
                await writes.update(entry.id, entry.version, { manufacturer: manufacturer.trim(), model: model.trim(), values, remark: remark.trim() || null });
                toast.success(t('saved'));
            }
            return null;
        } catch (err) {
            if (refusalReasonOf(err) === 'VERSION_CONFLICT') {
                await writes.revalidate();
                return t('conflict');
            }
            if (refusalReasonOf(err) === 'EQUIPMENT_EXISTS') return t('exists');
            if (refusalReasonOf(err) === 'EQUIPMENT_EXISTS_IGNORING_CASE') {
                const existing = ((err as ApiClientError).details as { existing?: { manufacturer?: string; model?: string } } | undefined)?.existing;
                return t('existsIgnoringCase', { name: existing ? `${existing.manufacturer ?? ''} ${existing.model ?? ''}`.trim() : '' });
            }
            return refusalText(err, tCommon('failed'));
        }
    };

    return (
        <SettingsFormModal
            open
            onOpenChange={(v) => !v && onClose()}
            title={entry ? t('editTitle') : t('createTitle')}
            description={t('formDescription')}
            submitLabel={entry ? tCommon('save') : t('createSubmit')}
            onSubmit={submit}
        >
            {!entry ? (
                <FormField label={t('kind')} required>
                    <Combobox
                        id="pm-equipment-kind-input"
                        selected={kindOptions.find((o) => o.value === kind) ?? null}
                        setSelected={(o) => {
                            if (!o) return;
                            setKind(o.value as EquipmentKind);
                            setDrafts({});
                            setProblems({});
                        }}
                        options={kindOptions}
                        caret
                    />
                </FormField>
            ) : (
                <p className="text-sm text-content-muted">{t('kindFixed', { kind: tKinds(kind) })}</p>
            )}
            <FormField label={t('col.manufacturer')} required>
                <Input id="pm-equipment-manufacturer-input" value={manufacturer} onChange={(e) => setManufacturer(e.target.value)} maxLength={ELECTRICAL_TEXT_MAX} />
            </FormField>
            <FormField label={t('col.model')} required>
                <Input id="pm-equipment-model-input" value={model} onChange={(e) => setModel(e.target.value)} maxLength={ELECTRICAL_TEXT_MAX} />
            </FormField>
            {equipmentFields(kind).map((name) => (
                <ValueField
                    key={`${kind}-${name}`}
                    name={name}
                    value={drafts[name] ?? ''}
                    problem={problems[name]}
                    onChange={(value) => setDrafts((d) => ({ ...d, [name]: value }))}
                />
            ))}
            <FormField label={t('remark')} hint={t('remarkHint')}>
                <Textarea id="pm-equipment-remark-input" rows={3} value={remark} onChange={(e) => setRemark(e.target.value)} maxLength={EQUIPMENT_REMARK_MAX} />
            </FormField>
        </SettingsFormModal>
    );
}

/** One value of an entry: a number with its unit, an option, or text, as the spec declares it. */
function ValueField({ name, value, problem, onChange }: { name: ElectricalFieldName; value: string; problem?: ValueProblem; onChange: (value: string) => void }) {
    const tValueFields = useTranslations('modules.pm.electrical.fields');
    const tUnits = useTranslations('modules.pm.electrical.units');
    const tOptions = useTranslations('modules.pm.electrical.options');
    const tProblem = useTranslations('modules.pm.settings.electricalEquipment.problem');
    const tForm = useTranslations('modules.pm.settings.electricalEquipment');
    const spec = ELECTRICAL_FIELDS[name] as ElectricalFieldSpec;
    const id = `pm-equipment-value-${name}`;
    const options = useMemo<ComboboxOption[]>(() => {
        if (spec.kind !== 'enum') return [];
        return spec.options.map((option) => {
            const key = `${name}.${optionKey(option)}`;
            return { value: option, label: tOptions.has(key) ? tOptions(key) : option };
        });
    }, [name, spec, tOptions]);
    if (spec.kind === 'enum') {
        return (
            <FormField label={tValueFields(name)}>
                <Combobox id={id} selected={options.find((o) => o.value === value) ?? null} setSelected={(o) => onChange(o?.value ?? '')} options={options} placeholder={tForm('notSet')} hideSearch={options.length <= 8} caret />
            </FormField>
        );
    }
    const unit = spec.kind === 'number' && spec.unit !== 'count' && spec.unit !== 'ratio' ? tUnits(spec.unit) : '';
    const error = problem
        ? problem === 'range' && spec.kind === 'number'
            ? tProblem('rangeOf', { min: spec.min, max: spec.max, unit: unit && ` ${unit}` })
            : tProblem(problem)
        : undefined;
    return (
        <FormField label={unit ? `${tValueFields(name)} (${unit})` : tValueFields(name)} error={error}>
            <Input
                id={id}
                inputMode={spec.kind === 'number' ? 'decimal' : undefined}
                value={value}
                maxLength={spec.kind === 'text' ? spec.max : 32}
                onChange={(e) => onChange(e.target.value)}
            />
        </FormField>
    );
}

/** One problem of a file as a sentence: the line, the column, why. */
function useProblemText() {
    const tWhy = useTranslations('modules.pm.settings.electricalEquipment.problem');
    const tProblemLine = useTranslations('modules.pm.settings.electricalEquipment.importDialog');
    return (p: CsvProblem) => {
        const why = tWhy(p.problem, { max: EQUIPMENT_IMPORT_MAX_ROWS, chars: p.column === EQUIPMENT_REMARK_COLUMN ? EQUIPMENT_REMARK_MAX : ELECTRICAL_TEXT_MAX });
        return p.column ? tProblemLine('problemAtColumn', { line: p.line, column: p.column, why }) : tProblemLine('problemAtLine', { line: p.line, why });
    };
}

/** "Import CSV": one kind, the file or its text, a preview read by the same parser the server uses, then all or nothing. */
export function EquipmentImportDialog({ onClose }: { onClose: () => void }) {
    const tImport = useTranslations('modules.pm.settings.electricalEquipment.importDialog');
    const tImportKinds = useTranslations('modules.pm.electrical.symbols');
    const tImportFields = useTranslations('modules.pm.electrical.fields');
    const toast = useToast();
    const writes = useEquipmentWrites();
    const problemText = useProblemText();
    const [kind, setKind] = useState<EquipmentKind>('pv-module');
    const [csv, setCsv] = useState('');
    const [serverProblems, setServerProblems] = useState<CsvProblem[] | null>(null);
    const kindOptions = useMemo<ComboboxOption[]>(() => EQUIPMENT_KIND_IDS.map((k) => ({ value: k, label: tImportKinds(k) })), [tImportKinds]);
    const preview = useMemo(() => (csv.trim() === '' ? null : parseEquipmentCsv(kind, csv)), [kind, csv]);
    const header = equipmentCsvHeader(kind);
    const tooLong = csv.length > EQUIPMENT_CSV_MAX_CHARS;

    const readFile = async (file: File | null) => {
        if (!file) return;
        setServerProblems(null);
        setCsv(await file.text());
    };

    const submit = async (): Promise<string | null> => {
        if (!preview || preview.problems.length > 0 || tooLong) return tImport('fixFirst');
        try {
            const result = await writes.importCsv(kind, csv);
            toast.success(tImport('done', { created: result.created, updated: result.updated }));
            return null;
        } catch (err) {
            if (refusalReasonOf(err) === 'EQUIPMENT_CSV_INVALID') {
                const details = (err as ApiClientError).details as { problems?: CsvProblem[] } | undefined;
                setServerProblems(details?.problems ?? []);
                return tImport('fixFirst');
            }
            return refusalText(err, tImport('failed'));
        }
    };

    const shown = serverProblems ?? preview?.problems ?? [];
    return (
        <SettingsFormModal open onOpenChange={(v) => !v && onClose()} title={tImport('title')} description={tImport('description')} submitLabel={tImport('submit')} onSubmit={submit}>
            <FormField label={tImport('kind')} required>
                <Combobox
                    id="pm-equipment-import-kind"
                    selected={kindOptions.find((o) => o.value === kind) ?? null}
                    setSelected={(o) => {
                        if (o) setKind(o.value as EquipmentKind);
                        setServerProblems(null);
                    }}
                    options={kindOptions}
                    caret
                />
            </FormField>
            <div className="space-y-tight">
                <p className="text-sm text-content-default">{tImport('header')}</p>
                <code className="block overflow-x-auto rounded-md bg-bg-muted p-2 text-xs" data-testid="pm-equipment-import-header">
                    {header.join(',')}
                </code>
                <details className="text-xs text-content-muted">
                    <summary>{tImport('columns')}</summary>
                    <ul className="mt-1 space-y-1">
                        {header.map((name) => (
                            <li key={name}>
                                <code>{name}</code>: {name === 'manufacturer' || name === 'model' || name === EQUIPMENT_REMARK_COLUMN ? tImport(name) : tImportFields(name)}
                            </li>
                        ))}
                    </ul>
                </details>
                <p className="text-xs text-content-muted">{tImport('format', { max: EQUIPMENT_IMPORT_MAX_ROWS })}</p>
            </div>
            <FormField label={tImport('file')}>
                <FilePicker inputId="pm-equipment-import-file" accept=".csv,text/csv,text/plain" onFileChange={(file) => void readFile(file)} />
            </FormField>
            <FormField label={tImport('text')}>
                <Textarea
                    id="pm-equipment-import-text"
                    rows={6}
                    value={csv}
                    onChange={(e) => {
                        setCsv(e.target.value);
                        setServerProblems(null);
                    }}
                />
            </FormField>
            {tooLong && <p className="text-sm text-content-error">{tImport('tooLong')}</p>}
            {preview && shown.length === 0 && !tooLong && (
                <p role="status" className="text-sm text-content-default" data-testid="pm-equipment-import-ready">
                    {tImport('ready', { count: preview.rows.length })}
                </p>
            )}
            {shown.length > 0 && (
                <div className="space-y-tight" data-testid="pm-equipment-import-problems">
                    <p className="text-sm text-content-error">{tImport('problems', { count: shown.length })}</p>
                    <ul className="max-h-40 list-disc overflow-y-auto pl-5 text-xs text-content-default">
                        {shown.slice(0, 50).map((p, i) => (
                            <li key={`${p.line}-${p.column ?? ''}-${i}`}>{problemText(p)}</li>
                        ))}
                    </ul>
                </div>
            )}
        </SettingsFormModal>
    );
}
