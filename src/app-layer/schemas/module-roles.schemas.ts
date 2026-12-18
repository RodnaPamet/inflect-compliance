/**
 * The body of `PUT /api/t/:slug/admin/members/:membershipId/module-roles`
 * (owner decisions 802 and 818; `docs/inflect-business/islestone-module.md`,
 * section 5, "Writers").
 *
 *   - `module`: a module that declares a role layer (today PM).
 *   - `role`: the module role the member should hold, or `null` to remove the
 *     row so the member takes the default from their inflect role again
 *     (decision 817).
 *   - `version`: the row's version as the caller read it, or `null` when the
 *     caller saw no row. The write is conditional on it.
 *
 * `.strict()`, so an undeclared member is a 400 rather than silently dropped.
 */
import { z } from 'zod';

export const SetModuleRoleSchema = z
    .object({
        module: z.string().min(1).max(32),
        role: z.string().min(1).max(32).nullable(),
        version: z.number().int().min(1).nullable(),
    })
    .strict();
export type SetModuleRoleInput = z.infer<typeof SetModuleRoleSchema>;
