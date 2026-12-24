'use client';

/**
 * "Here now" on an item's detail, page and sheet (Islestone module A28c;
 * Islestone's `ItemHereNow.tsx`, sub-phase 4.3c, same licensor; its owner
 * decision 433). Loaded on demand (`./lazy-here-now.tsx`), so the provider's
 * code is in no route's first load.
 */
import type { PresenceDoing } from '@/lib/pm/collab/presence';

import { HereNow } from './HereNow';
import { useItemPresence } from './use-item-presence';

export default function ItemHereNow({ workItemId, doing }: { workItemId: string; doing: PresenceDoing }) {
    return <HereNow people={useItemPresence(workItemId, doing)} />;
}
