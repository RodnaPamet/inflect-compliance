/**
 * Whether people of other companies may be let into projects on this deployment
 * (Islestone module 8.4g). Server-only.
 *
 *   PM_PROJECT_GUESTS=1   open
 *   PM_PROJECT_GUESTS=0   closed, everywhere
 *   unset                 closed in production, open elsewhere
 *
 * The first release that can invite a guest must run in every container before anybody
 * is invited, because an older one does not know the role in every place it is read. So
 * unset is closed in production, as with the public links (`../public-links/switch.ts`),
 * and an operator opens it. After it comes the workspace's own switch, which only an
 * Owner of the module turns on. Closed, nobody is invited, no invitation of a guest can
 * be used, and a guest who is there sees no project.
 */
import { env } from '@/env';

export function isPmGuestsOpen(): boolean {
    if (env.PM_PROJECT_GUESTS === '1') return true;
    if (env.PM_PROJECT_GUESTS === '0') return false;
    return env.NODE_ENV !== 'production';
}
