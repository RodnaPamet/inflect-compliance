/**
 * Epic 67 — `useToastWithUndo` hook.
 *
 * Reusable foundation for delayed-commit destructive actions across
 * delete / unlink / remove flows. The actual destructive commit is
 * delayed by `delayMs` (default 5000); during that window the user
 * sees a toast with an Undo button + animated countdown. Click Undo
 * before the timer fires → commit is cancelled. Let the timer fire →
 * commit runs and the toast dismisses.
 *
 * Returns a stable `trigger` function that callers invoke with the
 * destructive action and presentation strings:
 *
 *   ```tsx
 *   const triggerUndoToast = useToastWithUndo();
 *
 *   const items = useTenantSWR<Items>('/items');
 *
 *   function handleDelete(id: string) {
 *     triggerUndoToast({
 *       message: 'Item deleted',
 *       undoMessage: 'Undo',
 *       removedFrom: [{
 *         key: apiUrl('/items'),
 *         without: (a: Items) => ({ ...a, rows: a.rows.filter((r) => r.id !== id) }),
 *       }],
 *       action: () => apiDelete(apiUrl(`/items/${id}`)),
 *       onError: () => toast.error(t('deleteFailed')),
 *     });
 *   }
 *   ```
 *
 * `removedFrom` is how a row disappears that came from `useTenantSWR`: it is
 * left out of what the read hands out until the window has closed one way or
 * the other, however often the list is read again meanwhile (#6731). Undo and a
 * failed action show it again and need no restore step; a finished one takes it
 * out of the cache and reads the list again. Do not write the shorter list into
 * the cache yourself: the next read brings the row back, and restoring what you
 * had before throws away what was read since. A row held in a component's own
 * state still needs its `undoAction`.
 *
 * Lifecycle model — pending commits are held in module-level state, NOT
 * component state. That choice is deliberate:
 *
 *   - Sonner's toast portal lives at the app shell, so the toast itself
 *     survives client-side navigation. Tying the timer to a per-page
 *     hook instance would mean an in-flight commit is silently dropped
 *     when the user navigates away mid-countdown — a destructive bug.
 *   - Gmail "undo send" UX: the user pressed Delete, they meant it; the
 *     undo window is a courtesy. If they leave the page before clicking
 *     Undo, the commit fires. That holds for a reload, a closed tab and a link
 *     out of the app too: on `pagehide` every waiting commit is started, and
 *     what it sends before its first `await` outlives the page (`keepalive`).
 *     So an `action` sends its request first and does the rest after.
 *
 * Programmatic cancellation (without running undoAction) is available
 * via `cancelPendingUndoToast(id)` for callers that need it.
 *
 * SSR safety: every browser-touching path is guarded with
 * `typeof window === 'undefined'`. The trigger is a no-op on the server.
 *
 * @module
 */
import { createElement, useCallback } from "react";
import { toast as sonnerToast } from "sonner";
import { useSWRConfig } from "swr";

import { UndoToast } from "@/components/ui/undo-toast";
import { holdRemovals, type PendingRemoval } from "@/lib/hooks/pending-removals";

// ─── Types ──────────────────────────────────────────────────────────

export interface TriggerUndoToastInput<T = unknown> {
    /**
     * The destructive commit. Called once after `delayMs` if the user
     * does NOT click Undo. Resolved value is forwarded to `onCommit`.
     */
    action: () => Promise<T>;
    /**
     * Optional restore step. Called when the user clicks Undo. Useful
     * for restoring an optimistic UI change (e.g. re-inserting a row
     * the caller already removed locally before triggering the toast).
     * What `removedFrom` names needs none.
     */
    undoAction?: () => Promise<void> | void;
    /** The cached reads that lose something, and what they are without it. */
    removedFrom?: readonly PendingRemoval[];
    /** What is removed, for a caller that may put it back by hand meanwhile (`takeBackRemoval`). */
    subject?: string;
    /** Primary message shown in the toast (e.g. "Item deleted"). */
    message: string;
    /** Label for the Undo button (e.g. "Undo"). */
    undoMessage: string;
    /** Delay before the action commits, in ms. Default 5000. */
    delayMs?: number;
    /** Called once `action` resolves. Not called if Undo wins. */
    onCommit?: (result: T) => void;
    /** Called if `action` rejects. Receives the thrown error. */
    onError?: (error: unknown) => void;
    /** Called when the user clicks Undo, before `undoAction` runs. */
    onUndo?: () => void;
}

