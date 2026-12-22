'use client';

/**
 * A request's discussion, for a Client (Infleqt Audit 3b, #6237): the thread
 * the auditors write in, read and answered through the Client namespace
 * (`/api/t/:slug/client/requests/:id/comments`). Post and Reply appear only
 * when the list says `canComment` (the request is asked of this person). A
 * Client edits and removes nothing here. The text renders as plain text.
 *
 * The product's `CommentThread` reads the firm's tenant context, which the
 * Client's frame does not carry; this is its read-and-post subset, on the
 * same `comments` words.
 */
import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';

import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { Textarea } from '@/components/ui/textarea';
import { useToast } from '@/components/ui/hooks';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import { apiErrorMessage } from '@/lib/api-error';
import { COMMENT_MAX_LENGTH } from '@/lib/comments/comment-rules';
import type { CommentItem, CommentListResponse } from '@/components/comments/CommentThread';

export function ClientCommentThread({ url, idPrefix }: { url: string; idPrefix: string }) {
    const t = useTranslations('comments');
    const toast = useToast();
    const [data, setData] = useState<CommentListResponse | null>(null);
    const [failed, setFailed] = useState(false);
    const [draft, setDraft] = useState('');
    const [busy, setBusy] = useState(false);

    const load = useCallback(async () => {
        try {
            const res = await fetch(url);
            if (!res.ok) {
                setFailed(true);
                return;
            }
            setData((await res.json()) as CommentListResponse);
            setFailed(false);
        } catch {
            setFailed(true);
        }
    }, [url]);

    useEffect(() => {
        // eslint-disable-next-line react-hooks/set-state-in-effect -- fetch on mount; the reply's setState lands async.
        void load();
    }, [load]);

    const post = async (body: string, parentId: string | null): Promise<boolean> => {
        setBusy(true);
        try {
            const res = await fetch(url, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ body, parentId }),
            });
            if (!res.ok) {
                toast.error(apiErrorMessage(await res.json().catch(() => null), t('failed')));
                return false;
            }
            await load();
            return true;
        } catch {
            toast.error(t('failed'));
            return false;
        } finally {
            setBusy(false);
        }
    };

    return (
        <section className="space-y-default" id={idPrefix}>
            {failed && !data && <p className="text-sm text-content-error">{t('loadFailed')}</p>}
            {!data && !failed && <p className="animate-pulse text-sm text-content-subtle">{t('loading')}</p>}
            {data && (
                <>
                    {data.threads.length === 0 && (
                        <p className="text-sm text-content-muted" id={`${idPrefix}-empty`}>
                            {t('empty')}
                        </p>
                    )}
                    <ul className="space-y-default" id={`${idPrefix}-list`}>
                        {data.threads.map((thread) => (
                            <li key={thread.id} className="space-y-tight" data-testid="comment-thread">
                                <Entry comment={thread} idPrefix={idPrefix} />
                                {thread.replies.length > 0 && (
                                    <ul className="ml-default space-y-tight border-l border-border-subtle pl-default">
                                        {thread.replies.map((reply) => (
                                            <li key={reply.id}>
                                                <Entry comment={reply} idPrefix={idPrefix} />
                                            </li>
                                        ))}
                                    </ul>
                                )}
                                {data.canComment && <Reply idPrefix={idPrefix} threadId={thread.id} busy={busy} onPost={post} />}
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
                        <p className="text-xs text-content-muted" id={`${idPrefix}-read-only`}>
                            {t('readOnly')}
                        </p>
                    )}
                </>
            )}
        </section>
    );
}

function Entry({ comment, idPrefix }: { comment: CommentItem; idPrefix: string }) {
    const t = useTranslations('comments');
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
            <p className="whitespace-pre-wrap text-sm text-content-default wrap-anywhere">{comment.body}</p>
        </div>
    );
}

function Reply({
    idPrefix,
    threadId,
    busy,
    onPost,
}: {
    idPrefix: string;
    threadId: string;
    busy: boolean;
    onPost: (body: string, parentId: string | null) => Promise<boolean>;
}) {
    const t = useTranslations('comments');
    const [open, setOpen] = useState(false);
    const [text, setText] = useState('');
    if (!open) {
        return (
            <Button type="button" variant="ghost" size="sm" onClick={() => setOpen(true)} id={`${idPrefix}-reply-${threadId}`}>
                {t('reply')}
            </Button>
        );
    }
    return (
        <form
            className="ml-default space-y-tight"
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
                    onChange={(e) => setText(e.target.value)}
                />
            </FormField>
            <div className="flex flex-wrap gap-tight">
                <Button type="button" variant="ghost" size="sm" onClick={() => setOpen(false)}>
                    {t('cancel')}
                </Button>
                <Button type="submit" variant="secondary" size="sm" loading={busy} disabled={!text.trim()}>
                    {t('post')}
                </Button>
            </div>
        </form>
    );
}
