/**
 * The daily lifecycle pass over module subscriptions (Inflect Business
 * P12.2c: trial expiry, grace, read-only suspension, reactivation and
 * controlled offboarding).
 *
 * The term of a subscription moves by the calendar alone (`module-plans.ts`),
 * so nothing has to run for a trial to end or a grace to lapse: the gate
 * reads the term on every request. What the calendar cannot do is TELL
 * anybody, or END a subscription nobody will ever pay. This pass does both:
 *
 *   1. OFFBOARDING. Every subscription lapsed read-only for
 *      `MODULE_LIFECYCLE.readOnlyDaysBeforeEnd` days, whose payment is not
 *      held, is ended through the one writer as a `LIFECYCLE` `ENDED` event
 *      (`offboardLapsedModuleSubscription`). The exit window opens, the
 *      owner may export, and an `ACTIVATED` event reactivates it with every
 *      record still there. NOTHING IS DELETED: no module data is purged at
 *      the end of the exit window either. A purge is a retention decision,
 *      not a billing one, and none is taken here. The plan-change brake
 *      (`MODULE_PLAN_CHANGES_ACTIVE`) pauses this step.
 *   2. NOTICES. For every organization, each module's notice
 *      (`moduleNoticesOf`) is sent to the owners and admins of the
 *      workspaces it was given (`notifyModuleTermNotices`), once per notice.
 *      Notices run while the brake is on: telling people is not a plan
 *      change.
 *
 * Offboarding runs first, so an organization ended today is told it ended
 * today. Each subscription and each organization is handled on its own: a
 * failure is counted and logged, and the rest go on. Both steps page by
 * subscription id; a pass reads at most `MAX_PAGES` pages and says so when
 * it stops short (`truncated`), and the next day's pass continues.
 */
import { logger } from '@/lib/observability/logger';
import { runJob } from '@/lib/observability/job-runner';
import { MODULE_PLAN_CHANGES_ACTIVE } from '@/lib/billing/module-plan-brake';
import { COMMERCIALLY_GOVERNED_MODULES } from '@/lib/billing/module-plans';
import { moduleNoticesOf } from '@/lib/billing/module-lifecycle';
import { readModuleTermAudience } from '@/lib/server/module-grants.server';
import {
    offboardLapsedModuleSubscription,
    readModuleSubscriptionsForLifecycle,
    type LifecycleSubscriptionRow,
} from '../usecases/module-subscriptions';
import { notifyModuleTermNotices } from '../notifications/module-lifecycle';

export const JOB_NAME = 'module-subscription-lifecycle';

/** Subscriptions read per page. */
const PAGE_SIZE = 500;
/** Pages read per step per pass. */
const MAX_PAGES = 20;

export interface ModuleSubscriptionLifecycleResult {
    /** Subscriptions read by the notice step. */
    readonly subscriptions: number;
    /** Organizations whose notices were decided. */
    readonly organizations: number;
    /** A step stopped at `MAX_PAGES` with more to read. */
    readonly truncated: boolean;
    readonly offboarding: {
        /** The brake was on: nothing was ended. */
        readonly paused: boolean;
        readonly ended: number;
        /** Due, but the writer did not end it (a later event won). */
        readonly notEnded: number;
        readonly failed: number;
    };
    /** Notices decided, over every organization and module. */
    readonly notices: number;
    /** Bell rows written. */
    readonly bells: number;
    /** Workspaces past the audience cap in some organization. */
    readonly audienceTruncated: number;
    readonly failedOrganizations: number;
}

/** Every subscription, page by page, in id order. */
async function* subscriptionPages(): AsyncGenerator<LifecycleSubscriptionRow[], boolean> {
    let afterId: string | null = null;
    for (let page = 0; page < MAX_PAGES; page++) {
        // guardrail-allow: n+1 — keyset paging, one bounded read per page, MAX_PAGES pages at most
        const rows: LifecycleSubscriptionRow[] = await readModuleSubscriptionsForLifecycle(afterId, PAGE_SIZE);
        if (rows.length === 0) return false;
        yield rows;
        if (rows.length < PAGE_SIZE) return false;
        afterId = rows[rows.length - 1].id;
    }
    return true;
}

async function drain(
    pages: AsyncGenerator<LifecycleSubscriptionRow[], boolean>,
    onPage: (rows: LifecycleSubscriptionRow[]) => Promise<void>,
): Promise<boolean> {
    for (;;) {
        const next = await pages.next();
        if (next.done) return next.value;
        await onPage(next.value);
    }
}

export async function runModuleSubscriptionLifecycle(
    options: { readonly now?: Date } = {},
): Promise<ModuleSubscriptionLifecycleResult> {
    return runJob(JOB_NAME, async () => {
        const now = options.now ?? new Date();
        const offboarding = { paused: !MODULE_PLAN_CHANGES_ACTIVE, ended: 0, notEnded: 0, failed: 0 };
        let truncated = false;

        // 1. Offboarding.
        if (MODULE_PLAN_CHANGES_ACTIVE) {
            truncated =
                (await drain(subscriptionPages(), async (rows) => {
                    for (const row of rows) {
                        try {
                            // guardrail-allow: n+1 — one writer call per due subscription, each its own transaction under the organization's lock
                            const { outcome } = await offboardLapsedModuleSubscription(row, now);
                            if (outcome === 'ENDED') offboarding.ended++;
                            else if (outcome === 'NOT_ENDED') offboarding.notEnded++;
                        } catch (err) {
                            offboarding.failed++;
                            logger.warn('module subscription offboarding failed', {
                                component: JOB_NAME,
                                organizationId: row.organizationId,
                                subscriptionId: row.id,
                                error: err instanceof Error ? err.message : String(err),
                            });
                        }
                    }
                })) || truncated;
        }

        // 2. Notices, from the subscriptions as they now are. An
        //    organization's rows are contiguous only by chance, so they are
        //    grouped over the whole read.
        const byOrganization = new Map<string, LifecycleSubscriptionRow[]>();
        let subscriptions = 0;
        truncated =
            (await drain(subscriptionPages(), async (rows) => {
                subscriptions += rows.length;
                for (const row of rows) {
                    const list = byOrganization.get(row.organizationId) ?? [];
                    list.push(row);
                    byOrganization.set(row.organizationId, list);
                }
            })) || truncated;

        let notices = 0;
        let bells = 0;
        let audienceTruncated = 0;
        let failedOrganizations = 0;
        for (const [organizationId, subs] of byOrganization) {
            const owed = moduleNoticesOf(subs, now, COMMERCIALLY_GOVERNED_MODULES);
            if (owed.length === 0) continue;
            notices += owed.length;
            try {
                // guardrail-allow: n+1 — one audience read per organization owed a notice
                const audience = await readModuleTermAudience(
                    organizationId,
                    owed.map((n) => n.module),
                );
                if (audience.truncated) audienceTruncated++;
                const { written } = await notifyModuleTermNotices({
                    organizationId,
                    notices: owed,
                    workspaces: audience.workspaces,
                });
                bells += written;
            } catch (err) {
                failedOrganizations++;
                logger.warn('module term notices failed', {
                    component: JOB_NAME,
                    organizationId,
                    error: err instanceof Error ? err.message : String(err),
                });
            }
        }

        const result: ModuleSubscriptionLifecycleResult = {
            subscriptions,
            organizations: byOrganization.size,
            truncated,
            offboarding,
            notices,
            bells,
            audienceTruncated,
            failedOrganizations,
        };
        logger.info('module subscription lifecycle pass complete', { component: JOB_NAME, ...result });
        return result;
    });
}
