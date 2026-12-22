/**
 * The per-item write queue (Islestone module A3; Islestone's
 * `item-write-queue.ts`, same licensor): writes for one item run one after
 * another in this tab, so two quick edits never conflict with each other. A
 * change notice for an item with a write in flight waits for it to settle
 * (A28b): the write's own answer is then the newest row this tab knows, and
 * the notice of that same write an echo.
 */
const queues = new Map<string, Promise<unknown>>();

/** Run `task` after every earlier write for the same item settles. */
export function enqueueItemWrite<T>(id: string, task: () => Promise<T>): Promise<T> {
    const previous = queues.get(id) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(task);
    const tail = next.catch(() => undefined);
    queues.set(id, tail);
    void tail.then(() => {
        if (queues.get(id) === tail) queues.delete(id);
    });
    return next;
}

/** Is a write for the item queued or in flight in this tab? */
export function itemWriteInFlight(id: string): boolean {
    return queues.has(id);
}

/** Settles once every write for the item queued so far has settled (never rejects). */
export async function itemWritesSettled(id: string): Promise<void> {
    // A write queued while we waited is waited for too.
    for (let q = queues.get(id); q; q = queues.get(id)) await q;
}
