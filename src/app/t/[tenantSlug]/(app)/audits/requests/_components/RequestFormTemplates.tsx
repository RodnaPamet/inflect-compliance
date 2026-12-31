'use client';

/**
 * THE FORM'S FILES SECTION (Infleqt Audit 4Uf, #6449; owner decision 121):
 * template files the client downloads and fills, chosen on the request form
 * and attached when it is saved.
 *
 * Nothing is sent while the form is open. On save the form first writes the
 * request, then `applyTemplateChanges` removes the templates marked for
 * removal and uploads the chosen files, one at a time, and reports the names
 * of any that did not go through: the request is saved either way, and its
 * page offers the same section to try again. A large file is begun and then
 * goes on by itself, whatever page is open.
 */
import { useLocale, useTranslations } from 'next-intl';
import { FileDown, Undo2, X } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { FilePicker } from '@/components/ui/file-picker';
import { FormField } from '@/components/ui/form-field';
import { FormSection } from '@/components/ui/form-section';
import { type RequestTemplate } from '@/components/evidence-requests/RequestTemplateList';
import { formatBytes } from '@/lib/format-bytes';
import { goesInPieces, sendInPieces } from '@/lib/upload/any-size';

import { REQUEST_TEMPLATE_CAP, TEMPLATE_UPLOADS_ENDPOINT } from './RequestTemplatesSection';
import { EVIDENCE_REQUESTS_ENDPOINT } from './request-types';

export interface TemplateChanges {
    /** Files chosen on this form, not yet sent. */
    pending: File[];
    /** Ids of the request's templates to remove on save. */
    removing: string[];
}

export const NO_TEMPLATE_CHANGES: TemplateChanges = { pending: [], removing: [] };

export function hasTemplateChanges(c: TemplateChanges): boolean {
    return c.pending.length > 0 || c.removing.length > 0;
}

/**
 * Remove, then upload, one at a time. `failed` names the files that did not go
 * through (a removal that failed names the template's file); `sending` says a
 * large one is still on its way.
 */
export async function applyTemplateChanges(
    apiUrl: (path: string) => string,
    requestId: string,
    changes: TemplateChanges,
    existing: readonly RequestTemplate[],
): Promise<{ failed: string[]; sending: boolean }> {
    const base = `${EVIDENCE_REQUESTS_ENDPOINT}/${encodeURIComponent(requestId)}/templates`;
    const failed: string[] = [];
    let sending = false;
    for (const id of changes.removing) {
        const ok = await fetch(apiUrl(`${base}/${encodeURIComponent(id)}`), { method: 'DELETE' })
            .then((r) => r.ok)
            .catch(() => false);
        if (!ok) failed.push(existing.find((x) => x.id === id)?.fileName ?? id);
    }
    for (const file of changes.pending) {
        if (goesInPieces(file)) {
            const begun = await sendInPieces(apiUrl(TEMPLATE_UPLOADS_ENDPOINT), file, { purpose: 'REQUEST_TEMPLATE_FILE', targetId: requestId })
                .then(() => true)
                .catch(() => false);
            if (begun) sending = true;
            else failed.push(file.name || 'file');
            continue;
        }
        const form = new FormData();
        form.set('file', file);
        const ok = await fetch(apiUrl(base), { method: 'POST', body: form })
            .then((r) => r.ok)
            .catch(() => false);
        if (!ok) failed.push(file.name || 'file');
    }
    return { failed, sending };
}

export function RequestFormTemplates({
    existing,
    changes,
    onChange,
    pickerKey,
    onPicked,
}: {
    /** The request's templates when editing; empty on a new request. */
    existing: readonly RequestTemplate[];
    changes: TemplateChanges;
    onChange: (next: TemplateChanges) => void;
    /** Changes after each pick, so the picker clears. */
    pickerKey: number;
    onPicked: () => void;
}) {
    const locale = useLocale();
    const t = useTranslations('requestTemplates');
    const kept = existing.filter((x) => !changes.removing.includes(x.id)).length;
    const room = REQUEST_TEMPLATE_CAP - kept - changes.pending.length;

    return (
        <FormSection eyebrow={t('formSection')} data-testid="evidence-request-form-templates">
            <p className="text-sm text-content-muted">{t('formHint')}</p>
            {(existing.length > 0 || changes.pending.length > 0) && (
                <ul className="space-y-tight" id="evidence-request-form-template-list">
                    {existing.map((x) => {
                        const removing = changes.removing.includes(x.id);
                        return (
                            <li key={x.id} className="flex flex-wrap items-center justify-between gap-tight text-sm">
                                <span className="flex min-w-0 items-start gap-tight">
                                    <FileDown className="mt-0.5 size-4 shrink-0 text-content-muted" aria-hidden="true" />
                                    {/* The size follows the name's last word: a column of its own is a sliver on a phone. */}
                                    <span className="min-w-0 wrap-anywhere">
                                        <span className={removing ? 'text-content-subtle line-through' : undefined}>{x.fileName}</span>{' '}
                                        <span className="whitespace-nowrap text-xs text-content-muted">
                                            {removing ? t('willRemove') : x.sizeBytes !== null && formatBytes(x.sizeBytes, locale)}
                                        </span>
                                    </span>
                                </span>
                                <Button
                                    type="button"
                                    variant="ghost"
                                    size="sm"
                                    icon={removing ? <Undo2 /> : <X />}
                                    id={`evidence-request-form-template-${removing ? 'keep' : 'remove'}-${x.id}`}
                                    onClick={() =>
                                        onChange({
                                            ...changes,
                                            removing: removing
                                                ? changes.removing.filter((id) => id !== x.id)
                                                : [...changes.removing, x.id],
                                        })
                                    }
                                >
                                    {removing ? t('keep') : t('remove')}
                                </Button>
                            </li>
                        );
                    })}
                    {changes.pending.map((file, i) => (
                        <li key={`${file.name}-${i}`} className="flex flex-wrap items-center justify-between gap-tight text-sm">
                            <span className="flex min-w-0 items-start gap-tight">
                                <FileDown className="mt-0.5 size-4 shrink-0 text-content-muted" aria-hidden="true" />
                                <span className="min-w-0 wrap-anywhere">
                                    {file.name} <span className="whitespace-nowrap text-xs text-content-muted">{t('willAttach')}</span>
                                </span>
                            </span>
                            <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                icon={<X />}
                                id={`evidence-request-form-template-drop-${i}`}
                                onClick={() => onChange({ ...changes, pending: changes.pending.filter((_, j) => j !== i) })}
                            >
                                {t('remove')}
                            </Button>
                        </li>
                    ))}
                </ul>
            )}
            {room > 0 ? (
                <FormField label={t('fileLabel')} description={t('fileHint')}>
                    <FilePicker
                        key={pickerKey}
                        inputId="evidence-request-form-template-file"
                        chooseLabel={t('choose')}
                        onFileChange={(file) => {
                            if (!file) return;
                            onChange({ ...changes, pending: [...changes.pending, file] });
                            onPicked();
                        }}
                    />
                </FormField>
            ) : (
                <p className="text-sm text-content-muted" id="evidence-request-form-templates-full">
                    {t('full', { max: REQUEST_TEMPLATE_CAP })}
                </p>
            )}
        </FormSection>
    );
}
