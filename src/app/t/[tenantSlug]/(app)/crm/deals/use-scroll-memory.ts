'use client';

/**
 * Bring the board or the list back where the person left it (Inflect
 * Business P04.3). The scroll position of the region that scrolls (the board
 * itself, or the list table's own viewport) is kept for the browser tab in
 * session storage, per workspace and view, and put back once the deals are
 * on screen again, so opening an account and coming back lands on the same
 * cards. Nothing about the deals is stored.
 */
import { useEffect, useRef, type RefObject } from 'react';
import { uiStorageKey } from '@/lib/ui-storage';

/** The list table scrolls inside its own region; the board scrolls itself. */
function scroller(root: HTMLElement): HTMLElement {
    return root.querySelector<HTMLElement>('[role="region"][tabindex="0"]') ?? root;
}

function read(key: string): { left: number; top: number } | null {
    try {
        const raw = window.sessionStorage.getItem(key);
        if (!raw) return null;
        const v = JSON.parse(raw) as { left?: unknown; top?: unknown };
        return typeof v.left === 'number' && typeof v.top === 'number' ? { left: v.left, top: v.top } : null;
    } catch {
        return null;
    }
}

export function useScrollMemory(root: RefObject<HTMLElement | null>, tenantSlug: string, view: string, ready: boolean): void {
    const key = uiStorageKey('crm-deals-scroll', tenantSlug, view);
    const restored = useRef<string | null>(null);

    useEffect(() => {
        const el = root.current ? scroller(root.current) : null;
        if (!el || !ready) return;
        if (restored.current !== key) {
            restored.current = key;
            const saved = read(key);
            if (saved) {
                el.scrollLeft = saved.left;
                el.scrollTop = saved.top;
            }
        }
        let frame = 0;
        const save = () => {
            cancelAnimationFrame(frame);
            frame = requestAnimationFrame(() => {
                try {
                    window.sessionStorage.setItem(key, JSON.stringify({ left: el.scrollLeft, top: el.scrollTop }));
                } catch {
                    // Storage full or refused: the position is simply not kept.
                }
            });
        };
        el.addEventListener('scroll', save, { passive: true });
        return () => {
            cancelAnimationFrame(frame);
            el.removeEventListener('scroll', save);
        };
    }, [root, key, ready]);
}
