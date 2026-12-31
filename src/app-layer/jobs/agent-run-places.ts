/**
 * HOW MANY OF A WORKER'S PLACES AGENT RUNS MAY HOLD (launch gate H7).
 *
 * One worker process works at five jobs at once, for every workspace and every
 * kind of job. An agent run may hold its place for up to an hour, so five of them
 * left none for a notice, a webhook or a due date. At most three places hold agent
 * runs; a further one is put back in the queue (`put-back.ts`) and holds nothing
 * while it waits.
 *
 * Whose turn it is follows from when each run was let go, not from who asks first:
 * a free place that is owed to an older run that waits is not given to a newer one,
 * so a run waits only for those before it and gets its turn however many come after.
 * The order is read off the job itself, so a restarted worker keeps it.
 *
 * The count is this process's own, as the five places are.
 */

/** Of the five in `scripts/worker.ts`. */
export const AGENT_RUN_PLACES = 3;

/**
 * How long a run waits before it asks again: longer the further back it stands.
 * Every ask is a job taken from the queue, and those are bounded per minute for
 * all jobs together, so a long row of runs must not ask in turn with a short one.
 */
const ASK_AGAIN_MS = 30_000;
/** Well inside the hour and ten minutes after which the reaper calls a silent run dead. */
const LONGEST_WAIT_MS = 30 * 60_000;
/** One that is this late to ask again is not kept a place: it ended meanwhile, or another worker has it. Its age stays its own, should it ask after all. */
const LATE_MS = 5 * 60_000;

export type AgentRunTurn = { release: () => void } | { waitMs: number };

let held = 0;
const waiting = new Map<string, { since: number; expectedBy: number }>();

/**
 * A place for the run, or how long to wait before asking again. `since` is when
 * the run (or its continuation) was let go; without it, when it first asked here.
 */
export function takeAgentRunPlace(run: string, since: number | undefined, now = Date.now()): AgentRunTurn {
    for (const [id, one] of waiting) if (one.expectedBy < now) waiting.delete(id);
    const mine = since ?? waiting.get(run)?.since ?? now;
    const before = [...waiting].filter(([id, one]) => id !== run && one.since < mine).length;
    if (held + before < AGENT_RUN_PLACES) {
        waiting.delete(run);
        held += 1;
        let holds = true;
        return {
            release: () => {
                if (holds) held -= 1;
                holds = false;
            },
        };
    }
    const waitMs = Math.min(ASK_AGAIN_MS * (1 + before), LONGEST_WAIT_MS);
    waiting.set(run, { since: mine, expectedBy: now + waitMs + LATE_MS });
    return { waitMs };
}

/** The run ended while it waited, so nothing is owed to it. */
export function leaveAgentRunQueue(run: string): void {
    waiting.delete(run);
}
