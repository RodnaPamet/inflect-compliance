/**
 * The addresses of a public link (Islestone module 8.4e). Client-safe and pure. Both are
 * public paths in `src/lib/auth/guard.ts`, and in both the token is what opens them, so
 * neither is ever logged (`src/lib/observability/vital-route.ts`).
 */

/** A link's page. */
export const publicSharePath = (token: string): string => `/pm-share/${token}`;

/** One picture of a public page: `ref` says which, and only together with that link's token. */
export const publicPicturePath = (token: string, ref: string): string => `/api/pm-share/${token}/pictures/${ref}`;
