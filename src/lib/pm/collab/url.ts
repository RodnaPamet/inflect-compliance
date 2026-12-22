/**
 * Where a browser reaches the PM collaboration server (Islestone module A25;
 * Islestone's `src/lib/collab/url.ts`, sub-phase 4.1b, same licensor; its
 * owner decision 358): `NEXT_PUBLIC_COLLAB_URL` when the build names one (local
 * development, where no Caddy stands in front), else the page's own origin
 * under `/collab` with the WebSocket scheme, which Caddy routes to the `collab`
 * service before the app.
 *
 * Islestone derives it from its public app URL; here one image serves every
 * host, so it is read from the page's own address. That is also what the
 * policy admits: a same-origin `wss:` is `'self'` in `connect-src`
 * (`src/lib/security/csp.ts`). Client-safe.
 */
import { env } from '@/env-client';

export function collabUrl(page: Pick<Location, 'protocol' | 'host'> = window.location): string {
    if (env.NEXT_PUBLIC_COLLAB_URL) return env.NEXT_PUBLIC_COLLAB_URL;
    return `${page.protocol === 'https:' ? 'wss:' : 'ws:'}//${page.host}/collab`;
}
