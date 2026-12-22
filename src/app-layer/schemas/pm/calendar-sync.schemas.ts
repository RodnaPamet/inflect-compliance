/**
 * Request schemas for the PM module's calendar sync (Islestone module A18a;
 * Islestone's `src/lib/schemas/calendar-sync.ts`, sub-phase 3.3b, same licensor).
 */
import type { CalendarProvider } from '@prisma/client';
import { z } from 'zod';

import { ValidationError } from '@/lib/errors/types';
import { CALENDAR_CONNECTION_ACTIONS } from '@/lib/pm/calendar-sync/types';

export const SetCalendarSyncSettingsSchema = z.object({ syncEnabled: z.boolean() }).strict();
export type SetCalendarSyncSettingsInput = z.infer<typeof SetCalendarSyncSettingsSchema>;

/** What the member asks of their connection (A18b): deleted events put back, or a deleted calendar made again. */
export const CalendarConnectionActionSchema = z.object({ action: z.enum(CALENDAR_CONNECTION_ACTIONS) }).strict();

const PROVIDER_PARAM = z.enum(['google', 'microsoft']);

/** `?provider=google|microsoft` as the provider enum; anything else is a 400. */
export function providerParam(raw: string | null): CalendarProvider {
    const parsed = PROVIDER_PARAM.safeParse(raw);
    if (!parsed.success) throw new ValidationError('provider must be google or microsoft.', { reason: 'INVALID_PROVIDER' });
    return parsed.data === 'google' ? 'GOOGLE' : 'MICROSOFT';
}
