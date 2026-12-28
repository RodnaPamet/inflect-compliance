'use client';

/**
 * THE DISCUSSION ON AN ITEM (auditor step 8, #6037; owner decisions
 * 2026-11-30): a control, evidence, a finding or an audit checklist item.
 *
 * Top-level comments start threads, oldest first; replies sit under their
 * thread, one level deep. A reply to a reply goes into the same thread.
 *
 * What it offers is what the server takes: Post and Reply only when the list
 * says `canComment`, and Edit and Remove per comment from the server's own
 * `canEdit` / `canRemove`. A removed comment stays as "Comment removed", with
 * its replies under it. Removal waits five seconds behind an Undo (Epic 67).
 *
 * The text renders as plain text, never as HTML.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { mutate as swrMutate } from 'swr';

import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { Textarea } from '@/components/ui/textarea';
import { useToast, useToastWithUndo } from '@/components/ui/hooks';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import { apiErrorMessage } from '@/lib/api-error';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { COMMENT_MAX_LENGTH, type CommentTargetType } from '@/lib/comments/comment-rules';

export interface CommentItem {
    id: string;
    parentId: string | null;
    body: string | null;
    author: { id: string; name: string | null };
    createdAt: string;
    editedAt: string | null;
    removed: boolean;
    canEdit: boolean;
    canRemove: boolean;
}

export interface CommentThreadItem extends CommentItem {
    replies: CommentItem[];
}

export interface CommentListResponse {
    threads: CommentThreadItem[];
    truncated: boolean;
    canComment: boolean;
}

export function CommentThread({
    targetType,
    targetId,
    idPrefix = 'comments',
}: {
    targetType: CommentTargetType;
    targetId: string;
    /** Prefixes the element ids, so two threads on one page stay apart. */
    idPrefix?: string;
}) {
    const t = useTranslations('comments');
    const toast = useToast();
    const triggerUndoToast = useToastWithUndo();
    const apiUrl = useTenantApiUrl();
    const path = `/comments?targetType=${targetType}&targetId=${encodeURIComponent(targetId)}`;
    const listUrl = apiUrl(path);
    const query = useTenantSWR<CommentListResponse>(path);
    const [draft, setDraft] = useState('');
    const [busy, setBusy] = useState(false);

    async function send(url: string, method: 'POST' | 'PATCH', body: unknown): Promise<boolean> {
        setBusy(true);
        try {
            const res = await fetch(url, {
                method,
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body),
            });
            if (!res.ok) {
                toast.error(apiErrorMessage(await res.json().catch(() => null), t('failed')));
                return false;
            }
            await query.mutate();
            return true;
        } catch {
            toast.error(t('failed'));
            return false;
        } finally {
            setBusy(false);
        }
    }

    const post = (body: string, parentId: string | null) =>
        send(apiUrl('/comments'), 'POST', { targetType, targetId, body, parentId });
    const edit = (commentId: string, body: string) => send(apiUrl(`/comments/${commentId}`), 'PATCH', { body });

    const removeComment = (commentId: string) => {
        const previous = query.data;
        if (previous) {
            const markRemoved = (c: CommentItem): CommentItem =>
                c.id === commentId ? { ...c, removed: true, body: null, canEdit: false, canRemove: false } : c;
            void swrMutate(
                listUrl,
                { ...previous, threads: previous.threads.map((th) => ({ ...markRemoved(th), replies: th.replies.map(markRemoved) })) },
                { revalidate: false },
            );
        }
        triggerUndoToast({
            message: t('removedToast'),
            undoMessage: t('undo'),
            action: async () => {
                const res = await fetch(apiUrl(`/comments/${commentId}`), { method: 'DELETE' });
                if (!res.ok) throw new Error('Remove failed');
                void swrMutate(listUrl);
            },
            undoAction: () => {
                if (previous) void swrMutate(listUrl, previous, { revalidate: false });
            },
            onError: () => {
                if (previous) void swrMutate(listUrl, previous, { revalidate: false });
                toast.error(t('failed'));
            },
        });
    };

    // A response that is not a comment list (a stale cache entry, a test's
    // catch-all mock) reads as not loaded rather than breaking the item's page.
    const data = query.data && Array.isArray(query.data.threads) ? query.data : undefined;
    return (
        <section className="space-y-default" id={idPrefix} aria-labelledby={`${idPrefix}-heading`}>
            <p id={`${idPrefix}-heading`} className="text-xs font-medium uppercase tracking-widest text-content-subtle">
                {t('heading')}
            </p>

            {query.error && !data && <p className="text-sm text-content-error">{t('loadFailed')}</p>}
            {!data && !query.error && <p className="text-sm text-content-subtle animate-pulse">{t('loading')}</p>}

            {data && (
                <>
                    {data.threads.length === 0 && <p className="text-sm text-content-muted" id={`${idPrefix}-empty`}>{t('empty')}</p>}
                    <ul className="space-y-default" id={`${idPrefix}-list`}>
                        {data.threads.map((thread) => (
                            <li key={thread.id} className="space-y-tight" data-testid="comment-thread">
                                <CommentEntry comment={thread} idPrefix={idPrefix} busy={busy} onEdit={edit} onRemove={removeComment} />
                                {thread.replies.length > 0 && (
                                    <ul className="ml-default space-y-tight border-l border-border-subtle pl-default">
                                        {thread.replies.map((reply) => (
                                            <li key={reply.id}>
                                                <CommentEntry
                                                    comment={reply}
                                                    idPrefix={idPrefix}
                                                    busy={busy}
                                                    onEdit={edit}
                                                    onRemove={removeComment}
                                                />
                                            </li>
                                        ))}
                                    </ul>
                                )}
                                {data.canComment && <ReplyBox idPrefix={idPrefix} threadId={thread.id} busy={busy} onPost={post} />}
                            </li>
                        ))}
                    </ul>
                    {data.truncated && <p className="text-xs text-content-muted">{t('truncated')}</p>}

                    {data.canComment ? (
                        <form
                            className="space-y-tight"
                            onSubmit={async (e) => {
                                e.preventDefault();
                                if (!draft.trim()) return;
                                if (await post(draft, null)) setDraft('');
                            }}
                        >
                            <FormField label={t('newLabel')}>
                                <Textarea
                                    id={`${idPrefix}-new`}
                                    value={draft}
                                    maxLength={COMMENT_MAX_LENGTH}
                                    rows={3}
                                    placeholder={t('placeholder')}
                                    onChange={(e) => setDraft(e.target.value)}
                                />
                            </FormField>
                            <Button type="submit" variant="secondary" size="sm" id={`${idPrefix}-post`} loading={busy} disabled={!draft.trim()}>
                                {t('post')}
                            </Button>
                        </form>
                    ) : (
                        <p className="text-xs text-content-muted" id={`${idPrefix}-read-only`}>{t('readOnly')}</p>
                    )}
                </>
            )}
        </section>
    );
}

