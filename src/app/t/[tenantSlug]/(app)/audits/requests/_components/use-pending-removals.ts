'use client';
/**
 * The rows a person took off behind the undo toast, until its window closes
 * (Infleqt Audit 4UH). They are hidden here and nowhere else: the cached read
 * keeps them, so reading it again meanwhile neither shows one nor loses a row
 * added since, and Undo only shows it again.
 *
 * The toast's delayed action is cancelled by its own Undo and nothing else. A
 * row put back another way, by picking or typing it again, is therefore put
 * back with `putBack`: shown at once, its toast dismissed, and the delayed
 * action finds its removal withdrawn (`commit` answers false) and does nothing.
 * Every removal is its own, so a row taken off, put back and taken off again
 * waits the whole of its second window.
 *
 * Kept outside the component, by the list's address, because the toasts are:
 * a delayed action outlives the panel it came from. A person who leaves the
 * tab and comes back within the window finds the row still hidden, and can
 * still put it back.
 */
import { useCallback, useSyncExternalStore } from 'react';

import { useToast } from '@/components/ui/hooks';

export interface PendingRemoval {
    /** The toast this removal waits behind, dismissed if the row is put back. */
    behind: (toastId: string | number) => void;
    /** Asked by the delayed action first: false when the row was put back meanwhile. */
    commit: () => boolean;
}

interface Waiting {
    toastId?: string | number;
}

const NONE: ReadonlySet<string> = new Set();
/** The hidden rows of each list; a new set for each change, so a reader sees it. */
const hiddenIn = new Map<string, ReadonlySet<string>>();
/** The removals whose window is still open, by list and row. */
const waitingIn = new Map<string, Map<string, Waiting>>();
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

function setHidden(list: string, change: (ids: Set<string>) => void): void {
    const next = new Set(hiddenIn.get(list) ?? NONE);
    change(next);
    if (next.size > 0) hiddenIn.set(list, next);
    else hiddenIn.delete(list);
    listeners.forEach((l) => l());
}

/** `list` is the address the rows were read from: one list, one set of removals. */
export function usePendingRemovals(list: string) {
    const toast = useToast();
    const hidden = useSyncExternalStore(
        subscribe,
        useCallback(() => hiddenIn.get(list) ?? NONE, [list]),
        () => NONE,
    );

    const waiting = (): Map<string, Waiting> => {
        const held = waitingIn.get(list) ?? new Map<string, Waiting>();
        waitingIn.set(list, held);
        return held;
    };

    /** Show the row again: Undo, a failed removal, or one the fresh read no longer holds. */
    const show = (id: string): void => {
        waiting().delete(id);
        setHidden(list, (ids) => ids.delete(id));
    };

    /** Hide the row while its removal waits. */
    const begin = (id: string): PendingRemoval => {
        const removal: Waiting = {};
        waiting().set(id, removal);
        setHidden(list, (ids) => ids.add(id));
        return {
            behind: (toastId) => {
                removal.toastId = toastId;
            },
            commit: () => {
                if (waiting().get(id) !== removal) return false;
                waiting().delete(id);
                return true;
            },
        };
    };

    /** Call a waiting removal off and show the row; false when none waits. */
    const putBack = (id: string): boolean => {
        const removal = waiting().get(id);
        if (!removal) return false;
        if (removal.toastId !== undefined) toast.dismiss(removal.toastId);
        show(id);
        return true;
    };

    return { hidden, begin, show, putBack };
}
