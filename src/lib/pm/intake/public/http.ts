/**
 * The two public intake routes' gates (Islestone module A9b; Islestone's
 * `src/lib/intake/public/http.ts`, sub-phase 2.6b, same licensor; its owner
 * decisions 88 and 98, decision 848 here). Both routes are public at the edge
 * (`PUBLIC_API_REGEXES`, `src/lib/auth/guard.ts`), so their handlers
 * authenticate nothing and bound everything themselves;
 * `tests/guards/pm-public-intake-boundary.test.ts` holds each route's POST to
 * its gate here, called before its usecase:
 *
 * - `admitPublicIntakeRequest` (`POST /api/pm-intake/forms/<publicId>`): the
 *   per-IP and per-form limits (5 a minute, 30 an hour, beside the edge's
 *   read tier on the same path), a cross-site refusal, `application/json`
 *   only and a 64 KB body read through a capped stream. The usecase then asks
 *   the signed token, proof-of-work, trap, schema and daily caps.
 * - `admitAddressConfirmation` (`POST /api/pm-intake/confirm`): 10 a minute per
 *   IP, the same refusals, a 4 KB body holding a token.
 *
 * Neither reads a session: a signed-in member who opens a public link is
 * anyone else, so no session crosses into the workspace a link resolves to.
 * The cross-site check stops another site from spending a form's budget
 * (there is no session to ride, so classic CSRF does not apply); a
 * cross-origin `fetch` with `application/json` also needs a CORS preflight,
 * which the middleware refuses for an unlisted origin.
 *
 * Islestone's gates call the usecase themselves; here the route does, as
 * every route in this repository, so the module map's own walk sees which
 * usecase holds the module gate (`moduleSelfGateOf`). The order is the same.
 */
import type { NextRequest } from 'next/server';

import { AppError, badRequest } from '@/lib/errors/types';
import { isPmPublicIntakeOpen } from '@/lib/pm/intake/public-switch';
import { PM_INTAKE_CONFIRM_LIMIT, PM_INTAKE_PUBLIC_SUBMIT_HOURLY_LIMIT, PM_INTAKE_PUBLIC_SUBMIT_LIMIT, type RateLimitConfig } from '@/lib/security/rate-limit';
import { enforceRateLimit, isRateLimitBypassed } from '@/lib/security/rate-limit-middleware';

import { readCappedJson } from './capped-body';
import { publicFormNotFound } from './not-found';

/** The public submit's body cap. */
export const PUBLIC_SUBMIT_MAX_BYTES = 64 * 1024;
/** The confirmation's body cap (a token and nothing else). */
export const CONFIRM_MAX_BYTES = 4 * 1024;

/** A rate-limit scope may carry the form's public id only when it has a public id's shape. */
const PUBLIC_ID_SHAPE = /^[A-Za-z0-9_-]{22}$/;

function limited(req: NextRequest, scope: string, config: RateLimitConfig): Response | null {
    if (isRateLimitBypassed()) return null;
    return enforceRateLimit(req, { scope, config }).response ?? null;
}

/** Hygiene shared by both routes: no cross-site post, JSON only. */
function refuseUnlessSameSiteJson(req: NextRequest): void {
    if (req.headers.get('sec-fetch-site') === 'cross-site') {
        throw new AppError('Requests from other sites are refused.', 'CROSS_SITE_REFUSED', 403);
    }
    const type = (req.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
    if (type !== 'application/json') throw new AppError('Send the request as application/json.', 'UNSUPPORTED_MEDIA_TYPE', 415);
}

/** What a gate answers: a 429 to return as it is, or what the usecase may read. */
export type Admission<T> = { limited: Response } | { limited: null; input: T };

/** `POST /api/pm-intake/forms/<publicId>`: may this post reach the usecase, and its parsed body. */
export async function admitPublicIntakeRequest(req: NextRequest, publicId: string): Promise<Admission<unknown>> {
    // Closed, the route is the same 404 as an unknown form, before any work.
    if (!isPmPublicIntakeOpen()) throw publicFormNotFound();
    const formKey = PUBLIC_ID_SHAPE.test(publicId) ? publicId : 'invalid';
    const blocked =
        limited(req, `pm-intake-public:${formKey}`, PM_INTAKE_PUBLIC_SUBMIT_LIMIT) ??
        limited(req, `pm-intake-public-hour:${formKey}`, PM_INTAKE_PUBLIC_SUBMIT_HOURLY_LIMIT);
    if (blocked) return { limited: blocked };
    refuseUnlessSameSiteJson(req);
    return { limited: null, input: await readCappedJson(req, PUBLIC_SUBMIT_MAX_BYTES) };
}

/** `POST /api/pm-intake/confirm`: may this post reach the usecase, and the link's token. */
export async function admitAddressConfirmation(req: NextRequest): Promise<Admission<string>> {
    if (!isPmPublicIntakeOpen()) throw publicFormNotFound();
    const blocked = limited(req, 'pm-intake-confirm', PM_INTAKE_CONFIRM_LIMIT);
    if (blocked) return { limited: blocked };
    refuseUnlessSameSiteJson(req);
    const body = await readCappedJson(req, CONFIRM_MAX_BYTES);
    const token = typeof body === 'object' && body !== null ? (body as { token?: unknown }).token : undefined;
    if (typeof token !== 'string') throw badRequest('The request is not valid.');
    return { limited: null, input: token };
}
