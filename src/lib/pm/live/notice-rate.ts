/**
 * The PM module's per-workspace notice rate (Islestone; module map, F2;
 * Islestone's owner decision 437).
 *
 * A process-local token bucket per workspace: 100 notices a second, bursts
 * of 300. What a second's excess would have published becomes ONE `resync`
 * per project it touched (and the projects its moved items came from); a
 * kind that names no project is dropped, except `access`, which always
 * passes (it takes access away). Per process: the app and the worker each
 * hold one, so the bound is per writer process, not per workspace overall.
 *
 * Copied from Islestone (`src/lib/live/notice-rate.ts`), same licensor.
 */
import type { ChangeNotice } from './notice-schema';

export const NOTICE_RATE_PER_SECOND = 100;
export const NOTICE_RATE_BURST = 300;

interface Bucket {
    tokens: number;
    at: number;
    /** The second (epoch seconds) whose excess `resynced` records. */
    second: number;
    resynced: Set<string>;
}

const buckets = new Map<string, Bucket>();
/** Workspaces whose bucket has refilled are forgotten past this many. */
const BUCKETS_MAX = 10_000;

function projectsOf(n: ChangeNotice): string[] {
    switch (n.kind) {
        case 'workItem':
            return n.fromProjectId ? [n.projectId, n.fromProjectId] : [n.projectId];
        case 'workItemOrder':
        case 'workItemPart':
        case 'resync':
        case 'milestone':
            return [n.projectId];
        case 'pageTree':
            return n.projectId ? [n.projectId] : [];
        default:
            return [];
    }
}

/**
 * Admit a publish's notices against the workspace's bucket (pure but for the
 * bucket). Returns what to publish, in order, and what was dropped.
 */
export function admitNotices(
    tenantId: string,
    notices: readonly ChangeNotice[],
    now: number = Date.now(),
): { admitted: ChangeNotice[]; dropped: ChangeNotice[] } {
    let b = buckets.get(tenantId);
    if (!b) {
        if (buckets.size >= BUCKETS_MAX) {
            for (const [key, value] of buckets) if (value.tokens >= NOTICE_RATE_BURST || now - value.at > 60_000) buckets.delete(key);
        }
        b = { tokens: NOTICE_RATE_BURST, at: now, second: Math.floor(now / 1000), resynced: new Set() };
        buckets.set(tenantId, b);
    }
    b.tokens = Math.min(NOTICE_RATE_BURST, b.tokens + ((now - b.at) / 1000) * NOTICE_RATE_PER_SECOND);
    b.at = now;
    const second = Math.floor(now / 1000);
    if (second !== b.second) {
        b.second = second;
        b.resynced = new Set();
    }

    const admitted: ChangeNotice[] = [];
    const dropped: ChangeNotice[] = [];
    for (const n of notices) {
        if (n.kind === 'access') {
            admitted.push(n);
            continue;
        }
        if (b.tokens >= 1) {
            b.tokens -= 1;
            admitted.push(n);
            continue;
        }
        const projects = projectsOf(n);
        if (projects.length === 0) {
            dropped.push(n);
            continue;
        }
        let used = false;
        for (const projectId of projects) {
            if (b.resynced.has(projectId)) continue;
            b.resynced.add(projectId);
            admitted.push({ kind: 'resync', projectId });
            used = true;
        }
        if (!used) dropped.push(n);
    }
    return { admitted, dropped };
}

/** Forget every bucket (tests). @internal */
export function _resetNoticeRateForTesting(): void {
    buckets.clear();
}
