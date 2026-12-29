/**
 * The PM module's guest-invitation hook, its declared entry point for Platform's
 * redemption (`src/lib/modules/guest-invites.ts`, a SEAM in
 * `eslint-rules/module-boundaries.js`). The hook is
 * `src/app-layer/usecases/pm/guest-invitation.ts`.
 */
export { pmGuestInviteHook } from '@/app-layer/usecases/pm/guest-invitation';
