/**
 * The refusal a grant gets when it would give somebody a permission its author
 * does not hold (#4467): a custom role on create, update and assign
 * (`assertGrantWithinOwnAuthority` in `usecases/custom-roles.ts`), and a
 * built-in role, a cleared custom role or an API key's scopes
 * (`policies/role-grant.policies.ts`).
 *
 * The message names the permissions as engineering keys
 * (`admin.tenant_lifecycle`), which the custom roles page used to show the user
 * verbatim. The refusal also carries this reason and the keys in
 * `error.details`, so the page can name the permissions by their grid labels in
 * the user's language.
 *
 * Client-safe: no server imports, so the roles page can read the reason.
 */
export const CUSTOM_ROLE_GRANT_EXCEEDS_HOLDER = 'CUSTOM_ROLE_GRANT_EXCEEDS_HOLDER' as const;

/**
 * The permission keys (`domain.action`) a parsed API error body names, when it
 * is this refusal; `null` for any other body.
 */
export function grantExceedingKeys(body: unknown): string[] | null {
    const details = (
        body as { error?: { details?: { reason?: unknown; exceeded?: unknown } } } | null
    )?.error?.details;
    if (details?.reason !== CUSTOM_ROLE_GRANT_EXCEEDS_HOLDER) return null;
    return Array.isArray(details.exceeded)
        ? details.exceeded.filter((k): k is string => typeof k === 'string')
        : [];
}
