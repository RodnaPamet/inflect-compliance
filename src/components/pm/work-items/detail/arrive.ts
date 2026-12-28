/**
 * Taking a person from a comment to the agent session it asked, and back
 * (Islestone module 6.3d): the item's page switches the tab, and the panel that
 * holds the place scrolls to it and puts the focus there once it is read, for the
 * keyboard and for a screen reader as for the eye.
 */
import { useEffect } from 'react';

/** Marks the place a person is brought to; only `arriveAt` makes such an element focusable. */
export const ARRIVAL_CLASS = 'outline-none focus:ring-2 focus:ring-ring';

/** Where one of the item's links leads, until the panel that holds it has brought the person there. */
export interface Arrival {
    kind: 'session' | 'comment';
    id: string;
}

function arriveAt(el: HTMLElement): void {
    if (el.tabIndex < 0) {
        // Focusable for this once, so a click on it does nothing later.
        el.tabIndex = -1;
        el.addEventListener('blur', () => el.removeAttribute('tabindex'), { once: true });
    }
    el.scrollIntoView?.({ block: 'center' });
    el.focus({ preventScroll: true });
}

/**
 * Bring the person to `id` once `read`, by the element `find` gives: the place
 * itself, or what stands for it where it is not shown. Null waits for the next read.
 */
export function useArrival(id: string | null, read: unknown, find: (id: string) => HTMLElement | null, onArrived?: () => void): void {
    useEffect(() => {
        const el = id === null || !read ? null : find(id);
        if (!el) return;
        arriveAt(el);
        onArrived?.();
        // `find` and `onArrived` are the render's own; what changes the answer is the place and the read.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [id, read]);
}
