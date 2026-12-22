/**
 * Inbound email's deployment switch and address domain (Islestone module A9c;
 * Islestone's `src/lib/intake/email/switch.ts`, sub-phase 2.6c, same licensor;
 * its owner decisions 120 to 123).
 *
 *   PM_INTAKE_EMAIL=1   open
 *   PM_INTAKE_EMAIL=0   closed
 *   unset               closed in production, open otherwise
 *
 * The same shape as public forms (`isPmPublicIntakeOpen`). It is also the kill
 * switch: every received email counts toward the provider's quota, so closing
 * it stops the processing (the webhook answers 200 and stores nothing) and the
 * settings that turn an address on. Server-only (it reads `@/env`).
 */
import { env } from '@/env';

export const DEFAULT_PM_INTAKE_EMAIL_DOMAIN = 'in.islestone.cloud';

export function isPmInboundEmailOpen(): boolean {
    if (env.PM_INTAKE_EMAIL === '1') return true;
    if (env.PM_INTAKE_EMAIL === '0') return false;
    return env.NODE_ENV !== 'production';
}

/** The domain of every project's intake address. */
export function pmIntakeEmailDomain(): string {
    return (env.PM_INTAKE_EMAIL_DOMAIN || DEFAULT_PM_INTAKE_EMAIL_DOMAIN).toLowerCase();
}
