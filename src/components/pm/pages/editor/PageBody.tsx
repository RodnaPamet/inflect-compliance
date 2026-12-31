'use client';

/**
 * A page's body (Islestone module A25; Islestone's `PageBody.tsx`, sub-phase
 * 4.1b, same licensor): the live document and its editor, and a line that says
 * what the connection is doing: read only, offline, no longer allowed, or past
 * its size.
 *
 * A page of another release's schema than this browser's is not opened for
 * writing (`use-text-page.ts`): it is shown as one that cannot be reached is.
 *
 * Until the document has synced once there is nothing to show from it, so it is
 * never drawn, let alone offered for writing: a page whose editor service
 * cannot be reached is shown as it was last stored, read-only, and says so
 * (`StoredPageText.tsx`; the module's own, for a deployment where the
 * collaboration server does not run). The live editor takes its place when the
 * connection is made. The open connection is handed up (`onProvider`), so the
 * page's view can show who else is here (A28c). While the workspace may only read
 * the module there is no live document, and the page is read as it was last stored.
 */
import type { HocuspocusProvider } from '@hocuspocus/provider';
import dynamic from 'next/dynamic';
import { useTranslations } from 'next-intl';

import { useTextPage, type TextPage } from '@/components/pm/pages/editor/use-text-page';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Skeleton } from '@/components/ui/skeleton';

import type { CommentBridgeSlot } from '../comments/comment-bridge';
import { useConnectionHandedUp, usePageCollaboration, type PageCollaboration } from './use-page-collaboration';

const loading = () => <Skeleton className="h-64 w-full" />;
const PageEditor = dynamic(() => import('./PageEditor'), { ssr: false, loading });
const StoredPageText = dynamic(() => import('./StoredPageText'), { ssr: false, loading });

/** The sentence the connection's state needs, if any; `strong` when the person's changes are not being saved. */
function noteOf({ status, access, ready, otherSchema }: PageCollaboration & Pick<TextPage, 'otherSchema'>): { key: string; strong: boolean } | null {
    if (otherSchema && status !== 'forbidden') return { key: otherSchema === 'newer' ? 'newerVersion' : 'updating', strong: true };
    if (status === 'forbidden' || status === 'tooLarge' || status === 'unavailable') return { key: status, strong: true };
    if (status === 'offline') return { key: 'offline', strong: true };
    if (status === 'moduleReadOnly') return { key: status, strong: false };
    if (status === 'connecting') return { key: ready ? 'reconnecting' : 'connecting', strong: false };
    return access === 'read' ? { key: 'readOnly', strong: false } : null;
}

export function PageBody({ pageId, projectId, comments, files, onProvider }: { pageId: string; projectId: string | null; comments: CommentBridgeSlot; files?: boolean; onProvider?: (provider: HocuspocusProvider | null) => void }) {
    const t = useTranslations('modules.pm.pages.editor');
    const live = useTextPage(usePageCollaboration(pageId));
    const { doc, provider, status, access, ready } = live;
    const note = noteOf(live);
    useConnectionHandedUp(live, onProvider);
    return (
        <div className="space-y-tight" data-testid="pm-page-body" data-status={status}>
            {note &&
                (note.strong ? (
                    <InlineNotice variant="warning">{t(`status.${note.key}`)}</InlineNotice>
                ) : (
                    <p role="status" className="text-xs text-content-muted">
                        {t(`status.${note.key}`)}
                    </p>
                ))}
            {status === 'forbidden' ? null : ready && doc && provider ? (
                <PageEditor pageId={pageId} projectId={projectId} comments={comments} files={files} doc={doc} provider={provider} editable={access === 'write' && (status === 'connected' || status === 'offline')} />
            ) : status === 'unavailable' || status === 'moduleReadOnly' ? (
                <StoredPageText pageId={pageId} />
            ) : (
                loading()
            )}
        </div>
    );
}
