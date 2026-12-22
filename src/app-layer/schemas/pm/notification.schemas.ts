/**
 * Request schemas for the PM module's notifications (Islestone module A12e;
 * Islestone's `src/lib/schemas/notifications.ts`, same licensor).
 */
import { z } from 'zod';

import { EMAIL_DELIVERIES, PREFERENCE_TYPES } from '@/lib/modules/pm/notification-preferences';

/** `PUT /pm/notification-preferences`: the kinds to change; `reset` returns one to its default. */
export const UpdatePreferencesSchema = z
    .object({
        rows: z
            .array(
                z.union([
                    z.object({ type: z.enum(PREFERENCE_TYPES), inApp: z.boolean(), email: z.enum(EMAIL_DELIVERIES) }).strict(),
                    z.object({ type: z.enum(PREFERENCE_TYPES), reset: z.literal(true) }).strict(),
                ]),
            )
            .min(1)
            .max(PREFERENCE_TYPES.length),
    })
    .strict();
