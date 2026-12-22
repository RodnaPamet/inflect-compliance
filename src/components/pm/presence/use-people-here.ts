'use client';

/**
 * The people a provider's awareness names (Islestone module A28c), read again
 * whenever somebody comes, goes or changes: "Here now" on an item and on a page.
 * `withDoing` false leaves what they do unsaid (a page).
 */
import type { HocuspocusProvider } from '@hocuspocus/provider';
import { useEffect, useState } from 'react';

import { hereNowPeople, type HereNowPeople } from '@/lib/pm/collab/presence';

const NOBODY: HereNowPeople = { shown: [], more: [] };

export function usePeopleHere(provider: HocuspocusProvider | null, viewerUserId: string, withDoing: boolean): HereNowPeople {
    const [read, setRead] = useState<{ of: HocuspocusProvider; people: HereNowPeople } | null>(null);
    useEffect(() => {
        const awareness = provider?.awareness;
        if (!provider || !awareness) return undefined;
        const change = () => setRead({ of: provider, people: hereNowPeople(awareness.getStates() as Map<number, Record<string, unknown>>, viewerUserId, { withDoing }) });
        change();
        awareness.on('change', change);
        return () => awareness.off('change', change);
    }, [provider, viewerUserId, withDoing]);
    // A room that was left shows nobody, whatever it last said.
    return read && read.of === provider ? read.people : NOBODY;
}
