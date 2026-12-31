/**
 * Calendar sync's HTTP edge (Islestone module A18a; Islestone's
 * `src/lib/calendar-sync/http.ts`, sub-phase 3.3b, same licensor): the
 * deployment's switch as a 404 in front of every route. Signing in to a
 * provider and coming back from it is Platform's
 * (`/api/integrations/calendar/callback`, owner decision 825). Server-only.
 */
import type { NextRequest } from 'next/server';

import { notFound } from '@/lib/errors/types';

import { isPmCalendarSyncOpen } from './switch';

/** Closed (`PM_CALENDAR_SYNC`), a calendar sync route answers 404, before its permission check. */
export function whenCalendarSyncOpen<A extends unknown[]>(handler: (req: NextRequest, ...rest: A) => Promise<Response>) {
    return async (req: NextRequest, ...rest: A): Promise<Response> => {
        if (!isPmCalendarSyncOpen()) throw notFound();
        return handler(req, ...rest);
    };
}
