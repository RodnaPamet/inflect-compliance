/**
 * Gates for the PM module's analytics (Islestone module A22; Islestone's
 * `analytics.policies.ts`, same licensor; its owner decisions 329 and 330), on
 * the module's keys (the module map, section 5):
 *
 *   - `pm_analytics.view`: every analytics read, over the items one can see;
 *   - `pm_analytics.share`: shared dashboards (A23; it guards nothing yet);
 *   - `pm_analytics.people`: time waiting per person, beyond one's own row.
 *
 * The module's Owners and Admins hold all three, Members `view` and `share`,
 * Viewers `view`, a Guest nothing. The keys come from the person's role in the
 * module (owner decision 802). Every read runs under the caller's own project
 * visibility, and no measure is grouped by assignee (Islestone's decision 330).
 */
import { isPersonContext } from '@/app-layer/request-context-kind';
import type { RequestContext } from '@/app-layer/types';
import { assertPm, holdsPmKey } from '@/app-layer/usecases/pm/policy';
import type { AnalyticsAffordances } from '@/lib/pm/analytics/types';

export type AnalyticsViewer = Pick<RequestContext, 'appPermissions'>;

/** The Analytics page and every analytics read. */
export const mayViewAnalytics = (ctx: AnalyticsViewer) => holdsPmKey(ctx, 'pm_analytics', 'view');
/** Shared dashboards (A23). */
export const mayShareAnalytics = (ctx: AnalyticsViewer) => mayViewAnalytics(ctx) && holdsPmKey(ctx, 'pm_analytics', 'share');
/** Time waiting per person beyond one's own row. */
export const mayReadAnalyticsPeople = (ctx: AnalyticsViewer) => mayViewAnalytics(ctx) && holdsPmKey(ctx, 'pm_analytics', 'people');

/**
 * Does the caller read time waiting at all (Islestone's decisions 332 and
 * 335)? Only a person does: an API key, an agent or a job is told nothing of
 * it, its authorising person's own row and the totals included.
 */
export const mayReadWaitingAsPerson = (ctx: RequestContext) => mayViewAnalytics(ctx) && isPersonContext(ctx);

/** The module gate and `pm_analytics.view`, a refusal audited. */
export const assertCanViewAnalytics = (ctx: RequestContext) => assertPm(ctx, ['pm_analytics', 'view'], 'Analytics');

/** What the Analytics page offers the caller (asked on the server; never in a component). */
export const analyticsAffordances = (ctx: AnalyticsViewer): AnalyticsAffordances => ({ view: mayViewAnalytics(ctx), share: mayShareAnalytics(ctx), people: mayReadAnalyticsPeople(ctx) });
