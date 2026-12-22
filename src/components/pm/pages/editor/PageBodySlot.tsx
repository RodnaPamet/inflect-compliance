'use client';

/**
 * A page's body in its view (Islestone module A25; the lazy half of
 * Islestone's `PageBody.tsx`, sub-phase 4.1b, same licensor): the live
 * document and its editor are loaded with `next/dynamic` and `ssr: false`, so
 * Yjs, the provider and Tiptap ship only with an opened page, and are held
 * behind an error boundary that says the editor could not load.
 */
import type { HocuspocusProvider } from '@hocuspocus/provider';
import dynamic from 'next/dynamic';
import { useTranslations } from 'next-intl';
import { Component, type ReactNode } from 'react';

import { Skeleton } from '@/components/ui/skeleton';

import type { CommentBridgeSlot } from '../comments/comment-bridge';

const PageBody = dynamic(() => import('./PageBody').then((m) => m.PageBody), {
    ssr: false,
    loading: () => <Skeleton className="h-64 w-full" />,
});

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
    comments,
    onProvider,
}: {
    pageId: string;
    comments: CommentBridgeSlot;
    /** The page's connection while it is open, for "Here now" beside the title (A28c). */
    onProvider: (provider: HocuspocusProvider | null) => void;
}) {
    const t = useTranslations('modules.pm.pages.editor');
    return (
        // Another page is another document: nothing of the last one is kept.
        <EditorBoundary key={pageId} fallback={<p className="text-sm text-content-muted">{t('failedToLoad')}</p>}>
            <PageBody pageId={pageId} comments={comments} onProvider={onProvider} />
        </EditorBoundary>
    );
}