export type TriggerUndoToast = <T = unknown>(
    input: TriggerUndoToastInput<T>,
) => string | number;

// ─── Module-level pending registry ──────────────────────────────────
//
// Keyed by an internal pendingId so we can cancel a specific entry
// without confusing it with sonner's toastId. We deliberately don't
// reuse the toastId because sonner returns numbers + strings depending
// on call shape and we want a stable string for `cancelPendingUndoToast`
// callers.

interface PendingEntry {
    timer: ReturnType<typeof setTimeout>;
    settled: boolean;
    /** Runs the action now; `leaving` when the page is about to be gone. */
    commit: (leaving: boolean) => void;
    /** Shows again what `removedFrom` hid. */
    release: () => void;
    subject?: string;
    toastId?: string | number;
}

const pending = new Map<string, PendingEntry>();

// Counter only used for in-process uniqueness — never persisted.
let pendingCounter = 0;

function nextPendingId(): string {
    pendingCounter += 1;
    return `undo-toast-${Date.now()}-${pendingCounter}`;
}

/** Takes an entry out of the registry; null when it was already settled. */
function settle(pendingId: string): PendingEntry | null {
    const entry = pending.get(pendingId);
    if (!entry || entry.settled) return null;
    entry.settled = true;
    clearTimeout(entry.timer);
    pending.delete(pendingId);
    return entry;
}

/**
 * Starts an action while the page goes away. A browser drops the requests of a
 * page it unloads unless they are `keepalive`, and an action knows nothing of
 * when it runs, so for the length of this one call every request gets it. What
 * an action would do after an answer is lost with the page.
 */
function startWhileLeaving<T>(action: () => Promise<T>): Promise<T> {
    const send = window.fetch;
    window.fetch = (input, init) => send.call(window, input, { ...init, keepalive: true });
    try {
        return Promise.resolve(action());
    } catch (err) {
        return Promise.reject(err);
    } finally {
        window.fetch = send;
    }
}

function commitAllBeforeLeaving(): void {
    for (const id of [...pending.keys()]) settle(id)?.commit(true);
}

// ─── Hook ───────────────────────────────────────────────────────────

const DEFAULT_DELAY_MS = 5000;

