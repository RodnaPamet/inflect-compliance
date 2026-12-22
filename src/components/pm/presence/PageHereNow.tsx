'use client';

/**
 * "Here now" beside a page's title (Islestone module A28c; Islestone's
 * `PageHereNow.tsx`, sub-phase 4.3c, same licensor; its owner decisions 433 and
 * 434): the people in the page's own collaboration document, read from its
 * awareness, so a page needs no room of its own. A page's carets show where each
 * person is, so the row names who is here, dimmed when away, and not what they
 * are doing. Loaded on demand by the page's view, once the page's provider
 * exists.
 */
import type { HocuspocusProvider } from '@hocuspocus/provider';

import { useCurrentUserId } from '@/lib/tenant-context-provider';

import { HereNow } from './HereNow';
import { usePeopleHere } from './use-people-here';

export default function PageHereNow({ provider }: { provider: HocuspocusProvider }) {
    return <HereNow people={usePeopleHere(provider, useCurrentUserId(), false)} />;
}
