'use client';

/**
 * Evidence of a count or of one number of it (Infleqt Audit 7b-2): what is attached, a
 * new file, or something the audit already holds. A file too large for one request
 * goes in pieces and is attached when it has been saved.
 */
import { useMemo, useState } from 'react';
import { Paperclip } from 'lucide-react';

import { uploadRefusalOf } from '@/components/client/upload-limits';
import { Button } from '@/components/ui/button';
import { Combobox } from '@/components/ui/combobox';
import { FilePicker } from '@/components/ui/file-picker';
import { FormField } from '@/components/ui/form-field';
import { useToast, useToastWithUndo } from '@/components/ui/hooks';
import { InlineNotice } from '@/components/ui/inline-notice';
import { TextLink } from '@/components/ui/text-link';
import type { AttachmentView, CountResultsView } from '@/app-layer/usecases/audit-inventory-count-results';
import { apiDelete, apiPost } from '@/lib/api-client';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { unwrapCappedList, type CappedList } from '@/lib/list-backfill-cap';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { goesInPieces, sendInPieces } from '@/lib/upload/any-size';

import { wholeChoice } from '../../../../datasets/_components/dataset-ui';
import { ANSWER_MS, countPath, useCountWords } from '../../_components/count-ui';
import type { ResultsAt } from './use-act';

/** What an attachment is of, in words. Null: of what stands around it. */
type Of = (attachment: AttachmentView) => string | null;

export function AttachmentList({ at, attachments, of }: { at: ResultsAt; attachments: readonly AttachmentView[]; of?: Of }) {
    const words = useCountWords();
    const { t, tData, moment } = words;
    const apiUrl = useTenantApiUrl();
    const toast = useToast();
    const undoable = useToastWithUndo();
    const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
    const { results, readAgain } = at;
    const its = attachments.filter(({ id }) => !gone.has(id));
    const remove = ({ id }: AttachmentView) => {
        setGone((now) => new Set(now).add(id));
        const back = () => setGone((now) => new Set([...now].filter((one) => one !== id)));
        undoable({
            message: t('results.evidence.removed'),
            undoMessage: t('results.evidence.undo'),
            action: () => apiDelete(apiUrl(`${countPath(results.count.id)}/evidence/${encodeURIComponent(id)}`)),
            onCommit: () => readAgain(),
            undoAction: back,
            onError: (err) => {
                back();
                toast.error(words.refusal(err));
            },
        });
    };
    if (its.length === 0) return null;
    return (
        <ul className="space-y-tight text-sm" data-testid="count-attachments">
            {its.map((attachment) => {
                const { id, evidence, by, at: when, takenOff } = attachment;
                const about = of?.(attachment) ?? null;
                return (
                    <li key={id} className="flex flex-wrap items-center justify-between gap-tight pointer-coarse:min-h-11">
                        <span className="min-w-0 flex-1 basis-56 wrap-anywhere">
                            {evidence === null ? (
                                <span className="text-content-muted">{t('results.evidence.hidden')}</span>
                            ) : evidence.deleted || evidence.file === null ? (
                                <span className="text-content-default">{evidence.title}</span>
                            ) : (
                                <TextLink href={apiUrl(`/evidence/files/${encodeURIComponent(evidence.file.fileId)}/download`)} external>
                                    {evidence.title}
                                </TextLink>
                            )}
                            <span className="block text-xs text-content-muted">
                                {[evidence?.deleted ? t('results.evidence.deleted') : null, about, t('results.evidence.by', { name: by.name ?? tData('someone'), at: moment(when) }), takenOff && t('results.evidence.takenOffBy', { name: takenOff.by.name ?? tData('someone'), at: moment(takenOff.at) })].filter(Boolean).join('. ')}
                            </span>
                        </span>
                        {results.can.record && takenOff === null && (
                            <Button variant="ghost" size="sm" onClick={() => remove(attachment)}>
                                {t('results.evidence.remove')}
                            </Button>
                        )}
                    </li>
                );
            })}
        </ul>
    );
}

