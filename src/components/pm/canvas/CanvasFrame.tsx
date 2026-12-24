'use client';

/**
 * Where the canvas editor is drawn (Islestone module A29b, A30b; Islestone's
 * `CanvasBody.tsx` and `CanvasVersionView.tsx`, same licensor): a named region
 * holding `CanvasEditor.tsx`, the only file that loads tldraw, brought in through
 * `next/dynamic` so it is in no route's first load, and what is shown in its
 * place when it fails to load or to draw. The live canvas and a version's
 * drawing both stand in it, a stacking context of its own: tldraw's toolbars and
 * watermark hold z-indexes that would else stand over a dialog
 * (`tests/guards/pm-canvas-editor-single-seam.test.ts`).
 */
import dynamic from 'next/dynamic';
import { Component, type ReactNode } from 'react';

import { Skeleton } from '@/components/ui/skeleton';

import type { CanvasEditorProps } from './CanvasEditor';

const CanvasEditor = dynamic(() => import('./CanvasEditor'), { ssr: false, loading: () => <Skeleton className="h-full w-full" /> });

class CanvasBoundary extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
    override state = { failed: false };
    static getDerivedStateFromError() {
        return { failed: true };
    }
    override render() {
        return this.state.failed ? this.props.fallback : this.props.children;
    }
}

export function CanvasFrame({ label, height, fallback, ...editor }: CanvasEditorProps & { label: string; height: string; fallback: ReactNode }) {
    return (
        <CanvasBoundary fallback={fallback}>
            <section aria-label={label} className={`isolate w-full rounded-md border border-border-subtle ${height}`}>
                <CanvasEditor {...editor} />
            </section>
        </CanvasBoundary>
    );
}
