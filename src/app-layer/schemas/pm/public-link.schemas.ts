/**
 * What is sent to make a public link and to switch them (Islestone module 8.4e). The day
 * itself is judged by the use case, in the workspace's calendar.
 */
import { z } from 'zod';

export const MakePublicLinkSchema = z
    .object({
        /** `YYYY-MM-DD`: the last day the link opens. */
        lastDay: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/),
    })
    .strict();
export type MakePublicLinkInput = z.infer<typeof MakePublicLinkSchema>;

export const PublicLinkSettingsSchema = z.object({ linksOn: z.boolean() }).strict();
export type PublicLinkSettingsInput = z.infer<typeof PublicLinkSettingsSchema>;
