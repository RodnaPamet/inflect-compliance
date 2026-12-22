'use client';

/**
 * "Here now", loaded on demand (Islestone module A28c; Islestone's
 * `lazy-here-now.tsx`, sub-phase 4.3c, same licensor; its owner decision 433):
 * the item's and the page's rows and the provider they use are in no route's
 * first load. Nothing shows while a chunk loads, and nothing if it cannot: "Here
 * now" is an aid, and the rest of the view is untouched.
 */
import type { HocuspocusProvider } from '@hocuspocus/provider';
import dynamic from 'next/dynamic';
import { Component, type ReactNode } from 'react';

import type { PresenceDoing } from '@/lib/pm/collab/presence';

const ItemHereNow = dynamic(() => import('./ItemHereNow'), { ssr: false });
const PageHereNow = dynamic(() => import('./PageHereNow'), { ssr: false });

class QuietBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
    override state = { failed: false };
    static getDerivedStateFromError() {
        return { failed: true };
    }
    override render() {
        return this.state.failed ? null : this.props.children;
    }
}

export function LazyItemHereNow({ workItemId, doing }: { workItemId: string; doing: PresenceDoing }) {
    return (
        <QuietBoundary>
            <ItemHereNow workItemId={workItemId} doing={doing} />
        </QuietBoundary>
    );
}

export function LazyPageHereNow({ provider }: { provider: HocuspocusProvider }) {
    return (
        <QuietBoundary>
            <PageHereNow provider={provider} />
        </QuietBoundary>
    );
}
