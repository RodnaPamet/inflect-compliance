'use client';

/**
 * ONE EVIDENCE REQUEST, FOR THE CLIENT (Infleqt Audit 3b, #6237; owner
 * decisions 61-66).
 *
 * What the auditors asked for, why it came back if it did, what the company
 * has provided (uploads and web links, held on the request until an auditor
 * accepts it), the answer's note, and the discussion. Every button follows the
 * request's own `actions` and each item's `canRemove`, which the server
 * computed from the Client's scope, so the page offers exactly what the server
 * would take. A request the Client does not see reads as not found.
 */
import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Plus } from 'lucide-react';

import { EntityDetailLayout } from '@/components/layout/EntityDetailLayout';
import { Button } from '@/components/ui/button';
import { FilePicker } from '@/components/ui/file-picker';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Input } from '@/components/ui/input';
import { MetaStrip } from '@/components/ui/meta-strip';
import { Textarea } from '@/components/ui/textarea';
import { Heading } from '@/components/ui/typography';
import { useToast, useToastWithUndo } from '@/components/ui/hooks';
import { formatDate, formatDateTime } from '@inflect/ui/lib/format-date';
import { apiErrorMessage } from '@/lib/api-error';
import { RequestItemList, type RequestItem } from '@/components/evidence-requests/RequestItemList';

import { CLIENT_STATUS_VARIANT, clientApi, type ClientRequestDetail as Detail } from './client-request-types';
import {
    acceptedKinds,
    refusalBeforeSending,
    sizeText,
    uploadRefusalOf,
    type FileKind,
    type UploadLimits,
    type UploadRefusal,
} from './upload-limits';

const KNOWN_KINDS: ReadonlySet<string> = new Set<FileKind>(['pdf', 'word', 'excel', 'csv', 'text', 'json', 'zip', 'image']);
import { ClientCommentThread } from './ClientCommentThread';
import { AddColleagues } from './AddColleagues';

