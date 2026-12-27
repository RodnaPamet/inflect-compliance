'use client';
/**
 * What the undo toast has taken out of a cached read and not yet removed for
 * good (#6731). `useToastWithUndo` holds it here for as long as its window is
 * open, and `useTenantSWR` leaves it out of what it hands to a screen.
 *
 * The cached answer itself is not touched. A caller that wrote the shorter list
 * into the cache lost it at the next read (a focus, a reconnect, a neighbour's
 * `mutate`), and the row came back while the toast still said that it was gone;
 * and its Undo put an older answer back over whatever had been read since.
 *
 * Outside React, as the toasts are: a removal outlives the panel it came from.
 */
import { useCallback, useMemo, useSyncExternalStore } from 'react';
import type { SWRResponse } from 'swr';

export interface PendingRemoval {
    /** The read's cache key, its whole address (`useTenantApiUrl()(path)`), or which keys are meant. */
    key: string | ((key: string) => boolean);
    /**
     * The answer without what was removed. It is asked again for every new
     * answer, and once more for one that may no longer hold the row.
     */
    without: (answer: never) => unknown;
}

type Take = (answer: unknown) => unknown;

const NONE: readonly Take[] = [];
let held: ReadonlyArray<{ key: PendingRemoval['key']; take: Take }> = [];
/** What is held for a key, worked out once for each change of `held`. */
let byKey = new Map<string, readonly Take[]>();
const listeners = new Set<() => void>();
/** An answer without what is held, so that every render hands out the same one. */
const shown = new WeakMap<object, { takes: readonly Take[]; answer: unknown }>();

function change(next: typeof held): void {
    held = next;
    byKey = new Map();
    listeners.forEach((listener) => listener());
}

function takesOf(key: string | null): readonly Take[] {
    if (key === null || held.length === 0) return NONE;
    let takes = byKey.get(key);
    if (!takes) {
        takes = held.filter((h) => (typeof h.key === 'string' ? h.key === key : h.key(key))).map((h) => h.take);
        if (takes.length === 0) takes = NONE;
        byKey.set(key, takes);
    }
    return takes;
}

/** Leaves the removals out of what is shown, until the returned function is called. */
export function holdRemovals(removals: readonly PendingRemoval[]): () => void {
    if (removals.length === 0) return () => {};
    const own = removals.map(({ key, without }) => ({ key, take: without as Take }));
    change([...held, ...own]);
    return () => change(held.filter((h) => !own.includes(h)));
}

function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

function withoutHeld<T>(answer: T, takes: readonly Take[]): T {
    if (typeof answer !== 'object' || answer === null) return answer;
    const known = shown.get(answer);
    if (known?.takes === takes) return known.answer as T;
    const rest = takes.reduce<unknown>((left, take) => take(left), answer);
    shown.set(answer, { takes, answer: rest });
    return rest as T;
}

function useTakes(key: string | null): readonly Take[] {
    return useSyncExternalStore(
        subscribe,
        useCallback(() => takesOf(key), [key]),
        () => NONE,
    );
}

/** Whether a removal from the read of `key` can still be taken back, so has not been sent. */
export function useRemovalWaits(key: string): boolean {
    return useTakes(key).length > 0;
}

/**
 * The same for the pages of an infinite list, each an answer of its own; `key`
 * is the first page's. SWR keeps the pages together under a key that no
 * `mutate` by address reaches, so the caller takes the rows out of them when
 * the removal is done.
 */
export function useWithoutHeldFromPages<T>(key: string | null, pages: T[] | undefined): T[] | undefined {
    const takes = useTakes(key);
    return useMemo(() => (pages && takes.length > 0 ? pages.map((page) => withoutHeld(page, takes)) : pages), [pages, takes]);
}

/**
 * The same for a page that keeps what it read in a state of its own. The state
 * holds the whole answer, the page shows what this returns, and the removal's
 * action takes the row out of the state when it is done.
 */
export function useWithoutHeld<T>(key: string | null, answer: T): T {
    const takes = useTakes(key);
    return takes.length === 0 ? answer : withoutHeld(answer, takes);
}

/** A read of `key` whose `data` lacks what is held for it. `mutate` still writes the whole answer. */
export function useWithoutHeldRemovals<T, E>(key: string | null, response: SWRResponse<T, E>): SWRResponse<T, E> {
    const takes = useTakes(key);
    if (takes.length === 0) return response;
    // Getters, as in SWR's own object: to read one is to subscribe to it.
    return {
        mutate: response.mutate,
        get data() {
            return withoutHeld(response.data, takes);
        },
        get error() {
            return response.error;
        },
        get isLoading() {
            return response.isLoading;
        },
        get isValidating() {
            return response.isValidating;
        },
    };
}

/**
 * Rows taken off a list in one go: off `listUrl` and off every filtered view of
 * it, each `{ rows }` or a bare array, so that a filter changed while the toast
 * is open does not show them again.
 */
export function rowsTakenOff(listUrl: string, ids: Iterable<string>): PendingRemoval {
    const gone = new Set(ids);
    const left = (rows: unknown[]) => rows.filter((row) => !gone.has((row as { id: string }).id));
    return {
        key: (key) => key === listUrl || key.startsWith(`${listUrl}?`),
        without: (answer: unknown) => {
            if (Array.isArray(answer)) return left(answer);
            const { rows } = answer as { rows?: unknown };
            return Array.isArray(rows) ? { ...(answer as object), rows: left(rows) } : answer;
        },
    };
}
