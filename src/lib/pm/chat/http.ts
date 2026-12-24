/**
 * Slack's HTTP edges in the PM module (Islestone module A38b; Islestone's
 * `src/lib/chat/{http,callback}.ts`, sub-phase 5.4a, same licensor): the
 * deployment's switch as a 404 in front of every route, the receiver's gate, the
 * sealed state cookie, and where a callback sends the browser back.
 *
 * The four POSTs under `/api/pm-chat/slack/` (`events`, and A38c's `interactions`,
 * `commands` and `options`) are public at the edge (`PUBLIC_API_REGEXES`), so
 * `acceptSlackRequest` is all that stands in front of their usecases
 * (`tests/guards/pm-chat-egress-and-receiver.test.ts` holds each route to it):
 *
 * 1. Slack closed on the deployment: 404, nothing read;
 * 2. a per-IP bound (Slack sends every workspace's events from its own addresses);
 * 3. the body through the capped stream (413 past it), never parsed before it
 *    is verified;
 * 4. Slack's signature over the raw bytes and its timestamp, within five
 *    minutes: 401 otherwise. Server-only.
 */
import { NextResponse, type NextRequest } from 'next/server';

import { env } from '@/env';
import { AppError, badRequest, notFound } from '@/lib/errors/types';
import { resolvePublicOrigin } from '@/lib/http/request-origin';
import { logger } from '@/lib/observability/logger';
import { readCappedBody } from '@/lib/pm/intake/public/capped-body';
import { PM_SLACK_RECEIVER_LIMIT } from '@/lib/security/rate-limit';
import { enforceRateLimit, isRateLimitBypassed } from '@/lib/security/rate-limit-middleware';

import { CHAT_STATE_COOKIE_PATH, CHAT_STATE_MAX_AGE_MS } from './oauth-state';
import { verifySlackSignature } from './slack/signature';
import { isPmSlackAvailable } from './switch';
import type { ChatCallbackOutcome } from './types';

/** Slack's payloads are small: a larger body is refused before it is read whole. */
export const SLACK_RECEIVER_MAX_BYTES = 256 * 1024;

/** Closed, a Slack route answers 404, before its permission check. */
export function whenSlackOpen<A extends unknown[]>(handler: (req: NextRequest, ...rest: A) => Promise<Response>) {
    return async (req: NextRequest, ...rest: A): Promise<Response> => {
        if (!isPmSlackAvailable()) throw notFound();
        return handler(req, ...rest);
    };
}

/** What the gate answers: a response to return as it is, or a verified payload. */
export type SlackAdmission = { answer: Response } | { answer: null; payload: unknown };

/**
 * A verified request of Slack's, or the answer to give without one. Events are
 * JSON; what a person does is a form, answered as its fields.
 */
export async function acceptSlackRequest(req: NextRequest, body: 'json' | 'form' = 'json'): Promise<SlackAdmission> {
    if (!isPmSlackAvailable()) throw notFound();
    if (!isRateLimitBypassed()) {
        const blocked = enforceRateLimit(req, { scope: 'pm-slack-receiver', config: PM_SLACK_RECEIVER_LIMIT }).response;
        if (blocked) return { answer: blocked };
    }
    const rawBody = await readCappedBody(req, SLACK_RECEIVER_MAX_BYTES);
    const check = verifySlackSignature({ secret: env.PM_SLACK_SIGNING_SECRET, timestamp: req.headers.get('x-slack-request-timestamp'), signature: req.headers.get('x-slack-signature'), rawBody });
    if (!check.ok) {
        logger.warn('slack request refused', { component: 'pm-chat', reason: check.reason });
        throw new AppError('The request signature is not valid.', 'SLACK_SIGNATURE_REFUSED', 401);
    }
    if (body === 'form') return { answer: null, payload: Object.fromEntries(new URLSearchParams(rawBody)) };
    try {
        return { answer: null, payload: JSON.parse(rawBody) as unknown };
    } catch {
        throw badRequest('The request body must be JSON.');
    }
}

/** HttpOnly, `SameSite=Lax` (it survives Slack's redirect back), scoped to the callbacks, ten minutes. */
export function chatStateCookieOptions() {
    return { httpOnly: true, sameSite: 'lax' as const, secure: env.NODE_ENV === 'production', path: CHAT_STATE_COOKIE_PATH, maxAge: Math.floor(CHAT_STATE_MAX_AGE_MS / 1000) };
}

/** An absolute redirect URI on the deployment's public origin, as calendar sync builds its own. */
export const slackRedirectUri = (req: NextRequest, path: string): string => new URL(path, resolvePublicOrigin(req)).toString();

/** A provider's `error` code, only when it has the shape of one; never a description. */
export function slackErrorCode(raw: string | null): string | null {
    return raw && /^[a-z_]{1,64}$/.test(raw) ? raw : raw ? 'unrecognised' : null;
}

/** Back to a page of the product with the outcome, the state cookie cleared (single use). */
export function redirectFromSlack(req: NextRequest, cookieName: string, path: string, outcome: ChatCallbackOutcome): NextResponse {
    const url = new URL(path, resolvePublicOrigin(req));
    url.searchParams.set('slack', outcome);
    const res = NextResponse.redirect(url);
    res.cookies.set(cookieName, '', { path: CHAT_STATE_COOKIE_PATH, maxAge: 0 });
    return res;
}
