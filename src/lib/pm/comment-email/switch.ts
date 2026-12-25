/**
 * Comment by email's deployment switch (Islestone module A38a; Islestone's
 * `src/lib/comment-email/switch.ts`, sub-phase 5.4d, same licensor).
 *
 *   PM_EMAIL_COMMENTS=1   open
 *   anything else         closed, everywhere
 *
 * Islestone opens it outside production when unset; here nothing is received
 * unless a deployment says so, as calendar sync. Independent of
 * `PM_INTAKE_EMAIL`, whose webhook, domain and Resend values it shares. Closed,
 * an email about a comment carries neither its text nor a `Reply-To` and no
 * address is made, the webhook stores nothing for a comment address, and the
 * jobs settle what they find without posting. Production refuses `1` without
 * Resend's values (`startup-pm-intake-email-check.ts`). Server-only.
 */
import { env } from '@/env';

export function isPmEmailCommentsOpen(): boolean {
    return env.PM_EMAIL_COMMENTS === '1';
}
