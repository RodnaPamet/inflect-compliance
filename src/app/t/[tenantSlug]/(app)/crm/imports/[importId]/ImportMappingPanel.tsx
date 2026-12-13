'use client';

/**
 * Which column of the file holds each field (Inflect Business P03.3c). It
 * starts from the saved mapping, else the one suggested from the headers,
 * and is always the person's to confirm. Saving plans every row on the
 * server and creates nothing; the rows then show what would happen.
 *
 * Once committing has begun the columns are fixed, and the panel shows them
 * read-only. An opt-out column is offered as such, never as consent: a
 * column whose header reads as consent is refused by the server.
 */
import { useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { Heading } from '@/components/ui/typography';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Input } from '@/components/ui/input';
import { useToast } from '@/components/ui/hooks';
import { CRM_IMPORT_REQUIRED_FIELD, importFieldsOf, type CrmImportField, type CrmImportMapping } from '@/lib/crm/import-fields';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { crmSend } from '../../_shared/crm-ui';
import { useCrmT } from '../../_shared/use-crm-ui';
import { importStepOf, startingMapping, type CrmImportDetail } from '../import-ui';

const NOT_IN_FILE = '';

export function ImportMappingPanel({
    batch,
    sampleCells,
    onSaved,
}: {
    batch: CrmImportDetail;
    /** The file's first row, to show beside each column. */
    sampleCells: readonly string[];
    onSaved: () => void;
}) {
    const t = useCrmT();
    const apiUrl = useTenantApiUrl();
    const toast = useToast();
    const editable = importStepOf(batch) === 'MAP';
    const fields = importFieldsOf(batch.kind);
    const required = CRM_IMPORT_REQUIRED_FIELD[batch.kind];
    const [mapping, setMapping] = useState<CrmImportMapping>(() => startingMapping(batch));
    const [jurisdiction, setJurisdiction] = useState(batch.defaultJurisdiction ?? '');
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const options: ComboboxOption[] = useMemo(
        () => [
            { value: NOT_IN_FILE, label: t('crm.imports.mapping.notInFile') },
            ...batch.headers.map((h, i) => ({ value: String(i), label: h })),
        ],
        [batch.headers, t],
    );

    function choose(field: CrmImportField, value: string | undefined) {
        setMapping((prev) => {
            const next = { ...prev };
            if (!value) {
                delete next[field];
                return next;
            }
            const column = Number(value);
            // A column holds one field: choosing it here takes it from another.
            for (const f of Object.keys(next) as CrmImportField[]) if (next[f] === column) delete next[f];
            next[field] = column;
            return next;
        });
    }

    async function save() {
        setSaving(true);
        setError(null);
        const result = await crmSend(
            apiUrl(`/crm/imports/${batch.id}/mapping`),
            'PUT',
            {
                expectedVersion: batch.version,
                mapping,
                defaultJurisdiction: jurisdiction.trim() ? jurisdiction.trim().toUpperCase() : null,
            },
            t('crm.imports.mapping.failed'),
        );
        setSaving(false);
        if (!result.ok) {
            setError(result.message);
            return;
        }
        toast.success(t('crm.imports.mapping.saved'));
        onSaved();
    }

    return (
        <Card className="space-y-default" data-testid="crm-import-mapping">
            <div className="space-y-tight">
                <Heading level={3}>{t('crm.imports.mapping.title')}</Heading>
                <p className="text-sm text-content-muted">{t('crm.imports.mapping.hint')}</p>
            </div>
            {!editable && (
                <InlineNotice variant="info" id="crm-import-mapping-locked">
                    {t('crm.imports.mapping.locked')}
                </InlineNotice>
            )}
            <div className="grid grid-cols-1 gap-default md:grid-cols-2">
                {fields.map((field) => {
                    const column = mapping[field];
                    const sample = column === undefined ? null : sampleCells[column]?.trim() || null;
                    const label = t(`crm.imports.mapping.field.${field}`);
                    return (
                        <FormField
                            key={field}
                            label={field === required ? t('crm.imports.mapping.required', { field: label }) : label}
                            hint={
                                field === 'optOut'
                                    ? t('crm.imports.mapping.optOutHint')
                                    : sample
                                      ? `${t('crm.imports.mapping.sampleCol')}: ${sample}`
                                      : undefined
                            }
                        >
                            <Combobox
                                hideSearch={options.length <= 8}
                                id={`crm-import-map-${field}`}
                                options={options}
                                selected={options.find((o) => o.value === (column === undefined ? NOT_IN_FILE : String(column))) ?? null}
                                setSelected={(o) => choose(field, o?.value)}
                                matchTriggerWidth
                                buttonProps={{ className: 'w-full', disabled: !editable || saving }}
                                caret
                            />
                        </FormField>
                    );
                })}
                <FormField label={t('crm.imports.mapping.jurisdictionLabel')} hint={t('crm.imports.mapping.jurisdictionHint')}>
                    <Input
                        id="crm-import-jurisdiction"
                        value={jurisdiction}
                        maxLength={2}
                        autoComplete="off"
                        disabled={!editable || saving}
                        onChange={(e) => setJurisdiction(e.target.value.toUpperCase())}
                    />
                </FormField>
            </div>
            {error && (
                <p className="text-sm text-content-error" role="alert" id="crm-import-mapping-error">
                    {error}
                </p>
            )}
            {editable && (
                <div className="flex justify-end">
                    <Button variant="secondary" onClick={() => void save()} disabled={saving} loading={saving} id="crm-import-mapping-save">
                        {t('crm.imports.mapping.save')}
                    </Button>
                </div>
            )}
        </Card>
    );
}
