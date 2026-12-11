/**
 * Request bodies of the Client people section (Infleqt Audit 2c, #6233).
 * The level is read from the one rule set's list, never from the generated
 * enum, so a level the rules do not know is a 400.
 */
import { z } from 'zod';
import { CLIENT_LEVELS } from '@/lib/client/scope-rules';

export const InviteClientSchema = z
    .object({
        email: z.string().trim().email('Valid email required').max(320),
        level: z.enum(CLIENT_LEVELS),
    })
    .strict();

export const SetClientLevelSchema = z
    .object({
        level: z.enum(CLIENT_LEVELS),
    })
    .strict();
