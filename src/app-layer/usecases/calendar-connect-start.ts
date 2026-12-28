/**
 * Send a person to Google or Microsoft to connect their calendar: for their own
 * deadlines (`/calendar`), or for a module's feed (owner decision 825: one
 * connection, one callback, one address registered at each provider).
 *
 * Refused before the round trip where it could not end well: the provider is not
 * set up or the organisation has not consented (`assertCalendarConnectable`), or
 * the connection they have is still being taken down. A new permission would
 * replace the token those removals need, and strand the events.
 *
 * @module usecases/calendar-connect-start
 */
import type { NextResponse } from 'next/server';

import { ConflictError } from '@/lib/errors/types';
import type { CalendarFeedId } from '@/lib/modules/calendar-feeds';

import { CALENDAR_CALLBACK_PATH, prepareCalendarOAuthFlow } from '../integrations/providers/calendar/oauth-flow';
import { buildCalendarAuthorizeUrl } from '../integrations/providers/calendar/token';
import type { RequestContext } from '../types';
import { assertCalendarConnectable } from './calendar-connectability';
import { calendarRequestRun, readConnectionsForFeed, type CalendarProviderId } from './user-calendar-connection';

export interface CalendarSignIn {
    /** Where the browser goes, as a top-level navigation. */
    authorizeUrl: string;
    /** Sets the sealed flow on the answer that hands the URL over. */
    bind(res: NextResponse): void;
}

export async function startCalendarSignIn(
    ctx: RequestContext,
    input: { provider: CalendarProviderId; tenantSlug: string; origin: string; feed: CalendarFeedId | null },
): Promise<CalendarSignIn> {
    const { provider, tenantSlug, origin, feed } = input;
    // For Microsoft: the directory the consent was granted in, the authority the person must be sent to.
    const { entraTenantId } = await assertCalendarConnectable(ctx, provider);
    const known = (await calendarRequestRun(ctx)((db) => readConnectionsForFeed(db, ctx))).get(provider);
    if (known?.standing === 'DISCONNECTING' || known?.standing === 'MOVING') {
        throw new ConflictError('Inflect is still removing its events from this calendar. Connect again when they are gone.', { reason: `CALENDAR_${known.standing}` });
    }
    // The callback is outside the /t/[tenantSlug] tree and recovers all of this from the sealed flow.
    const flow = prepareCalendarOAuthFlow({ tenantSlug, provider, userId: ctx.userId, feed });
    const authorizeUrl = buildCalendarAuthorizeUrl({
        provider,
        redirectUri: `${origin}${CALENDAR_CALLBACK_PATH}`,
        state: flow.state,
        codeChallenge: flow.codeChallenge,
        entraTenantId,
    });
    return { authorizeUrl, bind: flow.bind };
}
