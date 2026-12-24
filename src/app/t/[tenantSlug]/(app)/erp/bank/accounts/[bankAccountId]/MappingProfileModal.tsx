'use client';

/**
 * How one bank writes its statement file (Inflect Business P20.3c): the
 * separators, the line the headers stand on, the date format, and which
 * header names which value. Saved once for a book and chosen at each import.
 * A header is copied from the file as it is written there; the server reads
 * the mapping again and refuses one it cannot use.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { Heading } from '@/components/ui/typography';
import type { BankFileColumn } from '@/lib/erp/bank-file';
import {
    bankProfilesPath,
    blankMappingForm,
    ERP_BANK_AMOUNT_COLUMNS,
    ERP_BANK_AMOUNT_STYLES,
    ERP_BANK_DATE_FORMATS,
    ERP_BANK_DELIMITERS,
    ERP_BANK_ENCODINGS,
    ERP_BANK_OPTIONAL_COLUMNS,
    mappingBody,
    mappingFormOf,
    type MappingForm,
} from '@/lib/erp/bank-ui';
import { erpSend } from '@/lib/erp/send-ui';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { DialogError } from '../../DialogError';
import type { BankProfileWire } from './ImportStatementModal';

const DELIMITER_NAME = { ',': 'comma', ';': 'semicolon', '\t': 'tab' } as const;
const DATE_NAME = { 'YYYY-MM-DD': 'iso', 'DD.MM.YYYY': 'dayPoint', 'DD/MM/YYYY': 'daySlash', 'MM/DD/YYYY': 'monthSlash', YYYYMMDD: 'compact' } as const;

export function MappingProfileModal({
    bookId,
    open,
    profile,
    onClose,
    onSaved,
    onStale,
}: {
    bookId: string;
    open: boolean;
    /** The profile to change, or null for a new one. */
    profile: BankProfileWire | null;
    onClose: () => void;
    onSaved: (profile: BankProfileWire) => void;
    /** The profile changed meanwhile: read it again. */
    onStale: () => void;
}) {
    const t = useTranslations('modules');
    const apiUrl = useTenantApiUrl();
    const [form, setForm] = useState<MappingForm>(blankMappingForm);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [wasOpen, setWasOpen] = useState(false);

    if (open && !wasOpen) {
        setWasOpen(true);
        setForm(profile ? mappingFormOf(profile) : blankMappingForm());
        setError(null);
    }
    if (!open && wasOpen) setWasOpen(false);

    const edit = (next: (f: MappingForm) => MappingForm) => {
        setForm(next);
        setError(null);
    };
    const change = (patch: Partial<MappingForm>) => edit((f) => ({ ...f, ...patch }));
    const nameColumn = (column: BankFileColumn, header: string) => edit((f) => ({ ...f, columns: { ...f.columns, [column]: header } }));

    async function submit() {
        const built = mappingBody(form);
        if (!built.ok) {
            setError(t(`erp.bank.mapping.need.${built.missing}`));
            return;
        }
        setSaving(true);
        setError(null);
        const failed = t('erp.bank.mapping.failed');
        const result = profile
            ? await erpSend<BankProfileWire>(apiUrl(`/erp/bank-profiles/${profile.id}`), { expectedVersion: profile.version, ...built.body }, failed, 'PATCH')
            : await erpSend<BankProfileWire>(apiUrl(bankProfilesPath(bookId)), built.body, failed);
        setSaving(false);
        if (result.ok) {
            onSaved(result.body);
            return;
        }
        setError(result.message);
        if (result.reason === 'ERP_STALE_VERSION') onStale();
    }

    function choice<K extends 'delimiter' | 'encoding' | 'dateFormat' | 'decimalSeparator' | 'amountStyle'>(
        key: K,
        label: string,
        id: string,
        options: ReadonlyArray<{ value: MappingForm[K] & string; label: string }>,
    ) {
        const items: ComboboxOption[] = options.map((o) => ({ value: o.value, label: o.label }));
        return (
            <FormField label={label} required>
                <Combobox
                    hideSearch
                    id={id}
                    options={items}
                    selected={items.find((o) => o.value === form[key]) ?? null}
                    setSelected={(o) => o && change({ [key]: o.value } as Partial<MappingForm>)}
                    matchTriggerWidth
                    buttonProps={{ className: 'w-full' }}
                    caret
                />
            </FormField>
        );
    }

    const columnField = (column: BankFileColumn, required: boolean) => (
        <FormField key={column} label={t(`erp.bank.column.${column}`)} required={required}>
            <Input
                id={`erp-bank-mapping-column-${column}`}
                value={form.columns[column] ?? ''}
                maxLength={120}
                autoComplete="off"
                spellCheck={false}
                onChange={(e) => nameColumn(column, e.target.value)}
            />
        </FormField>
    );

    const title = profile ? t('erp.bank.mapping.editTitle') : t('erp.bank.mapping.newTitle');
    const description = t('erp.bank.mapping.description');
    return (
        <Modal
            showModal={open}
            setShowModal={(next) => {
                if (!next && !saving) onClose();
            }}
            title={title}
            description={description}
        >
            <Modal.Header title={title} description={description} />
            <Modal.Body>
                <div className="space-y-default">
                    <FormField label={t('erp.bank.mapping.label')} required>
                        <Input id="erp-bank-mapping-label" value={form.label} maxLength={80} onChange={(e) => change({ label: e.target.value })} />
                    </FormField>
                    <div className="grid grid-cols-1 gap-compact md:grid-cols-2">
                        {choice('delimiter', t('erp.bank.mapping.delimiter'), 'erp-bank-mapping-delimiter', ERP_BANK_DELIMITERS.map((d) => ({ value: d, label: t(`erp.bank.mapping.separator.${DELIMITER_NAME[d]}`) })))}
                        {choice('decimalSeparator', t('erp.bank.mapping.decimalSeparator'), 'erp-bank-mapping-decimal', [
                            { value: ',', label: t('erp.bank.mapping.separator.comma') },
                            { value: '.', label: t('erp.bank.mapping.separator.point') },
                        ])}
                        {choice('dateFormat', t('erp.bank.mapping.dateFormat'), 'erp-bank-mapping-date', ERP_BANK_DATE_FORMATS.map((d) => ({ value: d, label: t(`erp.bank.mapping.format.${DATE_NAME[d]}`) })))}
                        {choice('encoding', t('erp.bank.mapping.encoding'), 'erp-bank-mapping-encoding', ERP_BANK_ENCODINGS.map((e) => ({ value: e, label: e.toUpperCase() })))}
                        <FormField label={t('erp.bank.mapping.headerLine')} description={t('erp.bank.mapping.headerLineDesc')} required>
                            <Input
                                id="erp-bank-mapping-header-line"
                                inputMode="numeric"
                                autoComplete="off"
                                maxLength={2}
                                value={form.headerLine}
                                onChange={(e) => change({ headerLine: e.target.value })}
                            />
                        </FormField>
                    </div>
                    {choice('amountStyle', t('erp.bank.mapping.amountStyle'), 'erp-bank-mapping-style', ERP_BANK_AMOUNT_STYLES.map((s) => ({ value: s, label: t(`erp.bank.mapping.style.${s}`) })))}
                    <div className="space-y-tight">
                        <Heading level={3}>{t('erp.bank.mapping.columnsHeading')}</Heading>
                        <p className="text-sm text-content-muted">{t('erp.bank.mapping.columnsBody')}</p>
                    </div>
                    <div className="grid grid-cols-1 gap-compact md:grid-cols-2">
                        {columnField('bookingDay', true)}
                        {ERP_BANK_AMOUNT_COLUMNS[form.amountStyle].map((c) => columnField(c, true))}
                        {form.amountStyle === 'INDICATOR' && (
                            <FormField label={t('erp.bank.mapping.debitIndicator')} required>
                                <Input
                                    id="erp-bank-mapping-debit-indicator"
                                    value={form.debitIndicator}
                                    maxLength={40}
                                    autoComplete="off"
                                    onChange={(e) => change({ debitIndicator: e.target.value })}
                                />
                            </FormField>
                        )}
                        {ERP_BANK_OPTIONAL_COLUMNS.map((c) => columnField(c, false))}
                    </div>
                </div>
            </Modal.Body>
            {error && <DialogError id="erp-bank-mapping-error">{error}</DialogError>}
            <Modal.Footer>
                <Modal.Actions>
                    <Button variant="ghost" onClick={onClose} disabled={saving}>
                        {t('erp.bank.cancel')}
                    </Button>
                    <Button variant="primary" onClick={() => void submit()} disabled={saving} loading={saving} id="erp-bank-mapping-save">
                        {t('erp.bank.mapping.confirm')}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
