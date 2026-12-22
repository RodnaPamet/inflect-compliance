/**
 * The webhooks' request shapes (Islestone module A37c; Islestone's
 * `src/lib/schemas/webhook.ts`, same licensor). Bounds only: the usecase says
 * which URL, event or project a webhook may name.
 */
import { z } from 'zod';

import { WEBHOOK_LIMITS } from '@/lib/pm/webhooks/types';

const Name = z.string().min(1).max(200);
const Url = z.string().min(1).max(WEBHOOK_LIMITS.urlMax);
const EventNames = z.array(z.string().min(1).max(64)).min(1).max(WEBHOOK_LIMITS.eventsMax);
const Status = z.enum(['ENABLED', 'DISABLED']);

export const CreateWebhookSchema = z
    .object({
        name: Name,
        url: Url,
        eventNames: EventNames,
        /** `null` or absent: the workspace's webhook. */
        projectId: z.string().min(1).max(64).nullable().optional(),
        status: Status.optional(),
    })
    .strict();

export const UpdateWebhookSchema = z
    .object({
        name: Name.optional(),
        url: Url.optional(),
        eventNames: EventNames.optional(),
        projectId: z.string().min(1).max(64).nullable().optional(),
        status: Status.optional(),
    })
    .strict();

/** "Send again every failed delivery" of one webhook in a window. */
export const SendAgainFailedSchema = z
    .object({
        from: z.string().datetime({ offset: true }),
        to: z.string().datetime({ offset: true }),
    })
    .strict();

export const DeliveryLogQuerySchema = z.object({
    status: z.enum(['PENDING', 'SENDING', 'SUCCEEDED', 'FAILED', 'CANCELLED']).optional(),
    eventName: z.string().min(1).max(64).optional(),
    cursor: z.string().min(1).max(200).optional(),
    limit: z.coerce.number().int().min(1).max(100).optional(),
});

export type CreateWebhookBody = z.infer<typeof CreateWebhookSchema>;
export type UpdateWebhookBody = z.infer<typeof UpdateWebhookSchema>;
export type DeliveryLogQuery = z.infer<typeof DeliveryLogQuerySchema>;