export function useToastWithUndo(): TriggerUndoToast {
    const { mutate } = useSWRConfig();
    // The trigger is stable across renders — no per-render closure
    // captures, all state lives in the module Map. (`mutate` is one
    // function for as long as the cache around it is.)
    const trigger = useCallback(
        <T = unknown>(input: TriggerUndoToastInput<T>): string | number => {
            // SSR no-op — sonner's `toast(...)` itself would crash if
            // called outside the browser, and there's no Toaster portal
            // to render into either way.
            if (typeof window === "undefined") return "";

            const {
                action,
                undoAction,
                removedFrom = [],
                subject,
                message,
                undoMessage,
                delayMs = DEFAULT_DELAY_MS,
                onCommit,
                onError,
                onUndo: onUndoCallback,
            } = input;

            const pendingId = nextPendingId();

            // Capture sonner's toastId from the synchronous `toast.custom`
            // return so the timer can dismiss the row when the commit
            // resolves on its own.
            let toastId: string | number = "";

            const commit = (leaving: boolean) => {
                // Run the destructive action. Errors are caller-routable
                // via onError; we do NOT re-throw — there's no React
                // boundary at the timer callsite, an unhandled rejection
                // here would just log to the console.
                const running = leaving
                    ? startWhileLeaving(action)
                    : Promise.resolve().then(() => action());
                running.then(
                    (result) => {
                        sonnerToast.dismiss(toastId);
                        // The cache loses what the screen has already lost, in
                        // the same turn, so the row does not flash back before
                        // the new answer is there.
                        for (const { key, without } of removedFrom) {
                            void mutate(
                                typeof key === "string"
                                    ? key
                                    : (k: unknown) => typeof k === "string" && key(k),
                                (answer?: unknown) =>
                                    answer === undefined
                                        ? answer
                                        : (without as (a: unknown) => unknown)(answer),
                            );
                        }
                        release();
                        onCommit?.(result);
                    },
                    (err) => {
                        sonnerToast.dismiss(toastId);
                        release();
                        onError?.(err);
                    },
                );
            };

            const release = holdRemovals(removedFrom);
            const timer = setTimeout(() => settle(pendingId)?.commit(false), delayMs);
            const entry: PendingEntry = { timer, settled: false, commit, release, subject };
            pending.set(pendingId, entry);
            // The same function each time, so the page holds it once.
            window.addEventListener("pagehide", commitAllBeforeLeaving);

            const handleUndo = (id: string) => {
                const undone = settle(id);
                if (!undone) return;

                undone.release();
                onUndoCallback?.();
                if (undoAction) {
                    Promise.resolve()
                        .then(() => undoAction())
                        .catch(() => {
                            /* swallow — the user already saw the undo
                             * succeed visually; surfacing a follow-up
                             * error would be confusing. Caller can
                             * handle it inside undoAction itself. */
                        });
                }
            };

            toastId = sonnerToast.custom(
                (t) =>
                    createElement(UndoToast, {
                        toastId: t,
                        pendingId,
                        message,
                        undoMessage,
                        delayMs,
                        onUndo: handleUndo,
                    }),
                {
                    // Add a small grace beyond delayMs so sonner's own
                    // auto-dismiss doesn't fire before our setTimeout
                    // gets to run. We dismiss explicitly on commit.
                    duration: delayMs + 1000,
                },
            );
            entry.toastId = toastId;

            return toastId;
        },
        [mutate],
    );

    return trigger;
}

// ─── Programmatic cancellation ──────────────────────────────────────

/**
 * Cancel a pending undo-toast commit WITHOUT running the caller's
 * `undoAction`. Useful for cleanup paths where the caller has already
 * undone the optimistic UI change by other means (e.g. a parent
 * `useEffect` reset). Returns true if a pending entry was cancelled,
 * false if the id is unknown or already settled.
 */
export function cancelPendingUndoToast(pendingId: string): boolean {
    const entry = settle(pendingId);
    entry?.release();
    return entry !== null;
}

/**
 * Somebody puts back by hand what still waits to be removed: its toast goes and
 * nothing is sent, as with its Undo. Without this, what they put back stays
 * hidden and is removed when the window closes. True when a removal waited.
 */
export function takeBackRemoval(subject: string): boolean {
    let waited = false;
    for (const [id, entry] of [...pending]) {
        if (entry.subject !== subject) continue;
        settle(id)?.release();
        sonnerToast.dismiss(entry.toastId);
        waited = true;
    }
    return waited;
}

/**
 * Test-only escape hatch — flushes every pending commit by clearing
 * timers and removing entries. Not exported via the barrel; tests
 * reach in directly to keep the public API minimal.
 */
export function __resetPendingUndoToastsForTest(): void {
    for (const entry of pending.values()) {
        clearTimeout(entry.timer);
        entry.release();
    }
    pending.clear();
    pendingCounter = 0;
}

/** Test-only: closes every open window now, as its timer would. */
export function __closeUndoWindowsForTest(): void {
    for (const id of [...pending.keys()]) settle(id)?.commit(false);
}

/**
 * Test-only inspection — returns the count of currently-pending
 * commits. Used by hook tests to assert lifecycle invariants.
 */
export function __pendingUndoToastCountForTest(): number {
    return pending.size;
}
