'use client';

/**
 * Upload a file to import (Inflect Business P03.3c). The file is sent once,
 * with what it contains, a source code and, optionally, its encoding; the
 * server reads it and keeps the rows to plan. Nothing is created: the next
 * page chooses the columns and checks every row.
 *
 * The import key is chosen when the window is mounted and kept while it is
 * open, so a retry after a dropped answer returns the import the first try
 * made rather than a second one. The list mounts a fresh window for each
 * opening (a new `key`), which also clears the last file and source.
 */
import { useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { FilePicker } from '@/components/ui/file-picker';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { apiErrorMessage } from '@/lib/api-error';
import { CRM_IMPORT_KINDS, type CrmImportKindValue } from '@/lib/crm/import-fields';
import { CRM_IMPORT_ENCODINGS, type CrmImportEncoding } from '@/lib/crm/import-file';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { refusalReasonOf } from '../_shared/crm-ui';
import { useCrmT } from '../_shared/use-crm-ui';
import { newImportKey, sourceCodeFromFileName } from './import-ui';

const SOURCE_CODE = /^[a-z0-9][a-z0-9_-]{0,39}$/;

/** Refusals the window words itself; anything else shows the server's sentence. */
const WORDED_REFUSALS = new Set([
    'CRM_IMPORT_FILE_EMPTY',
    'CRM_IMPORT_FILE_TOO_LARGE',
    'CRM_IMPORT_FILE_NOT_TEXT',
    'CRM_IMPORT_ENCODING_MISMATCH',
    'CRM_IMPORT_UNTERMINATED_QUOTE',
    'CRM_IMPORT_HEADER_EMPTY',
    'CRM_IMPORT_TOO_MANY_COLUMNS',
    'CRM_IMPORT_TOO_MANY_ROWS',
    'CRM_IMPORT_NO_ROWS',
    'CRM_IMPORT_KEY_REUSED',
    'CRM_IMPORT_SOURCE_INVALID',
]);

export interface StagedImport {
    id: string;
    replayed: boolean;
    encodingCertain: boolean;
}

export function NewImportModal({
    open,
    onClose,
    onStaged,
}: {
    open: boolean;
    onClose: () => void;
    onStaged: (result: StagedImport) => void;
}) {
    const t = useCrmT();
    const apiUrl = useTenantApiUrl();
    const [file, setFile] = useState<File | null>(null);
    const [kind, setKind] = useState<CrmImportKindValue>('ACCOUNTS');
    const [sourceCode, setSourceCode] = useState('');
    const [sourceTouched, setSourceTouched] = useState(false);
    const [encoding, setEncoding] = useState<CrmImportEncoding | null>(null);
    const [importKey] = useState(newImportKey);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const kindOptions: ComboboxOption[] = useMemo(
        () => CRM_IMPORT_KINDS.map((k) => ({ value: k, label: t(`crm.imports.kind.${k}`) })),
        [t],
    );
    const encodingOptions: ComboboxOption[] = useMemo(
        () => [{ value: '', label: t('crm.imports.upload.encodingAuto') }, ...CRM_IMPORT_ENCODINGS.map((e) => ({ value: e, label: e }))],
        [t],
    );

    function chooseFile(next: File | null) {
        setFile(next);
        setError(null);
        if (next && !sourceTouched) setSourceCode(sourceCodeFromFileName(next.name));
    }

    async function upload() {
        if (!file) {
            setError(t('crm.imports.upload.needFile'));
            return;
        }
        if (!SOURCE_CODE.test(sourceCode)) {
            setError(t('crm.imports.upload.needSource'));
            return;
        }
        setSaving(true);
        setError(null);
        const form = new FormData();
        form.set('file', file);
        form.set('kind', kind);
        form.set('importKey', importKey);
        form.set('sourceCode', sourceCode);
        if (encoding) form.set('encoding', encoding);
        let failure: string | null = null;
        let staged: StagedImport | null = null;
        try {
            const res = await fetch(apiUrl('/crm/imports'), { method: 'POST', body: form });
            const body: unknown = await res.json().catch(() => null);
            if (res.ok) {
                const b = body as { batch: { id: string }; replayed: boolean; encodingCertain: boolean };
                staged = { id: b.batch.id, replayed: b.replayed, encodingCertain: b.encodingCertain };
            } else {
                const reason = refusalReasonOf(body);
                failure =
                    reason && WORDED_REFUSALS.has(reason)
                        ? t(`crm.imports.upload.refusal.${reason}`)
                        : apiErrorMessage(body, t('crm.imports.upload.failed'));
            }
        } catch {
            failure = t('crm.imports.upload.failed');
        }
        setSaving(false);
        if (staged) onStaged(staged);
        else setError(failure);
    }

    const title = t('crm.imports.upload.title');
    const description = t('crm.imports.upload.description');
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
                    <FormField label={t('crm.imports.upload.fileLabel')} required>
                        <FilePicker
                            inputId="crm-import-file"
                            accept=".csv,.tsv,.txt,text/csv,text/plain,text/tab-separated-values"
                            onFileChange={chooseFile}
                            chooseLabel={t('crm.imports.upload.choose')}
                            disabled={saving}
                        />
                    </FormField>
                    <FormField label={t('crm.imports.upload.kindLabel')} required>
                        <Combobox
                            hideSearch
                            id="crm-import-kind"
                            options={kindOptions}
                            selected={kindOptions.find((o) => o.value === kind) ?? null}
                            setSelected={(o) => setKind(((o?.value as CrmImportKindValue | undefined) ?? 'ACCOUNTS'))}
                            matchTriggerWidth
                            buttonProps={{ className: 'w-full' }}
                            caret
                        />
                    </FormField>
                    <FormField label={t('crm.imports.upload.sourceLabel')} hint={t('crm.imports.upload.sourceHint')} required>
                        <Input
                            id="crm-import-source"
                            value={sourceCode}
                            maxLength={40}
                            autoComplete="off"
                            spellCheck={false}
                            onChange={(e) => {
                                setSourceTouched(true);
                                setSourceCode(e.target.value.toLowerCase());
                            }}
                        />
                    </FormField>
                    <FormField label={t('crm.imports.upload.encodingLabel')}>
                        <Combobox
                            hideSearch
                            id="crm-import-encoding"
                            options={encodingOptions}
                            selected={encodingOptions.find((o) => o.value === (encoding ?? '')) ?? null}
                            setSelected={(o) => setEncoding(o?.value ? (o.value as CrmImportEncoding) : null)}
                            matchTriggerWidth
                            buttonProps={{ className: 'w-full' }}
                            caret
                        />
                    </FormField>
                    {error && (
                        <p className="text-sm text-content-error" role="alert" id="crm-import-upload-error">
                            {error}
                        </p>
                    )}
                </div>
            </Modal.Body>
            <Modal.Footer>
                <Modal.Actions>
                    <Button variant="ghost" onClick={onClose} disabled={saving}>
                        {t('crm.common.cancel')}
                    </Button>
                    <Button variant="primary" onClick={() => void upload()} disabled={saving} loading={saving} id="crm-import-upload">
                        {t('crm.imports.upload.save')}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
