/**
 * The body of `PUT /api/t/:slug/admin/members/:membershipId/restricted-access`
 * (Inflect Business P02.1c; U20). `keys` is the WHOLE set the membership should
 * hold afterwards: `[]` takes every restricted key away. `.strict()`, so an
 * undeclared member is a 400 rather than silently dropped.
 */
import { z } from 'zod';

import { RESTRICTED_PERMISSION_KEYS } from '@/lib/permissions';

export const SetRestrictedAccessSchema = z
    .object({
        keys: z.array(z.enum(RESTRICTED_PERMISSION_KEYS)).max(RESTRICTED_PERMISSION_KEYS.length * 2),
    })
    .strict();
export type SetRestrictedAccessInput = z.infer<typeof SetRestrictedAccessSchema>;
