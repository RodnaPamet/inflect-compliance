/**
 * Request schemas for the PM module's notifications (Islestone module A12e, A12f;
 * Islestone's `src/lib/schemas/notifications.ts`, same licensor).
 */
import { z } from 'zod';

import { INBOX_VIEWS } from '@/lib/modules/pm/inbox';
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

/** `GET /pm/inbox?view=&type=&cursor=&limit=`. */
export const InboxQuerySchema = z
    .object({
        view: z.enum(INBOX_VIEWS),
        type: z.enum(PREFERENCE_TYPES).optional(),
        limit: z.coerce.number().int().min(1).max(100).optional(),
        cursor: z.string().max(1000).optional(),
    })
    .strict();
export type InboxQuery = z.infer<typeof InboxQuerySchema>;

/** `PATCH /pm/inbox/:notificationId`. */
export const InboxChangeSchema = z
    .object({ read: z.boolean().optional(), done: z.boolean().optional() })
    .strict()
    .refine((v) => v.read !== undefined || v.done !== undefined, { message: 'Name read or done.' });
