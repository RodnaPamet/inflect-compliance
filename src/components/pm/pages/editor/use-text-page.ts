'use client';

/**
 * A text page's live document, offered for writing only where the document, the
 * server that loaded it and this browser are of one page schema (Islestone
 * module A25c; the module's own; `src/lib/pm/pages/schema-revision.ts`).
 *
 * A document of another schema is as good as one that cannot be reached: the
 * page is shown as it was last stored, read-only (`unavailable`), and
 * `otherSchema` says which side is behind. The connection stays open either
 * way, so what this tab had not sent yet still goes, and a page that waited for
 * the server's release opens by itself when the server states the revision.
 */
import { useCallback, useSyncExternalStore } from 'react';

import { PAGE_META_MAP, pageRevisionStanding, type PageRevisionStanding } from '@/lib/pm/pages/schema-revision';

import type { PageCollaboration } from './use-page-collaboration';

export interface TextPage extends PageCollaboration {
    /** `newer`: saved by a newer app than this tab's; `older`: the server has not been updated yet. */
    otherSchema: Exclude<PageRevisionStanding, 'current'> | null;
}

export function useTextPage(live: PageCollaboration): TextPage {
    const { doc, ready } = live;
    const subscribe = useCallback(
        (changed: () => void) => {
            const meta = doc?.getMap<unknown>(PAGE_META_MAP);
            meta?.observe(changed);
            return () => meta?.unobserve(changed);
        },
        [doc],
    );
    // Before the first sync the document says nothing, and nothing is offered from it.
    const standing = useSyncExternalStore(subscribe, () => (doc && ready ? pageRevisionStanding(doc) : 'current'));
    if (standing === 'current') return { ...live, otherSchema: null };
    return { ...live, ready: false, status: live.status === 'forbidden' ? 'forbidden' : 'unavailable', otherSchema: standing };
}
