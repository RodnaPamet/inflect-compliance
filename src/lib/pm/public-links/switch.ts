/**
 * Whether public links exist on this deployment (Islestone module 8.4e). Server-only.
 *
 *   PM_PUBLIC_LINKS=1   open
 *   PM_PUBLIC_LINKS=0   closed, everywhere
 *   unset               closed in production, open elsewhere
 *
 * Unset must not open an anonymous door in production, so an operator opens it, as with
 * the public intake forms (`src/lib/pm/intake/public-switch.ts`). Before it comes the
 * constant `PUBLIC_LINKS_OFFERED`, which no deployment can overrule, and after it the
 * workspace's own switch. Closed, every address answers what a wrong one answers, no link
 * can be made, and the pages of the workspace do not mention them.
 */
import { env } from '@/env';

import { PUBLIC_LINKS_OFFERED } from './config';

export function isPmPublicLinksOpen(): boolean {
    if (!PUBLIC_LINKS_OFFERED) return false;
    if (env.PM_PUBLIC_LINKS === '1') return true;
    if (env.PM_PUBLIC_LINKS === '0') return false;
    return env.NODE_ENV !== 'production';
}