function CommentEntry({
    comment,
    idPrefix,
    busy,
    onEdit,
    onRemove,
}: {
    comment: CommentItem;
    idPrefix: string;
    busy: boolean;
    onEdit: (id: string, body: string) => Promise<boolean>;
    onRemove: (id: string) => void;
}) {
    const t = useTranslations('comments');
    const [editing, setEditing] = useState(false);
    const [text, setText] = useState(comment.body ?? '');

    if (comment.removed) {
        return (
            <p className="text-sm italic text-content-subtle" id={`${idPrefix}-comment-${comment.id}`}>
                {t('removed')}
            </p>
        );
    }

    return (
        <div className="space-y-tight" id={`${idPrefix}-comment-${comment.id}`}>
            <p className="text-xs text-content-muted">
                <span className="font-medium text-content-default">{comment.author.name ?? t('unknownAuthor')}</span>
                {' · '}
                {formatDateTime(comment.createdAt)}
                {comment.editedAt && ` · ${t('edited')}`}
            </p>
            {editing ? (
                <form
                    className="space-y-tight"
                    onSubmit={async (e) => {
                        e.preventDefault();
                        if (!text.trim()) return;
                        if (await onEdit(comment.id, text)) setEditing(false);
                    }}
                >
                    <FormField label={t('editLabel')}>
                        <Textarea
                            id={`${idPrefix}-edit-${comment.id}`}
                            value={text}
                            maxLength={COMMENT_MAX_LENGTH}
                            rows={3}
                            onChange={(e) => setText(e.target.value)}
                        />
                    </FormField>
                    <div className="flex flex-wrap gap-tight">
                        <Button type="button" variant="ghost" size="sm" onClick={() => setEditing(false)}>
                            {t('cancel')}
                        </Button>
                        <Button type="submit" variant="secondary" size="sm" loading={busy} disabled={!text.trim()}>
                            {t('save')}
                        </Button>
                    </div>
                </form>
            ) : (
                <p className="whitespace-pre-wrap text-sm text-content-default wrap-anywhere">{comment.body}</p>
            )}
            {!editing && (comment.canEdit || comment.canRemove) && (
                <div className="flex flex-wrap gap-tight">
                    {comment.canEdit && (
                        <Button
                            variant="ghost"
                            size="sm"
                            id={`${idPrefix}-edit-btn-${comment.id}`}
                            onClick={() => {
                                setText(comment.body ?? '');
                                setEditing(true);
                            }}
                        >
                            {t('edit')}
                        </Button>
                    )}
                    {comment.canRemove && (
                        <Button variant="ghost" size="sm" id={`${idPrefix}-remove-${comment.id}`} onClick={() => onRemove(comment.id)}>
                            {t('remove')}
                        </Button>
                    )}
                </div>
            )}
        </div>
    );
}

function ReplyBox({
    idPrefix,
    threadId,
    busy,
    onPost,
}: {
    idPrefix: string;
    threadId: string;
    busy: boolean;
    onPost: (body: string, parentId: string) => Promise<boolean>;
}) {
    const t = useTranslations('comments');
    const [open, setOpen] = useState(false);
    const [text, setText] = useState('');

    if (!open) {
        return (
            <Button variant="ghost" size="sm" id={`${idPrefix}-reply-${threadId}`} onClick={() => setOpen(true)}>
                {t('reply')}
            </Button>
        );
    }
    return (
        <form
            className="ml-default space-y-tight pl-default"
            onSubmit={async (e) => {
                e.preventDefault();
                if (!text.trim()) return;
                if (await onPost(text, threadId)) {
                    setText('');
                    setOpen(false);
                }
            }}
        >
            <FormField label={t('replyLabel')}>
                <Textarea
                    id={`${idPrefix}-reply-text-${threadId}`}
                    value={text}
                    maxLength={COMMENT_MAX_LENGTH}
                    rows={2}
                    placeholder={t('replyPlaceholder')}
                    onChange={(e) => setText(e.target.value)}
                />
            </FormField>
            <div className="flex flex-wrap gap-tight">
                <Button type="button" variant="ghost" size="sm" onClick={() => setOpen(false)}>
                    {t('cancel')}
                </Button>
                <Button type="submit" variant="secondary" size="sm" loading={busy} disabled={!text.trim()}>
                    {t('postReply')}
                </Button>
            </div>
        </form>
    );
}
