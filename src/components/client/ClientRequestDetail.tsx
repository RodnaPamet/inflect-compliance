'use client';

/**
 * ONE EVIDENCE REQUEST, FOR THE CLIENT (Infleqt Audit 3b, #6237; owner
 * decisions 61-66; laid out in 4Ub, #6445, decisions 105-108).
 *
 * The shared `RequestPageBody`: the facts in a column (who asks, who is asked,
 * with Add colleagues under them), the description folding, then tabs for the
 * documents, the discussion and the history. Submit is the header's one
 * prominent button and asks for the note in a dialog; Recall is in "More".
 *
 * What the auditors asked for, why it came back if it did, what the company
 * has provided (uploads and web links, held on the request until an auditor
 * accepts it), the answer's note, and the discussion. Every button follows the
 * request's own `actions` and each item's `canRemove`, which the server
 * computed from the Client's scope, so the page offers exactly what the server
 * would take. A request the Client does not see reads as not found.
 */
import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Plus } from 'lucide-react';

import { EntityDetailLayout } from '@/components/layout/EntityDetailLayout';
import { ActionCluster } from '@/components/ui/ActionCluster';
import { Button } from '@/components/ui/button';
import { Modal } from '@/components/ui/modal';
import { FilePicker } from '@/components/ui/file-picker';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Input } from '@/components/ui/input';
import { MetaStrip } from '@/components/ui/meta-strip';
import { Textarea } from '@/components/ui/textarea';
import { Heading } from '@/components/ui/typography';
import { useToast, useToastWithUndo } from '@/components/ui/hooks';
import { formatDate, formatDateTime } from '@inflect/ui/lib/format-date';
import { apiErrorMessage, apiErrorReason } from '@/lib/api-error';
import { goesInPieces, sendInPieces, showUnfinished } from '@/lib/upload/any-size';
import { useUploadSaved } from '@/lib/upload/use-upload-saved';
import { RequestItemList, type RequestItem } from '@/components/evidence-requests/RequestItemList';
import { RequestTemplateList } from '@/components/evidence-requests/RequestTemplateList';
import { RequestHistoryList, RequestPageBody } from '@/components/evidence-requests/RequestPageBody';
import { RequestPeople } from '@/components/evidence-requests/RequestPeople';

import { CLIENT_STATUS_VARIANT, clientApi, type ClientRequestDetail as Detail } from './client-request-types';
import {
    acceptedKinds,
    refusalBeforeSending,
    uploadRefusalOf,
    type FileKind,
    type UploadLimits,
    type UploadRefusal,
} from './upload-limits';

const KNOWN_KINDS: ReadonlySet<string> = new Set<FileKind>(['pdf', 'word', 'excel', 'csv', 'text', 'json', 'zip', 'image']);
import { ClientCommentThread } from './ClientCommentThread';
import { AddColleagues } from './AddColleagues';
import { DescribeItemDialog, ItemDescriptionField } from './ItemDescription';
import { REQUEST_RESTRICTIONS } from '@/lib/audit-evidence-requests/restrictions';

