'use client';

/**
 * TEMPLATE FILES ON THE FIRM'S REQUEST PAGE (Infleqt Audit 4Uf, #6449; owner
 * decisions 120-123): the files the firm attached for the client to download
 * and fill. Everybody who sees the request reads and downloads them; Attach
 * and Remove are offered only on the request's own `actions.edit`, the
 * server's answer to whether this viewer may change it now.
 *
 * Removing waits out the undo window before the DELETE is sent; Undo puts the
 * template back. A refused upload is worded in place by its code. A large file
 * goes in pieces, its progress in the uploads panel, and is listed once saved.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Plus } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { FilePicker } from '@/components/ui/file-picker';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Heading } from '@/components/ui/typography';
import { useToast, useToastWithUndo } from '@/components/ui/hooks';
import { goesInPieces, sendInPieces } from '@/lib/upload/any-size';
import { useUploadSaved } from '@/lib/upload/use-upload-saved';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { uploadRefusalOf, type UploadRefusal } from '@/components/client/upload-limits';
import { RequestTemplateList, type RequestTemplate } from '@/components/evidence-requests/RequestTemplateList';

import { EVIDENCE_REQUESTS_ENDPOINT, refusalMessage, type EvidenceRequestRow } from './request-types';

/** At most this many templates on one request; the server holds the same. */
export const REQUEST_TEMPLATE_CAP = 10;

/** Where a template file too large for one request is sent. The staff frame's `UploadsHost` names it too. */
export const TEMPLATE_UPLOADS_ENDPOINT = `${EVIDENCE_REQUESTS_ENDPOINT}/template-uploads`;

export function RequestTemplatesSection({
    tenantSlug,
    request,
    onReload,
}: {
    tenantSlug: string;
    request: EvidenceRequestRow;
    /** Read the request again after a change. */
    onReload: () => Promise<unknown> | void;
}) {
    const t = useTranslations('requestTemplates');
    const toast = useToast();
    const triggerUndoToast = useToastWithUndo();
    const apiUrl = useTenantApiUrl();
    const base = `${EVIDENCE_REQUESTS_ENDPOINT}/${encodeURIComponent(request.id)}/templates`;
    const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
    const [file, setFile] = useState<File | null>(null);
    const [pickerKey, setPickerKey] = useState(0);
    const [busy, setBusy] = useState(false);
    const [refusal, setRefusal] = useState<UploadRefusal | null>(null);

    const templates = (request.templates ?? []).filter((x) => !hidden.has(x.id));
    const editable = request.actions.edit;
    const full = templates.length >= REQUEST_TEMPLATE_CAP;

    useUploadSaved((upload) => {
        if (upload.purpose === 'REQUEST_TEMPLATE_FILE' && upload.targetId === request.id) void onReload();
    });

    const attach = async () => {
        if (!file) return;
        setBusy(true);
        setRefusal(null);
        try {
            if (goesInPieces(file)) {
                await sendInPieces(apiUrl(TEMPLATE_UPLOADS_ENDPOINT), file, { purpose: 'REQUEST_TEMPLATE_FILE', targetId: request.id });
                setFile(null);
                setPickerKey((k) => k + 1);
                return;
            }
            const form = new FormData();
            form.set('file', file);
            const res = await fetch(apiUrl(base), { method: 'POST', body: form });
            if (!res.ok) {
                const body: unknown = await res.clone().json().catch(() => null);
                const why = uploadRefusalOf(body);
                if (why) setRefusal(why);
                else toast.error(await refusalMessage(res, t('attachFailed')));
                return;
            }
            setFile(null);
            setPickerKey((k) => k + 1);
            await onReload();
        } catch (err) {
            toast.error((goesInPieces(file) && err instanceof Error && err.message) || t('attachFailed'));
        } finally {
            setBusy(false);
        }
    };

    const removeTemplate = (template: RequestTemplate) => {
        setHidden((prev) => new Set(prev).add(template.id));
        const restore = () =>
            setHidden((prev) => {
                const next = new Set(prev);
                next.delete(template.id);
                return next;
            });
        triggerUndoToast({
            message: t('removed', { name: template.fileName }),
            undoMessage: t('undo'),
            action: async () => {
                const res = await fetch(apiUrl(`${base}/${encodeURIComponent(template.id)}`), { method: 'DELETE' });
                if (!res.ok) throw new Error(await refusalMessage(res, t('removeFailed')));
                await onReload();
                restore();
            },
            undoAction: restore,
            onError: () => {
                restore();
                toast.error(t('removeFailed'));
            },
        });
    };

    if (!editable && templates.length === 0) return null;

    return (
        <section className="space-y-default" aria-labelledby="evidence-request-templates-heading" id="evidence-request-templates">
            <Heading level={3} as="h2" id="evidence-request-templates-heading">
                {t('heading')}
            </Heading>
            <p className="text-sm text-content-muted">{t('firmHint')}</p>
            <RequestTemplateList
                idPrefix="evidence-request-templates"
                templates={templates}
                downloadHref={(x) =>
                    `/api/t/${encodeURIComponent(tenantSlug)}/audits/evidence-requests/${encodeURIComponent(request.id)}/templates/${encodeURIComponent(x.id)}/download`
                }
                onRemove={editable ? removeTemplate : undefined}
            />
            {editable &&
                (full ? (
                    <p className="text-sm text-content-muted" id="evidence-request-templates-full">
                        {t('full', { max: REQUEST_TEMPLATE_CAP })}
                    </p>
                ) : (
                    <form
                        className="space-y-default"
                        onSubmit={(e) => {
                            e.preventDefault();
                            void attach();
                        }}
                        id="evidence-request-template-attach"
                    >
                        <FormField label={t('fileLabel')} description={t('fileHint')}>
                            <FilePicker
                                key={pickerKey}
                                inputId="evidence-request-template-file"
                                onFileChange={(f) => {
                                    setFile(f);
                                    setRefusal(null);
                                }}
                            />
                        </FormField>
                        {refusal && (
                            <InlineNotice variant="error" icon={null} id="evidence-request-template-refused">
                                {t(`refused.${refusal}`)}
                            </InlineNotice>
                        )}
                        <Button
                            type="submit"
                            variant="secondary"
                            icon={<Plus />}
                            loading={busy}
                            disabled={!file || busy}
                            id="evidence-request-template-attach-submit"
                        >
                            {t('attach')}
                        </Button>
                    </form>
                ))}
        </section>
    );
}
