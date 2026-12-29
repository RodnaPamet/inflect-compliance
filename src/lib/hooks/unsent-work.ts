/**
 * WORK KEPT ON THIS DEVICE UNTIL THE SERVER HAS SAVED IT: one storage entry each,
 * under the workspace and the person whose it is, so nobody else's is ever read and
 * two open pages cannot overwrite each other. Whoever signs out by hand is asked
 * about theirs first (`use-sign-out.ts`).
 *
 * What an entry holds is its owner's to say, and is text. Where the device allows no
 * storage it is kept in the page, which `isOnlyInPage` tells.
 */
import { uiStorageKey } from '@/lib/ui-storage';

const NAME = 'unsent';

/** Under what the entries of one kind of work are kept. The ids hold no `:`. */
export const unsentPrefix = (of: { tenantId: string; userId: string }, ...kind: string[]) => `${uiStorageKey(NAME, of.tenantId, of.userId, ...kind)}:`;

/** Of those the storage did not take. */
const inPage = new Map<string, string>();
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((tell) => tell());

function storage(): Storage | null {
    try {
        return typeof window === 'undefined' ? null : window.localStorage;
    } catch {
        return null;
    }
}

export function unsentKeys(prefix: string): string[] {
    const kept: string[] = [];
    try {
        const store = storage();
        for (let i = 0; store && i < store.length; i++) kept.push(store.key(i) ?? '');
    } catch {
        // Nothing can be read, so nothing is kept there.
    }
    return [...new Set([...kept, ...inPage.keys()])].filter((key) => key.startsWith(prefix));
}

export function readUnsent(key: string): string | null {
    try {
        return inPage.get(key) ?? storage()?.getItem(key) ?? null;
    } catch {
        return null;
    }
}

export function keepUnsent(key: string, text: string): void {
    try {
        const store = storage();
        if (!store) throw new Error('no storage');
        store.setItem(key, text);
        inPage.delete(key);
    } catch {
        inPage.set(key, text);
    }
    changed();
}

export function dropUnsent(...keys: string[]): void {
    for (const key of keys) {
        inPage.delete(key);
        try {
            storage()?.removeItem(key);
        } catch {
            // It was not there.
        }
    }
    changed();
}

/** Whether some of these are in the page only: closing it loses them. */
export const isOnlyInPage = (prefix: string) => [...inPage.keys()].some((key) => key.startsWith(prefix));

/** Told of every change, another page's included. Returns how to stop. */
export function onUnsentChange(tell: () => void): () => void {
    listeners.add(tell);
    window.addEventListener('storage', tell);
    return () => {
        listeners.delete(tell);
        window.removeEventListener('storage', tell);
    };
}

// ─── For signing out ───

const ALL = `${uiStorageKey(NAME)}:`;
/** Whether anything is kept here, whoever's: asked before it is asked who is signed in. */
export const isAnythingUnsent = () => unsentKeys(ALL).length > 0;
/** Of one person, in every workspace. */
export const unsentOf = (userId: string) => unsentKeys(ALL).filter((key) => key.slice(ALL.length).split(':')[1] === userId);
