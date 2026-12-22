'use client';

/**
 * A canvas's body (Islestone module A29b; Islestone's
 * `components/canvas/CanvasBody.tsx`, sub-phases 4.2a and 4.2b, same licensor;
 * its owner decisions 376, 387 and 389 to 391).
 *
 * The canvas rides the page's collaboration document (`usePageCollaboration`),
 * and the editor (`CanvasEditor.tsx`, the only file that loads tldraw) binds a
 * tldraw store to it. The editor comes in through `next/dynamic` once the
 * document has synced, so tldraw is in no route's first load.
 *
 * A line says what the connection and the canvas are doing: read only, offline,
 * no longer allowed, saved by another version, full (with the count and the
 * limit), and how many changes were not kept because a canvas does not take
 * them. Below `md` the canvas is a read-only preview (decision 391).
 *
 * Its words are always there to read: where the editor cannot be reached the
 * canvas is shown as it was last stored, a list with one item a shape
 * (`StoredPageText.tsx`, as a page is), and where the editor fails to load, the
 * live document's own.
 *
 * The open connection is handed up, so the page's view shows who else is here
 * beside the title, as on a page (A28c).
 *
 * What the canvas offers with work items (A30a) comes from the page, asked on
 * the server.
 *
 * Nothing of the product's is drawn over the canvas: its bottom-right corner,
 * where tldraw's watermark is, is never covered or clipped.
 */
import type { HocuspocusProvider } from '@hocuspocus/provider';
import dynamic from 'next/dynamic';
import { useTranslations } from 'next-intl';
import { Component, useEffect, useState, type ReactNode } from 'react';
import type * as Y from 'yjs';

import { useTheme } from '@/components/theme/ThemeProvider';
import { useIsBelowMd } from '@/components/ui/hooks';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Skeleton } from '@/components/ui/skeleton';
import type { CanvasPageItems } from '@/lib/pm/canvas/work-items';
import type { CanvasBindingStatus } from '@/lib/pm/canvas/yjs-binding';
import { useTenantContext } from '@/lib/tenant-context-provider';

import { useConnectionHandedUp, usePageCollaboration } from '../pages/editor/use-page-collaboration';

const CanvasEditor = dynamic(() => import('./CanvasEditor'), { ssr: false, loading: () => <Skeleton className="h-full w-full" /> });
const StoredPageText = dynamic(() => import('../pages/editor/StoredPageText'), { ssr: false, loading: () => <Skeleton className="h-64 w-full" /> });

class CanvasBoundary extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
    override state = { failed: false };
    static getDerivedStateFromError() {
        return { failed: true };
    }
    override render() {
        return this.state.failed ? this.props.fallback : this.props.children;
    }
}

/** What the boundary shows: that the canvas could not load and its shapes' words, in the order the server stores them. */
function CanvasTextFallback({ doc }: { doc: Y.Doc }) {
    const tFallback = useTranslations('modules.pm.pages.canvas');
    const [texts, setTexts] = useState<string[]>([]);
    useEffect(() => {
        let gone = false;
        void import('@/lib/pm/canvas/projection').then(({ projectCanvasDoc }) => {
            if (!gone) setTexts(projectCanvasDoc(doc).texts);
        });
        return () => {
            gone = true;
        };
    }, [doc]);
    return (
        <div className="space-y-tight text-sm text-content-muted" data-testid="pm-canvas-failed">
            <p>{tFallback('failedToLoad')}</p>
            {texts.length > 0 && (
                <>
                    <p>{tFallback('itsText')}</p>
                    <ul className="list-disc space-y-tight pl-6 text-content-default">
                        {texts.map((text, i) => (
                            <li key={i} className="whitespace-pre-wrap">
                                {text}
                            </li>
                        ))}
                    </ul>
                </>
            )}
        </div>
    );
}

/** The sentence each cap has when an addition would pass it. */
const FULL = { shapes: 'fullShapes', bindings: 'fullConnectors', workItemShapes: 'fullItems' } as const;

export function CanvasBody({ pageId, items, onProvider }: { pageId: string; items?: CanvasPageItems; onProvider?: (provider: HocuspocusProvider | null) => void }) {
    const t = useTranslations('modules.pm.pages.canvas');
    const { theme } = useTheme();
    const { userId } = useTenantContext();
    const small = useIsBelowMd();
    const live = usePageCollaboration(pageId);
    const { doc, provider, status, access, ready, full: refusedFull } = live;
    useConnectionHandedUp(live, onProvider);
    const [binding, setBinding] = useState<CanvasBindingStatus | null>(null);
    const full = binding?.full ?? refusedFull;

    /** What the person must know because their changes are not kept, or not yet. */
    const warnings: string[] = [];
    /** What the canvas is, said quietly. */
    const notes: string[] = [];
    if (status === 'forbidden' || status === 'offline' || status === 'unavailable') warnings.push(t(`status.${status}`));
    else if (status === 'tooLarge' && !full) warnings.push(t('status.tooLarge'));
    else if (status === 'connecting') notes.push(t(ready ? 'status.reconnecting' : 'status.connecting'));
    if (ready && status !== 'forbidden') {
        if (binding?.mode === 'otherVersion') warnings.push(t('status.otherVersion'));
        if (full) warnings.push(t(FULL[full.cap], { count: full.count, limit: full.limit }));
        if (status === 'tooLarge' && full) warnings.push(t('status.stopped'));
        if (binding && binding.refused > 0) warnings.push(t('refused', { count: binding.refused }));
        if (small) notes.push(t('smallScreen'));
        else if (access === 'read') notes.push(t('status.readOnly'));
    }

    return (
        <div className="space-y-tight" data-testid="pm-canvas-body" data-status={status}>
            {warnings.length > 0 && <InlineNotice variant="warning">{warnings.join(' ')}</InlineNotice>}
            {notes.length > 0 && (
                <p role="status" className="text-xs text-content-muted">
                    {notes.join(' ')}
                </p>
            )}
            {status === 'forbidden' ? null : ready && doc && provider ? (
                <CanvasBoundary fallback={<CanvasTextFallback doc={doc} />}>
                    <section aria-label={t('label')} className="h-[65vh] min-h-[24rem] w-full rounded-md border border-border-subtle">
                        <CanvasEditor
                            pageId={pageId}
                            items={items}
                            theme={theme}
                            doc={doc}
                            provider={provider}
                            userId={userId}
                            editable={!small && access === 'write' && (status === 'connected' || status === 'offline')}
                            variant={small ? 'preview' : 'editor'}
                            onStatus={setBinding}
                        />
                    </section>
                </CanvasBoundary>
            ) : status === 'unavailable' ? (
                <StoredPageText pageId={pageId} />
            ) : (
                <Skeleton className="h-64 w-full" />
            )}
        </div>
    );
}
