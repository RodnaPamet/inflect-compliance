/**
 * Request schemas for the PM module's calendar sync (Islestone module A18a;
 * Islestone's `src/lib/schemas/calendar-sync.ts`, sub-phase 3.3b, same licensor).
 */
import type { CalendarProvider } from '@prisma/client';
import { z } from 'zod';

import { ValidationError } from '@/lib/errors/types';

export const SetCalendarSyncSettingsSchema = z.object({ syncEnabled: z.boolean() }).strict();
export type SetCalendarSyncSettingsInput = z.infer<typeof SetCalendarSyncSettingsSchema>;

const PROVIDER_PARAM = z.enum(['google', 'microsoft']);

/** `?provider=google|microsoft` as the provider enum; anything else is a 400. */
export function providerParam(raw: string | null): CalendarProvider {
    const parsed = PROVIDER_PARAM.safeParse(raw);
    if (!parsed.success) throw new ValidationError('provider must be google or microsoft.', { reason: 'INVALID_PROVIDER' });
    return parsed.data === 'google' ? 'GOOGLE' : 'MICROSOFT';
}
