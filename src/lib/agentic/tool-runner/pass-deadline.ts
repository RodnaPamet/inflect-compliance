/**
 * THE CLOCK OF THE REMEMBER PASS, on both engines that run it: a memory call
 * that hangs must not hold the worker and the run's lease past the run's own
 * time limit.
 */

/** The pass ends this long before the run's wall clock does. */
export const PASS_DEADLINE_MARGIN_MS = 1_000;

/**
 * A signal that aborts with `parent`, or `PASS_DEADLINE_MARGIN_MS` before the
 * run's time is up. Call `done` when the pass ends.
 */
export function passDeadline(remainingMs: number, parent?: AbortSignal): { readonly signal: AbortSignal; done(): void } {
    const controller = new AbortController();
    const abort = (): void => controller.abort();
    if (parent?.aborted) abort();
    else parent?.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(abort, Math.max(0, remainingMs - PASS_DEADLINE_MARGIN_MS));
    timer.unref?.();
    return {
        signal: controller.signal,
        done: () => {
            clearTimeout(timer);
            parent?.removeEventListener('abort', abort);
        },
    };
}