/** `entryId`: the one number it is of; null for the whole count. */
export function AttachEvidence({ at, entryId, id }: { at: ResultsAt; entryId: string | null; id: string }) {
    const words = useCountWords();
    const { t } = words;
    const apiUrl = useTenantApiUrl();
    const toast = useToast();
    const { results, onResults } = at;
    const [open, setOpen] = useState(false);
    const [file, setFile] = useState<File | null>(null);
    const [picked, setPicked] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    /** Saved, and not attached yet: the answer to attaching it was lost. */
    const [saved, setSaved] = useState<{ file: File; evidenceId: string } | null>(null);
    const library = useTenantSWR<CappedList<{ id: string; title: string }>>(open ? '/evidence' : null);
    const options = useMemo(() => {
        const attached = new Set(results.attachments.filter((one) => one.entryId === entryId).map(({ evidence }) => evidence?.id));
        return unwrapCappedList(library.data ?? { rows: [], truncated: false })
            .filter((one) => !attached.has(one.id))
            .map((one) => ({ value: one.id, label: one.title }));
    }, [library.data, results.attachments, entryId]);

    function close() {
        setOpen(false);
        setFile(null);
        setPicked(null);
        setSaved(null);
        setError(null);
    }
    async function attach() {
        setBusy(true);
        setError(null);
        try {
            let evidenceId = picked;
            if (file && goesInPieces(file)) {
                await sendInPieces(apiUrl('/uploads'), file, { purpose: 'INVENTORY_COUNT_EVIDENCE', targetId: results.count.id, ...(entryId ? { details: { entryId } } : {}) });
                toast.success(t('results.evidence.inPieces'));
                return close();
            }
            if (file) {
                evidenceId = saved?.file === file ? saved.evidenceId : null;
                if (evidenceId === null) {
                    const form = new FormData();
                    form.set('file', file);
                    form.set('title', file.name);
                    const res = await fetch(apiUrl('/evidence/uploads'), { method: 'POST', body: form });
                    const body: unknown = await res.json().catch(() => null);
                    if (!res.ok) {
                        const why = uploadRefusalOf(body);
                        return setError(why ? t(`results.evidence.refused.${why}`) : t('results.evidence.failed'));
                    }
                    evidenceId = (body as { id: string }).id;
                    setSaved({ file, evidenceId });
                }
            }
            if (evidenceId === null) return setError(t('results.evidence.choose'));
            onResults(await apiPost<CountResultsView>(apiUrl(`${countPath(results.count.id)}/evidence`), { evidenceId, entryId }, undefined, { signal: AbortSignal.timeout(ANSWER_MS) }));
            close();
        } catch (err) {
            setError((file && goesInPieces(file) && err instanceof Error && err.message) || words.refusal(err));
        } finally {
            setBusy(false);
        }
    }
    if (!results.can.record) return null;
    if (!open) {
        return (
            <Button variant="secondary" size="sm" icon={<Paperclip className="size-4" aria-hidden="true" />} onClick={() => setOpen(true)} id={id}>
                {t('results.evidence.attach')}
            </Button>
        );
    }
    return (
        <form
            className="space-y-default rounded-lg border border-border-subtle p-default"
            id={`${id}-form`}
            onSubmit={(e) => {
                e.preventDefault();
                void attach();
            }}
        >
            <FormField label={t('results.evidence.file')} description={t('results.evidence.fileHint')}>
                <FilePicker
                    inputId={`${id}-file`}
                    disabled={busy}
                    onFileChange={(next) => {
                        setFile(next);
                        setPicked(null);
                        setError(null);
                    }}
                />
            </FormField>
            {file === null && (
                <FormField label={t('results.evidence.existing')}>
                    <Combobox
                        id={`${id}-existing`}
                        options={options}
                        selected={options.find(({ value }) => value === picked) ?? null}
                        setSelected={(option) => (setPicked(option?.value ?? null), setError(null))}
                        placeholder={t('results.evidence.existingPlaceholder')}
                        loading={library.isLoading}
                        matchTriggerWidth
                        forceDropdown
                        {...wholeChoice(t('results.evidence.existing'), options.find(({ value }) => value === picked)?.label)}
                        caret
                    />
                </FormField>
            )}
            {error && (
                <InlineNotice variant="error" id={`${id}-error`}>
                    {error}
                </InlineNotice>
            )}
            <div className="flex flex-wrap gap-tight">
                <Button type="submit" variant="secondary" size="sm" loading={busy} disabled={busy} id={`${id}-save`}>
                    {t('results.evidence.save')}
                </Button>
                <Button variant="ghost" size="sm" onClick={close} disabled={busy}>
                    {t('enter.cancel')}
                </Button>
            </div>
        </form>
    );
}
