/**
 * The limits of a PM item template (Islestone module A7c1; Islestone's
 * `TEMPLATE_LIMITS`, same licensor). Client-safe: the forms read them, and
 * the request schemas and the usecase hold them.
 */
export const TEMPLATE_LIMITS = {
    nameLength: 100,
    titleLength: 500,
    descriptionLength: 50_000,
    subItems: 50,
    dueInDaysMax: 3650,
} as const;