export function ClientRequestDetail({ tenantSlug, requestId }: { tenantSlug: string; requestId: string }) {
    const t = useTranslations('clientRequests');
    const tp = useTranslations('requestPage');
    const tTemplates = useTranslations('requestTemplates');
    const toast = useToast();
    const router = useRouter();
    const triggerUndoToast = useToastWithUndo();
    const base = clientApi(tenantSlug, `/${encodeURIComponent(requestId)}`);
    const [r, setR] = useState<Detail | null>(null);
    const [loading, setLoading] = useState(true);
    const [notFound, setNotFound] = useState(false);
    /** The failed reply's body, worded at render so the fetch depends on the URL alone. */
    const [failure, setFailure] = useState<{ body: unknown } | null>(null);
    const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
    const [submitOpen, setSubmitOpen] = useState(false);
    /** The item whose description is being changed (4Um). */
    const [describing, setDescribing] = useState<RequestItem | null>(null);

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

    // A file sent in pieces is on the list only once it is saved.
    useUploadSaved((upload) => {
        if (upload.purpose !== 'CLIENT_REQUEST_FILE' || upload.targetId !== requestId) return;
        void load();
        router.refresh();
    });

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
                // The figures and My Day are read on the server and kept for half a
                // minute: without this, going back showed what stood before.
                router.refresh();
                return true;
            } catch {
                toast.error(failed);
                return false;
            }
        },
        [base, load, router, toast],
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
    const restrictionsApplying = r?.restrictions ? REQUEST_RESTRICTIONS.filter((k) => r.restrictions?.[k] === true) : [];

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
                            {
                                label: t('metaDue'),
                                value: r.dueDate ? `${formatDate(r.dueDate)}${r.overdue ? ` · ${t('overdue')}` : ''}` : t('noDue'),
                            },
                        ]}
                    />
                ) : undefined
            }
            // Left out when nothing is offered: an empty row would keep its height.
            actions={
                r && (r.actions.SUBMIT || r.actions.RECALL) ? (
                    <ActionCluster
                        data-testid="client-request-actions"
                        primary={
                            r.actions.SUBMIT
                                ? { label: t('submit'), onClick: () => setSubmitOpen(true), id: 'client-request-submit' }
                                : undefined
                        }
                        overflow={
                            r.actions.RECALL
                                ? [
                                      {
                                          label: t('recall'),
                                          id: 'client-request-recall',
                                          onClick: () => void act('/recall', { method: 'POST' }, t('recallFailed')),
                                      },
                                  ]
                                : undefined
                        }
                    />
                ) : undefined
            }
            loading={loading}
            error={failure ? { message: apiErrorMessage(failure.body, t('loadFailed')), onRetry: () => void load() } : null}
            empty={notFound ? { message: t('notFound') } : undefined}
            id="client-request-detail"
        >
            {r ? (
                <>
                    <RequestPageBody
                        idPrefix="client-request"
                        facts={[
                            { key: 'audit', label: tp('fact.audit'), value: r.auditTitle },
                            { key: 'number', label: tp('fact.request'), value: r.label },
                            { key: 'due', label: tp('fact.due'), value: r.dueDate ? formatDate(r.dueDate) : tp('noDue') },
                            {
                                key: 'requesters',
                                label: tp('fact.askedBy'),
                                // The primary owner is marked for the client too (4Ui, decision 135).
                                value: <RequestPeople people={r.requesters} idPrefix="client-request-requesters" />,
                            },
                            {
                                key: 'requestees',
                                label: tp('fact.askedOf'),
                                value: <RequestPeople people={r.requestees} idPrefix="client-request-requestees" />,
                            },
                            // The audit firm's named fields, read only (4Ug, decision 127).
                            ...(r.firmFields ?? []).map((f) => ({
                                key: `firm-field-${f.slot}`,
                                label: f.name,
                                value: f.value?.label ?? tp('noValue'),
                            })),
                            // The firm's restrictions on this request (4Ul): shown while one applies, never changed here.
                            ...(restrictionsApplying.length > 0
                                ? [
                                      {
                                          key: 'restrictions',
                                          label: t('restrictions.fact'),
                                          value: (
                                              <ul className="space-y-tight" id="client-request-restrictions">
                                                  {restrictionsApplying.map((k) => (
                                                      <li key={k} id={`client-request-restriction-${k}`}>
                                                          {t(`restrictions.${k}`)}
                                                      </li>
                                                  ))}
                                              </ul>
                                          ),
                                      },
                                  ]
                                : []),
                        ]}
                        factsFooter={
                            r.actions.REASSIGN ? (
                                <AddColleagues tenantSlug={tenantSlug} onRequest={r.requestees.map((p) => p.id)} onAct={act} />
                            ) : undefined
                        }
                        notice={
                            r.status === 'RETURNED' && r.returnReason ? (
                                <InlineNotice variant="warning" title={t('returnedTitle')} id="client-request-returned">
                                    <span className="whitespace-pre-wrap wrap-anywhere">{r.returnReason}</span>
                                </InlineNotice>
                            ) : r.status === 'SUBMITTED' ? (
                                <InlineNotice variant="info" id="client-request-submitted">
                                    {r.submittedAt ? t('submittedAt', { at: formatDateTime(r.submittedAt) }) : t('submitted')}
                                </InlineNotice>
                            ) : undefined
                        }
                        description={r.description}
                        tabs={[
                            {
                                key: 'documents',
                                label: tp('tabs.documents'),
                                count: items.length + (r.templates?.length ?? 0),
                                content: (
                                    <div className="space-y-section">
                                        {(r.templates?.length ?? 0) > 0 && (
                                            <section className="space-y-default" aria-labelledby="client-request-templates-heading">
                                                <Heading level={3} as="h2" id="client-request-templates-heading">
                                                    {tTemplates('heading')}
                                                </Heading>
                                                <p className="text-sm text-content-muted">{tTemplates('clientHint')}</p>
                                                <RequestTemplateList
                                                    idPrefix="client-request-templates"
                                                    templates={r.templates ?? []}
                                                    downloadHref={(x) => `${base}/templates/${encodeURIComponent(x.id)}/download`}
                                                />
                                            </section>
                                        )}
                                        <section className="space-y-default" aria-labelledby="client-request-items-heading">
                                            <Heading level={3} as="h2" id="client-request-items-heading">
                                                {t('sectionProvided')}
                                            </Heading>
                                            <p className="text-sm text-content-muted">{t('providedHint')}</p>
                                            <RequestItemList
                                                items={items}
                                                idPrefix="client-request-items"
                                                downloadHref={(item) => `${base}/items/${encodeURIComponent(item.id)}/download`}
                                                onRemove={removeItem}
                                                onEditDescription={setDescribing}
                                            />
                                            {r.actions.LINK && <AddItems tenantSlug={tenantSlug} requestId={requestId} onAct={act} limits={r.uploadLimits} />}
                                        </section>
                                        {r.responseNote && (
                                            <section className="space-y-tight" aria-labelledby="client-request-response-heading">
                                                <Heading level={3} as="h2" id="client-request-response-heading">
                                                    {t('responseHeading')}
                                                </Heading>
                                                <p className="whitespace-pre-wrap text-sm text-content-default wrap-anywhere" id="client-request-response">
                                                    {r.responseNote}
                                                </p>
                                            </section>
                                        )}
                                    </div>
                                ),
                            },
                            {
                                key: 'discussion',
                                label: tp('tabs.discussion'),
                                content: <ClientCommentThread url={`${base}/comments`} idPrefix="client-request-comments" />,
                            },
                            {
                                key: 'history',
                                label: tp('tabs.history'),
                                content: (
                                    <RequestHistoryList
                                        idPrefix="client-request"
                                        entries={r.history}
                                        nameOf={(id) => (id ? (r.history.find((h) => h.byUserId === id)?.byName ?? tp('someone')) : null)}
                                    />
                                ),
                            },
                        ]}
                    />
                    {describing && (
                        <DescribeItemDialog
                            key={describing.id}
                            item={describing}
                            onClose={() => setDescribing(null)}
                            onAct={act}
                        />
                    )}
                    {r.actions.SUBMIT && (
                        <SubmitDialog
                            open={submitOpen}
                            onClose={() => setSubmitOpen(false)}
                            initialNote={r.responseNote ?? ''}
                            hasItems={items.length > 0}
                            onAct={act}
                        />
                    )}
                </>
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
 * The upload states what it takes before a file is chosen, and a refusal is
 * said in place and in plain words (Infleqt Audit 3H, decisions 77 and 78): a
 * kind of file it does not take is not sent at all. A large file goes in
 * pieces, its progress in the uploads panel, and joins the list once saved.
 */
function AddItems({
    tenantSlug,
    requestId,
    onAct,
    limits,
}: {
    tenantSlug: string;
    requestId: string;
    onAct: Act;
    limits: UploadLimits;
}) {
    const toast = useToast();
    const tItems = useTranslations('clientRequests');
    const kinds = acceptedKinds(limits.acceptedTypes)
        .map((k) => (KNOWN_KINDS.has(k) ? tItems(`fileKinds.${k as FileKind}`) : k))
        .join(', ');
    const [refusal, setRefusal] = useState<UploadRefusal | null>(null);
    const refusalText = (r: UploadRefusal) =>
        r === 'WRONG_TYPE' ? tItems('uploadRefused.wrongType', { types: kinds }) : tItems('uploadRefused.infected');
    const [file, setFile] = useState<File | null>(null);
    const [fileTitle, setFileTitle] = useState('');
    const [fileDescription, setFileDescription] = useState('');
    const [pickerKey, setPickerKey] = useState(0);
    const [url, setUrl] = useState('');
    const [linkTitle, setLinkTitle] = useState('');
    const [linkDescription, setLinkDescription] = useState('');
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
        const title = fileTitle.trim();
        const description = fileDescription.trim();
        let kept: boolean;
        if (goesInPieces(file)) {
            kept = await sendInPieces(`/api/t/${tenantSlug}/client/uploads`, file, {
                purpose: 'CLIENT_REQUEST_FILE',
                targetId: requestId,
                details: { ...(title ? { title } : {}), ...(description ? { description } : {}) },
            }).then(
                () => true,
                (err: unknown) => {
                    toast.error((err instanceof Error && err.message) || tItems('uploadFailed'));
                    return false;
                },
            );
        } else {
            const form = new FormData();
            form.set('file', file);
            if (title) form.set('title', title);
            if (description) form.set('description', description);
            kept = await onAct('/files', { method: 'POST', body: form }, tItems('uploadFailed'), (body) => {
                const why = uploadRefusalOf(body);
                if (why) setRefusal(why);
                return why !== null;
            });
        }
        if (kept) {
            setFile(null);
            setFileTitle('');
            setFileDescription('');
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
                body: JSON.stringify({
                    url: url.trim(),
                    title: linkTitle.trim() || null,
                    description: linkDescription.trim() || null,
                }),
            },
            tItems('linkFailed'),
        );
        if (ok) {
            setUrl('');
            setLinkTitle('');
            setLinkDescription('');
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
                <FormField label={tItems('fileLabel')} description={tItems('uploadLimits', { types: kinds })}>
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
                <FormField label={tItems('itemTitleLabel')} description={tItems('itemTitleHint')}>
                    <Input id="client-request-file-title" value={fileTitle} maxLength={200} onChange={(e) => setFileTitle(e.target.value)} />
                </FormField>
                <ItemDescriptionField id="client-request-file-description" value={fileDescription} onChange={setFileDescription} />
                <Button type="submit" variant="secondary" icon={<Plus />} loading={busy === 'file'} disabled={!file || busy !== null} id="client-request-upload-submit">
                    {tItems('upload')}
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
                <FormField label={tItems('linkLabel')} description={tItems('linkHint')}>
                    <Input
                        id="client-request-link-url"
                        type="url"
                        inputMode="url"
                        value={url}
                        maxLength={2048}
                                                onChange={(e) => setUrl(e.target.value)}
                    />
                </FormField>
                <FormField label={tItems('itemTitleLabel')} description={tItems('itemTitleHint')}>
                    <Input id="client-request-link-title" value={linkTitle} maxLength={200} onChange={(e) => setLinkTitle(e.target.value)} />
                </FormField>
                <ItemDescriptionField id="client-request-link-description" value={linkDescription} onChange={setLinkDescription} />
                <Button type="submit" variant="secondary" icon={<Plus />} loading={busy === 'link'} disabled={!url.trim() || busy !== null} id="client-request-link-submit">
                    {tItems('addLink')}
                </Button>
            </form>
        </div>
    );
}

/**
 * Submit, from the header (decision 107): the note to the auditors, then the
 * step. An item or a note is needed, as the server holds.
 */
function SubmitDialog({
    open,
    onClose,
    initialNote,
    hasItems,
    onAct,
}: {
    open: boolean;
    onClose: () => void;
    initialNote: string;
    hasItems: boolean;
    onAct: Act;
}) {
    const tSubmit = useTranslations('clientRequests');
    const [note, setNote] = useState(initialNote);
    const [busy, setBusy] = useState(false);
    const ready = hasItems || note.trim().length > 0;
    const submit = async () => {
        if (!ready) return;
        setBusy(true);
        const ok = await onAct(
            '/submit',
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ responseNote: note.trim() || null }),
            },
            tSubmit('submitFailed'),
            (body) => {
                // It may have been begun on another device: show it, so it can be finished or cancelled.
                if (apiErrorReason(body) === 'FILE_ON_ITS_WAY') void showUnfinished().catch(() => undefined);
                return false;
            },
        );
        setBusy(false);
        if (ok) onClose();
    };
    return (
        <Modal
            showModal={open}
            setShowModal={(v) => {
                if (!v && !busy) onClose();
            }}
            size="sm"
            title={tSubmit('submitTitle')}
            preventDefaultClose={busy}
        >
            <Modal.Header title={tSubmit('submitTitle')} />
            <Modal.Body>
                <form
                    className="space-y-default"
                    id="client-request-submit-form"
                    onSubmit={(e) => {
                        e.preventDefault();
                        void submit();
                    }}
                >
                    <p className="text-sm text-content-muted">{tSubmit('submitDesc')}</p>
                    <FormField label={tSubmit('noteLabel')} description={tSubmit('noteHint')}>
                        <Textarea id="client-request-note" value={note} rows={3} maxLength={5000} onChange={(e) => setNote(e.target.value)} />
                    </FormField>
                    {!ready && (
                        <p className="text-sm text-content-muted" id="client-request-submit-empty">
                            {tSubmit('submitEmpty')}
                        </p>
                    )}
                </form>
            </Modal.Body>
            <Modal.Actions>
                <Button variant="ghost" size="sm" onClick={onClose} disabled={busy} id="client-request-submit-back">
                    {tSubmit('back')}
                </Button>
                <Button
                    variant="primary"
                    size="sm"
                    loading={busy}
                    disabled={!ready || busy}
                    onClick={() => void submit()}
                    id="client-request-submit-confirm"
                >
                    {tSubmit('submit')}
                </Button>
            </Modal.Actions>
        </Modal>
    );
}
