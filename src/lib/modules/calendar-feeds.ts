/**
 * MODULE CALENDAR FEEDS (owner decisions 825 and 856).
 *
 * A person has one calendar connection per workspace and provider, and it is
 * Platform's: the consent, the token, the calendar "Inflect" and the end of all
 * of them (`usecases/calendar-connection-session.ts`). What a module puts into that
 * calendar is a FEED on it, the module's own: which events, who may have them,
 * when they are pushed and taken out. The connection names the feeds that use
 * it (`UserCalendarConnection.moduleFeeds`), and Platform asks each through the
 * hook its module declares (a seam in `eslint-rules/module-boundaries.js`).
 *
 * The hooks are loaded when a feed is met, because Platform's calendar page must
 * not load a module's code for a workspace that does not hold it. Server-only.
 */
import type { RequestContext } from '@/app-layer/types';
import type { CalendarProviderId } from '@/app-layer/usecases/user-calendar-connection';

import type { GrantedModuleId } from './gate';

/** Every feed, with the module it belongs to. The key is stored on the connection. */
export const CALENDAR_FEEDS = { PM_WORK_ITEMS: 'PM' } as const satisfies Record<string, GrantedModuleId>;
export type CalendarFeedId = keyof typeof CALENDAR_FEEDS;

export function isCalendarFeedId(value: unknown): value is CalendarFeedId {
    return typeof value === 'string' && Object.prototype.hasOwnProperty.call(CALENDAR_FEEDS, value);
}

export interface CalendarFeedHook {
    /**
     * Whether this person may have the feed in this workspace now: the module held, the
     * deployment's and the workspace's switch, their own permission. Throws where not.
     * Asked again when the person comes back from the provider, before anything is stored.
     */
    assertMayTurnOn(ctx: RequestContext, provider: CalendarProviderId): Promise<void>;
    /** Turn it on, on the live connection named. */
    turnOn(ctx: RequestContext, provider: CalendarProviderId, connectionId: string): Promise<void>;
    /**
     * The person ends the whole connection: start taking the feed's events out (`removing`,
     * how many are recorded); the feed leaves the connection when the last of them is gone.
     * Where the module cannot take them out, because the workspace has it no more, the feed
     * leaves at once and its events stay in the calendar (`left`).
     */
    stop(ctx: RequestContext, provider: CalendarProviderId): Promise<{ removing: number; left: number }>;
    /** The page of the workspace on which the person turned it on. */
    returnPath(tenantSlug: string): string;
}

/** The hook of a feed. */
export async function loadCalendarFeed(feed: CalendarFeedId): Promise<CalendarFeedHook> {
    const hooks: Readonly<Record<CalendarFeedId, () => Promise<CalendarFeedHook>>> = {
        PM_WORK_ITEMS: async () => (await import('./pm/calendar-feeds')).pmCalendarFeed,
    };
    return hooks[feed]();
}
