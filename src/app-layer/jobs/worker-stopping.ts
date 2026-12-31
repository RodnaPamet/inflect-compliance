/**
 * The worker was told to stop. A deploy gives it seconds, and a job that works
 * for hours has more to lose than one that ends by itself: it stops where it can
 * go on from and goes back to the queue, instead of being killed. BullMQ takes
 * up a killed job once and drops it the second time.
 *
 * Imports nothing, so the worker can hold it before any job was loaded.
 *
 * @module app-layer/jobs/worker-stopping
 */
const stopping = new AbortController();

/** Aborted once this process has been asked to stop. Never in a web process. */
export const workerStopping: AbortSignal = stopping.signal;

export function announceWorkerStopping(): void {
    stopping.abort();
}
