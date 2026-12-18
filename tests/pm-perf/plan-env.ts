/**
 * The PM module's perf run connects directly, with `auto_explain` (Islestone;
 * module map, F3). Loaded before anything imports the Prisma client
 * (`jest.pm-perf.config.js`'s `setupFiles`): DATABASE_URL becomes
 * DIRECT_DATABASE_URL with the auto_explain startup options, and every client
 * the adapter's pool makes listens for the plan notices.
 *
 * Copied from Islestone (`tests/perf/plan-env.ts`), same licensor.
 */
import pg from 'pg';

import { parseAutoExplainNotice, withAutoExplain, type CapturedPlan } from './plan-capture';

const direct = process.env.DIRECT_DATABASE_URL;
if (!direct) throw new Error('pm-perf: DIRECT_DATABASE_URL is not set (the plan checks connect directly)');
process.env.DATABASE_URL = withAutoExplain(direct);

let open: CapturedPlan[] | null = null;
const originalConnect = pg.Client.prototype.connect;
// Every client the adapter's pool makes listens for notices once.
pg.Client.prototype.connect = function connectWithNotices(this: pg.Client, ...args: unknown[]) {
    this.on('notice', (notice) => {
        if (!open || !notice.message) return;
        const plan = parseAutoExplainNotice(notice.message);
        if (plan) open.push(plan);
    });
    return (originalConnect as (...a: unknown[]) => unknown).apply(this, args);
} as typeof pg.Client.prototype.connect;

/** Run `fn` and return the plans of every statement it ran. */
export async function capturePlans(fn: () => Promise<unknown>): Promise<CapturedPlan[]> {
    if (open) throw new Error('pm-perf: captures do not nest');
    const plans: CapturedPlan[] = [];
    open = plans;
    try {
        await fn();
    } finally {
        open = null;
    }
    return plans;
}
