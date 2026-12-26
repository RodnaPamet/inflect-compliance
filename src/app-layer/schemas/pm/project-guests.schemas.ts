/**
 * What is sent to let a guest into a project and to change what they may do there
 * (Islestone module 8.4g). Every body is strict. Whether the workspace gives a level is
 * the use case's to ask.
 */
import { z } from 'zod';

import { PM_GUEST_LEVELS } from '@/lib/modules/pm/contract/guest-routes';

const Level = z.enum(PM_GUEST_LEVELS);

export const InviteProjectGuestSchema = z.object({ email: z.string().trim().toLowerCase().min(3).max(254).email(), level: Level, firmId: z.string().min(1).max(64).optional() }).strict();
export type InviteProjectGuestInput = z.infer<typeof InviteProjectGuestSchema>;

export const ChangeGuestLevelSchema = z.object({ level: Level }).strict();

/** The workspace's switch, with every level it gives: at least one, or there would be guests nobody could invite. */
export const GuestSettingsSchema = z.object({ guestsOn: z.boolean(), levels: z.array(Level).min(1).max(PM_GUEST_LEVELS.length) }).strict();
export type GuestSettingsInput = z.infer<typeof GuestSettingsSchema>;
