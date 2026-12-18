/**
 * ONE TOOL CALL AT A TIME, per run, for every engine Inflect runs.
 *
 * Moved out of `tool-runner/tools.ts` unchanged (Inspect 1.7, owner decision
 * 2026-12-18), so Flue shares it. A model may ask for several tools in one
 * turn, and a runtime may start them side by side. The review latch refuses
 * only a call that STARTS after a flag, so two calls started together let the
 * second through: on Flue, a read asked for in the same turn as a flagged one
 * completed 5 ms after the flag (Inspect run 50328498677, task 2). Queued, the
 * second call starts after the first has settled and recorded its verdict, and
 * the latch refuses it.
 */
/**
 * What a queue tells the run's checkpoint about each call it runs (#5854 item
 * 3), keyed by the model's `tool_use` id. Only the parent's queue of a run
 * executed under a lease carries them; a sub-agent's queue and every other
 * engine's carry none.
 */
export interface CallCheckpointHooks {
    /**
     * Name the call in flight BEFORE it starts. A call whose start could not be
     * recorded is not made: the hook throws, and the model reads the refusal.
     */
    start(toolUseId: string): Promise<void>;
    /** Keep the call's result once it settled. Never throws. */
    settle(toolUseId: string, outcome: { readonly returned: unknown } | { readonly threw: unknown }): Promise<void>;
}

/** Runs one task at a time, in the order they were queued. */
export class SerialQueue {
    private tail: Promise<unknown> = Promise.resolve();

    constructor(private readonly hooks?: CallCheckpointHooks) {}

    /**
     * Queue one task. A task that is a model's tool call names its `tool_use`
     * id, so a queue that keeps a checkpoint records the call in flight before
     * it starts and its result once it settled, inside the queue: one call at a
     * time, in the order the calls were made.
     */
    run<T>(task: () => Promise<T>, toolUseId?: string): Promise<T> {
        const hooks = this.hooks;
        const work =
            hooks && toolUseId !== undefined
                ? async (): Promise<T> => {
                      await hooks.start(toolUseId);
                      let result: T;
                      try {
                          result = await task();
                      } catch (err) {
                          await hooks.settle(toolUseId, { threw: err });
                          throw err;
                      }
                      await hooks.settle(toolUseId, { returned: result });
                      return result;
                  }
                : task;
        const next = this.tail.then(work, work);
        // The queue continues past a failed task; the failure goes to its caller.
        this.tail = next.catch(() => undefined);
        return next;
    }
}

/** A tool whose calls run one at a time through `queue`, every other member unchanged. */
export function serialised<T extends { readonly run: (...args: never[]) => Promise<unknown> }>(queue: SerialQueue, tool: T): T {
    const run = tool.run as unknown as (...args: unknown[]) => Promise<unknown>;
    return { ...tool, run: (...args: unknown[]) => queue.run(() => run(...args)) } as T;
}
