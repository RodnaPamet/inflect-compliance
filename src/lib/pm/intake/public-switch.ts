/**
 * Whether the PM module's public intake forms are open on this deployment
 * (Islestone module A9b; Islestone's `public-switch.ts`, same licensor; its
 * decision 86): a form published for "anyone with the link" takes requests
 * only while this says yes.
 *
 *   PM_INTAKE_PUBLIC_FORMS=1   open
 *   PM_INTAKE_PUBLIC_FORMS=0   closed
 *   unset                      closed in production, open otherwise
 *
 * Closed, every public form page, its submit and the confirmation link
 * answer the one 404 an unknown form answers, and no form can be made
 * public. Server-only (it reads `@/env`).
 */
import { env } from '@/env';

export function isPmPublicIntakeOpen(): boolean {
    if (env.PM_INTAKE_PUBLIC_FORMS === '1') return true;
    if (env.PM_INTAKE_PUBLIC_FORMS === '0') return false;
    return env.NODE_ENV !== 'production';
}
