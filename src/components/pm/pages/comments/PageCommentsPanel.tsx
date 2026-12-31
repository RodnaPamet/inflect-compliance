'use client';

/**
 * A page's comments panel (Islestone module A26d; Islestone's
 * `PageCommentsPanel.tsx`, sub-phase 4.1d, same licensor; its owner decisions
 * 355 and 356).
 *
 * Conversations, oldest first: a root comment, on the whole page or on a range
 * of its text, and its replies, one level. A conversation on text quotes the
 * live text at its anchor, read through the page's comment bridge from the
 * editor; when that text has been removed it says so and stays, to be resolved
 * or deleted like any other. "Show in page" scrolls to the text, and a click on
 * a highlighted range shows its conversation. Resolved conversations fold away.
 * Every button follows what the server answered (`mayComment`, each comment's
 * `affordances`), never a role asked here. `?comment=<id>` (a bell's link)
 * opens that conversation. Files are attached while a comment is written and
 * stand under it (A32c; `page-comment-files.tsx`), where the deployment opened
 * attachments.
 */
import { formatDateTime } from '@inflect/ui/lib/format-date';
import { useTranslations } from 'next-intl';
import dynamic from 'next/dynamic';
import { useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';

import { useIsGuest } from '@/components/guest/guest-view';
import { ItemRichText } from '@/components/pm/item-text/ItemRichText';
import { ItemTextBox } from '@/components/pm/item-text/ItemTextBox';
import { memberLabel, useMembers } from '@/components/pm/work-items/data/use-work-config';
import type { CommentDraftFilesState } from '@/components/pm/work-items/detail/comment-files';
import { Button } from '@/components/ui/button';
import { ErrorState } from '@/components/ui/error-state';
import { useToast } from '@/components/ui/hooks';
import { Skeleton } from '@/components/ui/skeleton';
import { itemTextHasContent, type ItemTextDocument } from '@/lib/pm/item-text';
import { conversationsOf, type CommentAnchor, type PageCommentConversation, type PageCommentData } from '@/lib/pm/pages/comments';
import { Heading } from '@inflect/ui/components/ui/typography';

import { bridgeOf, type CommentBridge, type CommentBridgeSlot } from './comment-bridge';
import { usePageComments } from './use-page-comments';

const PageCommentDraftFiles = dynamic(() => import('./page-comment-files').then((m) => m.PageCommentDraftFiles), { ssr: false });
const PageCommentFiles = dynamic(() => import('./page-comment-files').then((m) => m.PageCommentFiles), { ssr: false });

const QUOTE_CLASS = 'min-w-0 flex-1 whitespace-pre-wrap break-words border-l-2 border-border-warning pl-2 text-xs text-content-default';

/** What is being written: a new conversation, a reply, or an edit. */
type Writing = { kind: 'new'; anchor: CommentAnchor | null; quote: string | null } | { kind: 'reply'; rootId: string } | { kind: 'edit'; commentId: string };

/** The text box with its button and Cancel. The text stays when the server refuses it. A comment being written on a page that takes files (`filesOf`) waits for them. */
function Composer({
    projectId,
    label,
    submitText,
    initial = null,
    filesOf = null,
    onSubmit,
    onCancel,
}: {
    /** The page's project, whose people a comment may name; null: the workspace's page. */
    projectId: string | null;
    label: string;
    submitText: string;
    initial?: ItemTextDocument | null;
    filesOf?: string | null;
    onSubmit: (doc: ItemTextDocument, uploadIds: string[]) => Promise<boolean>;
    onCancel: () => void;
}) {
    const tComposer = useTranslations('modules.pm.pages.comments');
    const [doc, setDoc] = useState<ItemTextDocument | null>(initial);
    const [busy, setBusy] = useState(false);
    const [files, setFiles] = useState<CommentDraftFilesState>({ busy: false, uploadIds: [] });
    const says = doc !== null && itemTextHasContent(doc);
    const submit = async () => {
        if (busy || files.busy || !doc || !says) return;
        setBusy(true);
        if (!(await onSubmit(doc, files.uploadIds))) setBusy(false);
    };
    const box = <ItemTextBox projectId={projectId} initial={initial} onChange={setDoc} onSubmit={() => void submit()} label={label} placeholder={tComposer('placeholder')} autoFocus />;
    return (
        <div className="space-y-tight">
            {filesOf === null ? (
                box
            ) : (
                <PageCommentDraftFiles pageId={filesOf} onChange={setFiles}>
                    {box}
                </PageCommentDraftFiles>
            )}
            <div className="flex gap-tight">
                <Button variant="secondary" size="sm" text={submitText} disabled={!says || busy || files.busy} onClick={() => void submit()} />
                <Button variant="ghost" size="sm" text={tComposer('cancel')} disabled={busy} onClick={onCancel} />
            </div>
        </div>
    );
}

/** What a conversation is on: the whole page, the live text at its anchor, or text since removed. */
function AnchorLine({ anchor, bridge, onReveal }: { anchor: CommentAnchor | null; bridge: CommentBridge; onReveal: () => void }) {
    const tAnchor = useTranslations('modules.pm.pages.comments');
    const editor = bridge.editor();
    if (!anchor || !editor) return <p className="text-xs text-content-muted">{anchor ? tAnchor('onText') : tAnchor('wholePage')}</p>;
    const text = editor.textAt(anchor);
    if (text === null) return <p className="text-xs italic text-content-muted">{tAnchor('anchorRemoved')}</p>;
    return (
        <div className="flex items-start gap-tight">
            <blockquote className={QUOTE_CLASS}>{text}</blockquote>
            <Button variant="ghost" size="sm" text={tAnchor('showInPage')} onClick={onReveal} />
        </div>
    );
}

export default function PageCommentsPanel({
    pageId,
    projectId,
    bridge: slot,
    files = false,
}: {
    pageId: string;
    /** The page's project, whose people a comment may name; null: the workspace's page. */
    projectId: string | null;
    /** `null` on a canvas (A29b): its comments are on the whole of it, so none names a piece of text. */
    bridge: CommentBridgeSlot | null;
    /** The deployment opened attachments (A32c). */
    files?: boolean;
}) {
    const t = useTranslations('modules.pm.pages.comments');
    const toast = useToast();
    const bridge = useMemo(() => bridgeOf(slot ?? {}), [slot]);
    const { data, error, writes } = usePageComments(pageId);
    const { byId } = useMembers();
    // Read again whenever the editor arrives or its document changes: the quoted text is the live one.
    useSyncExternalStore(
        useCallback((listener) => bridge.subscribe(listener), [bridge]),
        () => bridge.snapshot(),
        () => 0,
    );
    const [writing, setWriting] = useState<Writing | null>(null);
    const [active, setActive] = useState<string | null>(null);
    const [showResolved, setShowResolved] = useState(false);
    /** The conversation to bring into view, a new object each time it is asked for. */
    const [asked, setAsked] = useState<{ rootId: string } | null>(null);
    const list = useRef<HTMLDivElement>(null);

    const conversations = useMemo(() => conversationsOf(data?.comments ?? []), [data]);
    const open = useMemo(() => conversations.filter((c) => c.root.resolvedAt === null), [conversations]);
    const resolved = conversations.filter((c) => c.root.resolvedAt !== null);
    const nameOf = (userId: string) => memberLabel(byId.get(userId)) ?? t('aMember');

    // The open conversations' anchors are highlighted in the page; the active one stands out.
    useEffect(() => {
        bridge.setHighlights(
            open.flatMap((c) => (c.root.anchor ? [{ id: c.root.id, anchor: c.root.anchor }] : [])),
            active,
        );
        return () => bridge.setHighlights([], null);
    }, [active, bridge, open]);

    useEffect(() => {
        bridge.setShowConversation((rootId) => {
            setActive(rootId);
            setAsked({ rootId });
        });
        return () => bridge.setShowConversation(null);
    }, [bridge]);

    // `?comment=<id>`: the conversation the link names, a reply its root's, once.
    const linked = useSearchParams().get('comment');
    const named = linked ? data?.comments.find((c) => c.id === linked) : undefined;
    const linkedRoot = named ? (named.parentCommentId ?? named.id) : null;
    const [opened, setOpened] = useState<string | null>(null);
    if (linkedRoot && opened !== linkedRoot) {
        setOpened(linkedRoot);
        setActive(linkedRoot);
        setAsked({ rootId: linkedRoot });
        if (resolved.some((c) => c.root.id === linkedRoot)) setShowResolved(true);
    }
    useEffect(() => {
        if (!asked) return;
        const el = list.current?.querySelector<HTMLElement>(`[data-conversation-id="${CSS.escape(asked.rootId)}"]`);
        el?.scrollIntoView?.({ block: 'nearest' });
        el?.focus({ preventScroll: true });
    }, [asked]);

    // No guest sends a file to a page (8.4g).
    const guest = useIsGuest();
    const filesOf = files && !guest ? pageId : null;
    const withFiles = (uploadIds: string[]) => (uploadIds.length > 0 ? { uploadIds } : {});
    const stop = () => setWriting(null);
    /** Close the box once the server took the text. */
    const closing = async (sent: Promise<boolean>) => {
        const ok = await sent;
        if (ok) stop();
        return ok;
    };
    const startOnSelection = () => {
        const chosen = bridge.editor()?.selectionAnchor() ?? { refused: 'notReady' as const };
        if ('refused' in chosen) toast.error(chosen.refused === 'empty' ? t('selectFirst') : t('editorNotReady'));
        else setWriting({ kind: 'new', anchor: chosen.anchor, quote: chosen.text });
    };

    const commentView = (c: PageCommentData) => {
        const name = nameOf(c.authorUserId);
        const editing = writing?.kind === 'edit' && writing.commentId === c.id;
        return (
            <li key={c.id} className="space-y-tight">
                <p className="text-xs text-content-muted">
                    <span className="font-medium text-content-default">{name}</span> · {formatDateTime(c.createdAt)}
                    {c.editedAt && <> · {t('edited')}</>}
                </p>
                {editing ? <Composer projectId={projectId} label={t('editLabel')} submitText={t('save')} initial={c.body} onCancel={stop} onSubmit={(doc) => closing(writes.edit(c.id, doc))} /> : <ItemRichText document={c.body} mentions={c.mentions} />}
                {c.attachments.length > 0 && <PageCommentFiles pageId={pageId} files={c.attachments} author={name} onRemove={(file) => writes.removeFile(c.id, file)} onChanged={writes.reread} />}
                {!editing && (c.affordances.edit || c.affordances.deleteBasis) && (
                    <div className="flex gap-tight">
                        {c.affordances.edit && <Button variant="ghost" size="sm" text={t('edit')} aria-label={t('editBy', { name })} onClick={() => setWriting({ kind: 'edit', commentId: c.id })} />}
                        {c.affordances.deleteBasis && <Button variant="ghost" size="sm" text={t('delete')} aria-label={t('deleteBy', { name })} onClick={() => writes.remove(c)} />}
                    </div>
                )}
            </li>
        );
    };

    const conversationView = ({ root, replies }: PageCommentConversation) => {
        const isResolved = root.resolvedAt !== null;
        const name = nameOf(root.authorUserId);
        const headingId = `pm-page-conversation-${root.id}`;
        return (
            <article
                key={root.id}
                aria-labelledby={headingId}
                tabIndex={-1}
                data-conversation-id={root.id}
                className={`space-y-tight rounded-md border p-3 outline-none ${active === root.id ? 'border-border-emphasis' : 'border-border-subtle'}`}
                onFocus={() => setActive(root.id)}
            >
                <Heading level={3} id={headingId} className="sr-only">
                    {t('conversationBy', { name })}
                </Heading>
                {slot && <AnchorLine anchor={root.anchor} bridge={bridge} onReveal={() => root.anchor && bridge.editor()?.reveal(root.anchor)} />}
                <ul className="space-y-default">{[root, ...replies].map(commentView)}</ul>
                {writing?.kind === 'reply' && writing.rootId === root.id ? (
                    <Composer projectId={projectId} label={t('replyLabel')} submitText={t('reply')} filesOf={filesOf} onCancel={stop} onSubmit={(body, uploadIds) => closing(writes.add({ body, parentCommentId: root.id, ...withFiles(uploadIds) }))} />
                ) : (
                    data?.mayComment && (
                        <div className="flex flex-wrap gap-tight">
                            {!isResolved && <Button variant="secondary" size="sm" text={t('reply')} aria-label={t('replyTo', { name })} onClick={() => setWriting({ kind: 'reply', rootId: root.id })} />}
                            <Button
                                variant="secondary"
                                size="sm"
                                text={isResolved ? t('reopen') : t('resolve')}
                                aria-label={isResolved ? t('reopenBy', { name }) : t('resolveBy', { name })}
                                onClick={() => void writes.resolve(root.id, !isResolved).then((ok) => ok && toast.success(isResolved ? t('reopened') : t('resolved')))}
                            />
                        </div>
                    )
                )}
            </article>
        );
    };

    if (error && !data) return <ErrorState title={t('loadFailed')} />;
    if (!data) return <Skeleton className="h-16 w-full" />;
    return (
        <div className="space-y-default" ref={list}>
            {data.mayComment &&
                (writing?.kind === 'new' ? (
                    <div className="space-y-tight">
                        {slot && <p className="text-xs text-content-muted">{writing.anchor ? t('commentingOn') : t('wholePage')}</p>}
                        {writing.quote && <blockquote className={QUOTE_CLASS}>{writing.quote}</blockquote>}
                        <Composer projectId={projectId} label={t('newLabel')} submitText={t('comment')} filesOf={filesOf} onCancel={stop} onSubmit={(body, uploadIds) => closing(writes.add({ body, ...(writing.anchor ? { anchor: writing.anchor } : {}), ...withFiles(uploadIds) }))} />
                    </div>
                ) : (
                    <div className="flex flex-wrap gap-tight">
                        {/* On press the page keeps its selection: focus does not move. */}
                        {slot && <Button variant="secondary" size="sm" text={t('onSelection')} onMouseDown={(e) => e.preventDefault()} onClick={startOnSelection} />}
                        <Button variant="secondary" size="sm" text={slot ? t('onWholePage') : t('onCanvas')} onClick={() => setWriting({ kind: 'new', anchor: null, quote: null })} />
                    </div>
                ))}
            {conversations.length === 0 && <p className="text-sm text-content-muted">{t('none')}</p>}
            {open.map(conversationView)}
            {resolved.length > 0 && (
                <>
                    <Button
                        variant="ghost"
                        size="sm"
                        text={showResolved ? t('hideResolved', { count: resolved.length }) : t('showResolved', { count: resolved.length })}
                        aria-expanded={showResolved}
                        onClick={() => setShowResolved((v) => !v)}
                    />
                    {showResolved && resolved.map(conversationView)}
                </>
            )}
            {data.truncated && <p className="text-xs text-content-muted">{t('truncated')}</p>}
        </div>
    );
}
