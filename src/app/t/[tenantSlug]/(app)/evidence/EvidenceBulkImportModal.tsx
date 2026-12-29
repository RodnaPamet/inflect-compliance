'use client';

/**
 * Import a ZIP of evidence: choose the archive, and what every record it
 * makes is given.
 *
 * An archive one request can carry is posted to `/evidence/imports`; a larger
 * one is sent in pieces and handed to the uploads panel
 * (`@/lib/upload/any-size`). Both end in an import the server works through by
 * itself, and `EvidenceImports` says how each one stands.
 */
import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { useTranslations } from 'next-intl';
import { useSWRConfig } from 'swr';

import { Button } from '@/components/ui/button';
import { Modal } from '@/components/ui/modal';
import { FormField } from '@/components/ui/form-field';
import { EntityPicker } from '@/components/ui/entity-picker';
import { FileDropzone, type FileDropzoneHandle, type FileUploadHandler } from '@/components/ui/FileDropzone';
import { goesInPieces, sendInPieces } from '@/lib/upload/any-size';
import { uploadWithProgress, UploadHttpError } from '@/lib/upload/upload-with-progress';
import { apiErrorMessage } from '@/lib/api-error';
import { CACHE_KEYS } from '@/lib/swr-keys';
import { EvidenceImportList } from './EvidenceImports';

export interface EvidenceBulkImportModalProps {
    open: boolean;
    setOpen: Dispatch<SetStateAction<boolean>>;
    tenantSlug: string;
    apiUrl: (path: string) => string;
    /**
     * Offer the default control. It links every imported record to that
     * control, which needs the coarse write tier AND `controls.edit`, a key a
     * custom role on a write-tier base can lack (#4326). Without it the field
     * is not shown and the import sends no control.
     */
    canEditControlLinks: boolean;
}

export function EvidenceBulkImportModal({
    open,
    setOpen,
    tenantSlug,
    apiUrl,
    canEditControlLinks,
}: EvidenceBulkImportModalProps) {
    const tx = useTranslations('evidence');
    const { mutate: readAgain } = useSWRConfig();
    const dropzoneRef = useRef<FileDropzoneHandle>(null);

    const [error, setError] = useState('');
    const [picked, setPicked] = useState(false);
    const [busy, setBusy] = useState(false);
    // Given to every record the archive becomes.
    const [defaultControlId, setDefaultControlId] = useState('');
    const [importFolder, setImportFolder] = useState('');

    useEffect(() => {
        if (!open) return;
        // eslint-disable-next-line react-hooks/set-state-in-effect -- a reopened form starts empty
        setError('');
        setPicked(false);
        setBusy(false);
        setDefaultControlId('');
        setImportFolder('');
    }, [open]);

    const onUpload = useCallback<FileUploadHandler>(
        async (file, ctx) => {
            // One control: the route and the pieces take `controlId`, singular.
            const options = {
                ...(defaultControlId && { controlId: defaultControlId }),
                ...(importFolder.trim() && { folder: importFolder.trim() }),
            };
            try {
                if (goesInPieces(file)) {
                    await sendInPieces(apiUrl('/uploads'), file, { purpose: 'EVIDENCE_ARCHIVE', details: options });
                    ctx.handOver();
                    // The uploads panel has it now, and lies under this form.
                    setOpen(false);
                    return;
                }
                const form = new FormData();
                form.append('file', file);
                for (const [name, value] of Object.entries(options)) form.append(name, value);
                await uploadWithProgress(apiUrl('/evidence/imports'), form, {
                    onProgress: (p) => ctx.onProgress(p.percent),
                    signal: ctx.signal,
                });
                await readAgain(apiUrl(CACHE_KEYS.evidence.imports()));
            } catch (err) {
                if (!ctx.signal.aborted) {
                    setError(
                        (err instanceof UploadHttpError
                            ? apiErrorMessage(err.parsedBody, err.message)
                            : err instanceof Error && err.message) || tx('bulkImport.bulkImportFailed'),
                    );
                }
                throw err;
            }
        },
        [apiUrl, defaultControlId, importFolder, readAgain, setOpen, tx],
    );

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        if (busy) return;
        setError('');
        setBusy(true);
        await dropzoneRef.current?.startAll();
        setBusy(false);
        // Sent or refused, the archive is chosen again before it is sent again.
        setPicked(false);
    };

    const close = () => {
        dropzoneRef.current?.cancelAll();
        setOpen(false);
    };

    return (
        <Modal
            showModal={open}
            setShowModal={setOpen}
            size="md"
            title={tx('bulkImport.title')}
            description={tx('bulkImport.descriptionModal')}
            preventDefaultClose={busy}
        >
            <Modal.Header
                title={tx('bulkImport.title')}
                description={tx('bulkImport.descriptionHeader')}
            />
            <Modal.Form id="bulk-import-form" onSubmit={handleSubmit}>
                <Modal.Body>
                    {error && (
                        <div
                            className="mb-4 rounded-lg border border-border-error bg-bg-error px-3 py-2 text-sm text-content-error"
                            id="bulk-import-error"
                            role="alert"
                            data-testid="evidence-bulk-import-error"
                        >
                            {error}
                        </div>
                    )}

                    <FileDropzone
                        ref={dropzoneRef}
                        inputId="bulk-import-input"
                        accept=".zip,application/zip"
                        multiple={false}
                        autoStart={false}
                        maxFileSizeMB={null}
                        disabled={busy}
                        onPick={() => {
                            setPicked(true);
                            setError('');
                        }}
                        onUpload={onUpload}
                        title={tx('bulkImport.dropTitle')}
                        hint={tx('bulkImport.dropHint')}
                    />

                    <div className="mt-default grid grid-cols-1 gap-default sm:grid-cols-2">
                        {canEditControlLinks && (
                        <FormField
                            label={tx('bulkImport.defaultControlLabel')}
                            description={tx('bulkImport.defaultControlDesc')}
                        >
                            <EntityPicker
                                id="bulk-import-control-input"
                                tenantSlug={tenantSlug}
                                entityType="CONTROL"
                                value={defaultControlId}
                                onChange={setDefaultControlId}
                                placeholder={tx('bulkImport.defaultControlPlaceholder')}
                                testId="bulk-import-control-picker"
                            />
                        </FormField>
                        )}
                        <FormField label={tx('bulkImport.folderLabel')}>
                            <input
                                id="bulk-import-folder-input"
                                type="text"
                                className="input w-full"
                                placeholder={tx('bulkImport.folderPlaceholder')}
                                list="evidence-folder-suggestions"
                                value={importFolder}
                                onChange={(e) => setImportFolder(e.target.value)}
                                disabled={busy}
                                autoComplete="off"
                            />
                        </FormField>
                    </div>

                    <EvidenceImportList />
                </Modal.Body>

                <Modal.Actions>
                    <Button
                        variant="secondary"
                        size="sm"
                        id="bulk-import-cancel-btn"
                        onClick={close}
                    >
                        {tx(busy ? 'bulkImport.cancel' : 'bulkImport.close')}
                    </Button>
                    <Button
                        type="submit"
                        variant="primary"
                        size="sm"
                        id="bulk-import-submit-btn"
                        disabled={!picked || busy}
                    >
                        {tx(busy ? 'bulkImport.uploading' : 'bulkImport.startImport')}
                    </Button>
                </Modal.Actions>
            </Modal.Form>
        </Modal>
    );
}
