/**
 * The HTTP edges of uploads (Islestone module A31a; Islestone's
 * `src/lib/files/http.ts`, sub-phase 4.4b, same licensor).
 *
 *   - {@link whenPmFilesOpen}: the deployment's switch as a 404 in front of
 *     every file route.
 *   - {@link refuseCrossSite}: an upload is a same-origin act; a request the
 *     browser marks cross-site is refused before anything is read.
 *   - {@link sessionUserId}: the rate-limit key of the upload tiers, per member.
 */
import type { NextRequest } from 'next/server';

import { env } from '@/env';
import { AppError, notFound } from '@/lib/errors/types';

import { isPmFilesOpen } from './config';

/** Closed (`PM_FILES`), a file route answers 404, before its permission check. */
export function whenPmFilesOpen<A extends unknown[]>(handler: (req: NextRequest, ...rest: A) => Promise<Response>) {
    return async (req: NextRequest, ...rest: A): Promise<Response> => {
        if (!isPmFilesOpen()) throw notFound();
        return handler(req, ...rest);
    };
}

/** A request the browser says came from another site: 403 `CROSS_SITE_REFUSED`. */
export function refuseCrossSite(req: Request): void {
    if (req.headers.get('sec-fetch-site') === 'cross-site') {
        throw new AppError('Requests from other sites are refused.', 'CROSS_SITE_REFUSED', 403);
    }
}

/** The signed-in person's id, read from the session's own cookie, for a per-member rate-limit key. */
export async function sessionUserId(req: NextRequest): Promise<string | null> {
    const { getToken } = await import('next-auth/jwt');
    const token = await getToken({ req, secret: env.AUTH_SECRET });
    return typeof token?.sub === 'string' ? token.sub : null;
}