export function ClientRequestDetail({ tenantSlug, requestId }: { tenantSlug: string; requestId: string }) {
    const t = useTranslations('clientRequests');
    const toast = useToast();
    const triggerUndoToast = useToastWithUndo();
    const base = clientApi(tenantSlug, `/${encodeURIComponent(requestId)}`);
    const [r, setR] = useState<Detail | null>(null);
    const [loading, setLoading] = useState(true);
    const [notFound, setNotFound] = useState(false);
    /** The failed reply's body, worded at render so the fetch depends on the URL alone. */
    const [failure, setFailure] = useState<{ body: unknown } | null>(null);
    const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());

    const load = useCallback(async () => {
        setFailure(null);
        try {
            const res = await fetch(base);
            const body: unknown = await res.json().catch(() => null);
            if (res.status === 404) {
                setNotFound(true);
                return;
            }
            if (!res.ok) {
                setFailure({ body });
                return;
            }
            setR(body as Detail);
        } catch {
            setFailure({ body: null });
        } finally {
            setLoading(false);
        }
    }, [base]);

    useEffect(() => {
        // eslint-disable-next-line react-hooks/set-state-in-effect -- fetch on mount; the reply's setState lands async.
        void load();
    }, [load]);

    /**
     * POST/DELETE to the request's API, then reload. Returns whether it worked.
     * `onRefused` may take a refusal itself (an upload shows it in place); when
     * it returns true no toast is raised.
     */
    const act = useCallback(
        async (path: string, init: RequestInit, failed: string, onRefused?: (body: unknown) => boolean): Promise<boolean> => {
            try {
                const res = await fetch(`${base}${path}`, init);
                if (!res.ok) {
                    const body: unknown = await res.json().catch(() => null);
                    if (!onRefused?.(body)) toast.error(apiErrorMessage(body, failed));
                    return false;
                }
                await load();
                return true;
            } catch {
                toast.error(failed);
                return false;
            }
        },
        [base, load, toast],
    );

    const removeItem = (item: RequestItem) => {
        setHidden((prev) => new Set(prev).add(item.id));
        const restore = () =>
            setHidden((prev) => {
                const next = new Set(prev);
                next.delete(item.id);
                return next;
            });
        triggerUndoToast({
            message: t('removedToast', { title: item.title }),
            undoMessage: t('undo'),
            action: async () => {
                const res = await fetch(`${base}/items/${encodeURIComponent(item.id)}`, { method: 'DELETE' });
                if (!res.ok) throw new Error('Remove failed');
                await load();
                restore();
            },
            undoAction: restore,
            onError: () => {
                restore();
                toast.error(t('removeFailed'));
            },
        });
    };

    const crumbs = [
        { label: t('title'), href: `/t/${encodeURIComponent(tenantSlug)}/client` },
        { label: r ? r.label : t('titleFallback') },
    ];
    const items = r ? r.items.filter((i) => !hidden.has(i.id)) : [];

    return (
        <EntityDetailLayout
            breadcrumbs={crumbs}
            title={r ? `${r.label} · ${r.title}` : t('titleFallback')}
            meta={
                r ? (
                    <MetaStrip
                        items={[
                            {
                                kind: 'status',
                                label: t('metaStatus'),
                                value: t(`status.${r.status}`),
                                variant: CLIENT_STATUS_VARIANT[r.status],
                            },
                            { label: t('metaAudit'), value: r.auditTitle },
                            {
                                label: t('metaDue'),
                                value: r.dueDate ? `${formatDate(r.dueDate)}${r.overdue ? ` · ${t('overdue')}` : ''}` : t('noDue'),
                            },
                        ]}
                    />
                ) : undefined
            }
            actions={
                r?.actions.RECALL ? (
                    <Button
                        variant="secondary"
                        id="client-request-recall"
                        onClick={() => void act('/recall', { method: 'POST' }, t('recallFailed'))}
                    >
                        {t('recall')}
                    </Button>
                ) : undefined
            }
            loading={loading}
            error={failure ? { message: apiErrorMessage(failure.body, t('loadFailed')), onRetry: () => void load() } : null}
            empty={notFound ? { message: t('notFound') } : undefined}
            id="client-request-detail"
        >
            {r ? (
                <div className="space-y-section" data-testid="client-request-detail">
                    {r.status === 'RETURNED' && r.returnReason && (
                        <InlineNotice variant="warning" title={t('returnedTitle')} id="client-request-returned">
                            <span className="whitespace-pre-wrap">{r.returnReason}</span>
                        </InlineNotice>
                    )}
                    {r.status === 'SUBMITTED' && (
                        <InlineNotice variant="info" id="client-request-submitted">
                            {r.submittedAt ? t('submittedAt', { at: formatDateTime(r.submittedAt) }) : t('submitted')}
                        </InlineNotice>
                    )}

                    <section className="space-y-default" aria-labelledby="client-request-asked-heading">
                        <Heading level={2} id="client-request-asked-heading">
                            {t('sectionAsked')}
                        </Heading>
                        <p className="whitespace-pre-wrap text-sm text-content-default" id="client-request-description">
                            {r.description || t('noDescription')}
                        </p>
                        <div className="flex flex-wrap items-center gap-compact">
                            <p className="min-w-0 flex-1 text-sm text-content-muted" id="client-request-requestees">
                                {t('askedOf', { names: r.requestees.map((p) => p.name ?? t('someone')).join(', ') || t('nobody') })}
                            </p>
                            {r.actions.REASSIGN && (
                                <AddColleagues
                                    tenantSlug={tenantSlug}
                                    onRequest={r.requestees.map((p) => p.id)}
                                    onAct={act}
                                />
                            )}
                        </div>
                    </section>

                    <section className="space-y-default" aria-labelledby="client-request-items-heading">
                        <Heading level={2} id="client-request-items-heading">
                            {t('sectionProvided')}
                        </Heading>
                        <p className="text-sm text-content-muted">{t('providedHint')}</p>
                        <RequestItemList
                            items={items}
                            idPrefix="client-request-items"
                            downloadHref={(item) => `${base}/items/${encodeURIComponent(item.id)}/download`}
                            onRemove={removeItem}
                        />
                        {r.actions.LINK && <AddItems onAct={act} limits={r.uploadLimits} />}
                    </section>

                    {(r.actions.SUBMIT || r.responseNote) && (
                        <section className="space-y-default" aria-labelledby="client-request-answer-heading">
                            <Heading level={2} id="client-request-answer-heading">
                                {t('sectionAnswer')}
                            </Heading>
                            {r.actions.SUBMIT ? (
                                <SubmitForm initialNote={r.responseNote ?? ''} canSubmit={items.length > 0} onAct={act} />
                            ) : (
                                <p className="whitespace-pre-wrap text-sm text-content-default" id="client-request-response">
                                    {r.responseNote}
                                </p>
                            )}
                        </section>
                    )}

                    <section className="space-y-default" aria-labelledby="client-request-comments-heading">
                        <Heading level={2} id="client-request-comments-heading">
                            {t('sectionComments')}
                        </Heading>
                        <ClientCommentThread url={`${base}/comments`} idPrefix="client-request-comments" />
                    </section>
                </div>
            ) : null}
        </EntityDetailLayout>
    );
}

export type Act = (
    path: string,
    init: RequestInit,
    failed: string,
    onRefused?: (body: unknown) => boolean,
) => Promise<boolean>;

/**
 * Upload a file, or add a web link. Shown only while the request takes them.
 * The upload states its limits before a file is chosen, and a refusal is said
 * in place and in plain words (Infleqt Audit 3H, decisions 77 and 78): a file
 * the limits refuse is not sent at all.
 */
