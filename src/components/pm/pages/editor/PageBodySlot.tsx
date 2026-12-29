'use client';

/**
 * A page's body in its view (Islestone module A25; the lazy half of
 * Islestone's `PageBody.tsx`, sub-phase 4.1b, same licensor): the live
 * document and its editor are loaded with `next/dynamic` and `ssr: false`, so
 * Yjs, the provider and Tiptap ship only with an opened page, and are held
 * behind an error boundary that says the editor could not load. A canvas's body
 * (A29b, `components/pm/canvas/CanvasBody.tsx`) is loaded the same way, by the
 * page's kind; it takes comments on the whole canvas, so no bridge. A guest of the
 * project has no door to the live document (8.4g): both are shown as they were last
 * stored, a canvas as the words on it.
 */
import type { HocuspocusProvider } from '@hocuspocus/provider';
import dynamic from 'next/dynamic';
import { useTranslations } from 'next-intl';
import { Component, type ReactNode } from 'react';

import { useIsGuest } from '@/components/guest/guest-view';
import { Skeleton } from '@/components/ui/skeleton';
import type { CanvasPageKind } from '@/lib/pm/canvas/kind';
import type { CanvasPageItems } from '@/lib/pm/canvas/work-items';
import type { PageKindValue } from '@/lib/pm/pages/types';

import type { CommentBridgeSlot } from '../comments/comment-bridge';

const PageBody = dynamic(() => import('./PageBody').then((m) => m.PageBody), {
    ssr: false,
    loading: () => <Skeleton className="h-64 w-full" />,
});

const CanvasBody = dynamic(() => import('@/components/pm/canvas/CanvasBody').then((m) => m.CanvasBody), {
    ssr: false,
    loading: () => <Skeleton className="h-64 w-full" />,
});

const StoredPageText = dynamic(() => import('./StoredPageText'), { ssr: false, loading: () => <Skeleton className="h-64 w-full" /> });

class EditorBoundary extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
    override state = { failed: false };
    static getDerivedStateFromError() {
        return { failed: true };
    }
    override render() {
        return this.state.failed ? this.props.fallback : this.props.children;
    }
}

export function PageBodySlot({
    pageId,
    projectId,
    kind,
    canvasKind,
    comments,
    files,
    canvas,
    onProvider,
}: {
    pageId: string;
    /** Its project, whose people the text may name; null: the workspace's page. */
    projectId: string | null;
    kind: PageKindValue;
    /** What a canvas holds (A34d). */
    canvasKind: CanvasPageKind | null;
    comments: CommentBridgeSlot;
    /** The deployment opened attachments: the text or the canvas may take images (A32h). */
    files?: boolean;
    /** What a canvas offers with work items (A30a). */
    canvas?: CanvasPageItems;
    /** The page's connection while it is open, for "Here now" beside the title (A28c). */
    onProvider: (provider: HocuspocusProvider | null) => void;
}) {
    const t = useTranslations('modules.pm.pages.editor');
    if (useIsGuest()) return <StoredPageText key={pageId} pageId={pageId} />;
    return (
        // Another page is another document: nothing of the last one is kept.
        <EditorBoundary key={pageId} fallback={<p className="text-sm text-content-muted">{t('failedToLoad')}</p>}>
            {kind === 'CANVAS' ? <CanvasBody pageId={pageId} canvasKind={canvasKind} files={files} items={canvas} onProvider={onProvider} /> : <PageBody pageId={pageId} projectId={projectId} comments={comments} files={files} onProvider={onProvider} />}
        </EditorBoundary>
    );
}
