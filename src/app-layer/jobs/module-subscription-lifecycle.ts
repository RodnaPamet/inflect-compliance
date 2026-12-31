/**
 * The daily lifecycle pass over module subscriptions (Inflect Business
 * P12.2c: trial expiry, grace, read-only suspension, reactivation and
 * controlled offboarding).
 *
 * The term of a subscription moves by the calendar alone (`module-plans.ts`),
 * so nothing has to run for a trial to end or a grace to lapse: the gate
 * reads the term on every request. What the calendar cannot do is TELL
 * anybody, or END a subscription nobody will ever pay. This pass does both,
 * and before them it asks Stripe:
 *
 *   0. CARD PAYMENTS (8.7c). For every organization with a Stripe customer,
 *      what it pays for there is compared with its subscriptions here, and a
 *      difference is recorded as `STRIPE` events (`compareCardPayments`). It
 *      finds what no webhook brought, and is logged as a warning when it finds
 *      something, because the webhook should have. When Stripe did not answer three
 *      times in a row it stops until the next day. A failure of one organization
 *      alone does not count: it would keep everybody behind it from being read,
 *      every day. A
 *      self-hosted deployment has no Stripe, and the plan-change brake pauses
 *      this step as it does the next.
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
 * Offboarding runs before the notices, so an organization ended today is told it
 * ended today, and after the comparison, so a payment found this morning keeps its plan. Each subscription and each organization is handled on its own: a
 * failure is counted and logged, and the rest go on. Every step pages by
 * id; a pass reads at most `MAX_PAGES` pages and says so when
 * it stops short (`truncated`), and the next day's pass continues.
 */
import { logger } from '@/lib/observability/logger';
import { runJob } from '@/lib/observability/job-runner';
import { getBillingMode } from '@/lib/billing/billing-mode';
import { MODULE_PLAN_CHANGES_ACTIVE } from '@/lib/billing/module-plan-brake';
import { COMMERCIALLY_GOVERNED_MODULES } from '@/lib/billing/module-plans';
import { moduleNoticesOf } from '@/lib/billing/module-lifecycle';
import { SubscriptionRefetchError } from '@/lib/stripe';
import { readModuleTermAudience } from '@/lib/server/module-grants.server';
import { compareCardPayments, readCardPayingOrganizations, type CardPayingOrganization } from '../usecases/module-card-payments';
import {
    offboardLapsedModuleSubscription,
    readModuleSubscriptionsForLifecycle,
    type LifecycleSubscriptionRow,
} from '../usecases/module-subscriptions';
import { notifyModuleTermNotices } from '../notifications/module-lifecycle';

export const JOB_NAME = 'module-subscription-lifecycle';

/** Rows read per page. */
const PAGE_SIZE = 500;
/** Pages read per step per pass. */
const MAX_PAGES = 20;
/** Customers that Stripe did not answer about, one after the other, before the step gives up for the day. */
const MAX_FAILURES_IN_A_ROW = 3;

export interface ModuleSubscriptionLifecycleResult {
    /** Subscriptions read by the notice step. */
    readonly subscriptions: number;
    /** Organizations whose notices were decided. */
    readonly organizations: number;
    /** A step stopped at `MAX_PAGES` with more to read. */
    readonly truncated: boolean;
    readonly cardPayments: {
        /** Self-hosted, or the brake was on: nobody was compared. */
        readonly skipped: boolean;
        readonly compared: number;
        /** Changes that no webhook had brought. */
        readonly recorded: number;
        /** Payments that give nothing, each logged with its reason. */
        readonly paidForNothing: number;
        readonly failed: number;
        /** Stopped after `MAX_FAILURES_IN_A_ROW`. */
        readonly gaveUp: boolean;
    };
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

/** Every row of a paged read, page by page, in id order; returns whether it stopped at `MAX_PAGES`. */
async function* pagesOf<T extends { readonly id: string }>(
    read: (afterId: string | null, take: number) => Promise<T[]>,
): AsyncGenerator<T[], boolean> {
    let afterId: string | null = null;
    for (let page = 0; page < MAX_PAGES; page++) {
        // guardrail-allow: n+1 — keyset paging, one bounded read per page, MAX_PAGES pages at most
        const rows: T[] = await read(afterId, PAGE_SIZE);
        if (rows.length === 0) return false;
        yield rows;
        if (rows.length < PAGE_SIZE) return false;
        afterId = rows[rows.length - 1].id;
    }
    return true;
}

async function drain<T>(pages: AsyncGenerator<T[], boolean>, onPage: (rows: T[]) => Promise<void>): Promise<boolean> {
    for (;;) {
        const next = await pages.next();
        if (next.done) return next.value;
        await onPage(next.value);
    }
}

/** Step 0: what every organization's card pays for, against what stands here. */
async function compareAllCardPayments(): Promise<ModuleSubscriptionLifecycleResult['cardPayments'] & { truncated: boolean }> {
    const r = { skipped: false, compared: 0, recorded: 0, paidForNothing: 0, failed: 0, gaveUp: false };
    let failuresInARow = 0;
    const truncated = await drain<CardPayingOrganization>(pagesOf(readCardPayingOrganizations), async (accounts) => {
        for (const account of accounts) {
            if (r.gaveUp) return;
            try {
                // guardrail-allow: n+1 — one read of Stripe per paying organization, one after the other
                const { recorded, paidForNothing } = await compareCardPayments(account, 'daily');
                r.compared++;
                r.recorded += recorded;
                r.paidForNothing += paidForNothing;
                failuresInARow = 0;
                if (recorded > 0) {
                    logger.warn('a card payment that no Stripe webhook had brought was recorded; check the webhook endpoint in Stripe', {
                        component: JOB_NAME,
                        organizationId: account.organizationId,
                        recorded,
                    });
                }
            } catch (err) {
                r.failed++;
                if (err instanceof SubscriptionRefetchError) r.gaveUp = ++failuresInARow >= MAX_FAILURES_IN_A_ROW;
                logger.warn('the card payments of an organization were not compared with Stripe', {
                    component: JOB_NAME,
                    organizationId: account.organizationId,
                    gaveUp: r.gaveUp,
                    error: err instanceof Error ? err.message : String(err),
                });
            }
        }
    });
    return { ...r, truncated };
}

export async function runModuleSubscriptionLifecycle(
    options: { readonly now?: Date } = {},
): Promise<ModuleSubscriptionLifecycleResult> {
    return runJob(JOB_NAME, async () => {
        const now = options.now ?? new Date();
        const offboarding = { paused: !MODULE_PLAN_CHANGES_ACTIVE, ended: 0, notEnded: 0, failed: 0 };
        let truncated = false;

        // 0. Card payments.
        let cardPayments: ModuleSubscriptionLifecycleResult['cardPayments'] = {
            skipped: true, compared: 0, recorded: 0, paidForNothing: 0, failed: 0, gaveUp: false,
        };
        if (MODULE_PLAN_CHANGES_ACTIVE && getBillingMode() !== 'SELFHOSTED') {
            const { truncated: stopped, ...compared } = await compareAllCardPayments();
            cardPayments = compared;
            truncated = stopped;
        }

        // 1. Offboarding.
        if (MODULE_PLAN_CHANGES_ACTIVE) {
            truncated =
                (await drain(pagesOf(readModuleSubscriptionsForLifecycle), async (rows) => {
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
            (await drain(pagesOf(readModuleSubscriptionsForLifecycle), async (rows) => {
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
            cardPayments,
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