function AddItems({ onAct, limits }: { onAct: Act; limits: UploadLimits }) {
    const t = useTranslations('clientRequests');
    const kinds = acceptedKinds(limits.acceptedTypes)
        .map((k) => (KNOWN_KINDS.has(k) ? t(`fileKinds.${k as FileKind}`) : k))
        .join(', ');
    const size = sizeText(limits.maxBytes);
    const [refusal, setRefusal] = useState<UploadRefusal | null>(null);
    const refusalText = (r: UploadRefusal) =>
        r === 'TOO_LARGE'
            ? t('uploadRefused.tooLarge', { size })
            : r === 'WRONG_TYPE'
                ? t('uploadRefused.wrongType', { types: kinds })
                : t('uploadRefused.infected');
    const [file, setFile] = useState<File | null>(null);
    const [fileTitle, setFileTitle] = useState('');
    const [pickerKey, setPickerKey] = useState(0);
    const [url, setUrl] = useState('');
    const [linkTitle, setLinkTitle] = useState('');
    const [busy, setBusy] = useState<'file' | 'link' | null>(null);

    const upload = async () => {
        if (!file) return;
        const before = refusalBeforeSending(file, limits);
        if (before) {
            setRefusal(before);
            return;
        }
        setRefusal(null);
        setBusy('file');
        const form = new FormData();
        form.set('file', file);
        if (fileTitle.trim()) form.set('title', fileTitle.trim());
        const kept = await onAct('/files', { method: 'POST', body: form }, t('uploadFailed'), (body) => {
            const why = uploadRefusalOf(body);
            if (why) setRefusal(why);
            return why !== null;
        });
        if (kept) {
            setFile(null);
            setFileTitle('');
            setPickerKey((k) => k + 1);
        }
        setBusy(null);
    };

    const addLink = async () => {
        if (!url.trim()) return;
        setBusy('link');
        const ok = await onAct(
            '/links',
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ url: url.trim(), title: linkTitle.trim() || null }),
            },
            t('linkFailed'),
        );
        if (ok) {
            setUrl('');
            setLinkTitle('');
        }
        setBusy(null);
    };

    return (
        <div className="grid grid-cols-1 gap-default md:grid-cols-2">
            <form
                className="space-y-default rounded-md border border-border-subtle p-4"
                onSubmit={(e) => {
                    e.preventDefault();
                    void upload();
                }}
                id="client-request-upload"
            >
                <FormField label={t('fileLabel')} description={t('uploadLimits', { size, types: kinds })}>
                    <FilePicker
                        key={pickerKey}
                        inputId="client-request-file"
                        accept={limits.acceptedTypes.join(',')}
                        onFileChange={(f) => {
                            setFile(f);
                            setRefusal(f ? refusalBeforeSending(f, limits) : null);
                        }}
                    />
                </FormField>
                {refusal && (
                    <InlineNotice variant="error" icon={null} id="client-request-upload-refused">
                        {refusalText(refusal)}
                    </InlineNotice>
                )}
                <FormField label={t('itemTitleLabel')} description={t('itemTitleHint')}>
                    <Input id="client-request-file-title" value={fileTitle} maxLength={200} onChange={(e) => setFileTitle(e.target.value)} />
                </FormField>
                <Button type="submit" variant="secondary" icon={<Plus />} loading={busy === 'file'} disabled={!file || busy !== null} id="client-request-upload-submit">
                    {t('upload')}
                </Button>
            </form>
            <form
                className="space-y-default rounded-md border border-border-subtle p-4"
                onSubmit={(e) => {
                    e.preventDefault();
                    void addLink();
                }}
                id="client-request-link"
            >
                <FormField label={t('linkLabel')} description={t('linkHint')}>
                    <Input
                        id="client-request-link-url"
                        type="url"
                        inputMode="url"
                        value={url}
                        maxLength={2048}
                                                onChange={(e) => setUrl(e.target.value)}
                    />
                </FormField>
                <FormField label={t('itemTitleLabel')} description={t('itemTitleHint')}>
                    <Input id="client-request-link-title" value={linkTitle} maxLength={200} onChange={(e) => setLinkTitle(e.target.value)} />
                </FormField>
                <Button type="submit" variant="secondary" icon={<Plus />} loading={busy === 'link'} disabled={!url.trim() || busy !== null} id="client-request-link-submit">
                    {t('addLink')}
                </Button>
            </form>
        </div>
    );
}

/** The answer's note and Submit: an item or a note is needed. */
function SubmitForm({ initialNote, canSubmit, onAct }: { initialNote: string; canSubmit: boolean; onAct: Act }) {
    const t = useTranslations('clientRequests');
    const [note, setNote] = useState(initialNote);
    const [busy, setBusy] = useState(false);
    const ready = canSubmit || note.trim().length > 0;
    return (
        <form
            className="space-y-default"
            id="client-request-submit-form"
            onSubmit={async (e) => {
                e.preventDefault();
                if (!ready) return;
                setBusy(true);
                await onAct(
                    '/submit',
                    {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ responseNote: note.trim() || null }),
                    },
                    t('submitFailed'),
                );
                setBusy(false);
            }}
        >
            <FormField label={t('noteLabel')} description={t('noteHint')}>
                <Textarea id="client-request-note" value={note} rows={3} maxLength={5000} onChange={(e) => setNote(e.target.value)} />
            </FormField>
            <Button type="submit" variant="primary" loading={busy} disabled={!ready} id="client-request-submit">
                {t('submit')}
            </Button>
        </form>
    );
}
