/**
 * The inbound email webhook's gate (Islestone module A9c; Islestone's
 * `src/lib/intake/email/http.ts`, sub-phase 2.6c, same licensor; its owner
 * decisions 98 and 122). `POST /api/pm-email/resend` is public at the edge
 * (`PUBLIC_API_REGEXES`, `src/lib/auth/guard.ts`), so this function is all
 * that stands in front of its usecase
 * (`tests/guards/pm-public-intake-boundary.test.ts` holds the route to it):
 *
 * 1. inbound email and comment by email (A38a) both closed on the deployment:
 *    200 and nothing read;
 * 2. a per-IP abuse bound;
 * 3. the body read through a capped stream (`WEBHOOK_MAX_BYTES`, 413 past it),
 *    never parsed before it is verified;
 * 4. the Svix signature over the raw bytes (`verifySvixSignature`), refused
 *    outside five minutes (401);
 * 5. then the route calls the usecase, which finds the address and records
 *    the delivery. The answer is the same 200 (`resendWebhookReceived`)
 *    whatever it found. Nothing is fetched here.
 *
 * Islestone's gate calls the usecase itself; here the route does, as in
 * `src/lib/pm/intake/public/http.ts`, so the module map's walk sees which
 * usecase holds the module gate. The order is the same. Server-only.
 */
import type { NextRequest } from 'next/server';

import { env } from '@/env';
import { jsonResponse } from '@/lib/api-response';
import { AppError, badRequest } from '@/lib/errors/types';
import { logger } from '@/lib/observability/logger';
import { isPmEmailCommentsOpen } from '@/lib/pm/comment-email/switch';
import { readCappedBody } from '@/lib/pm/intake/public/capped-body';
import { PM_INTAKE_EMAIL_WEBHOOK_LIMIT } from '@/lib/security/rate-limit';
import { enforceRateLimit, isRateLimitBypassed } from '@/lib/security/rate-limit-middleware';

import { isPmInboundEmailOpen } from './switch';
import { verifySvixSignature } from './svix';

/** The `email.received` event is metadata only: a generous cap. */
export const WEBHOOK_MAX_BYTES = 256 * 1024;

/** The one answer of a delivery that was taken, whatever it turned out to be. */
export function resendWebhookReceived(outcome?: string): Response {
    if (outcome) logger.info('pm intake email webhook', { component: 'pm-intake-email', outcome });
    return jsonResponse({ received: true });
}

/** What the gate answers: a response to return as it is, or a verified delivery. */
export type WebhookAdmission = { answer: Response } | { answer: null; input: { svixId: string; payload: unknown } };

/** `POST /api/pm-email/resend`: a verified delivery, or the answer to give without one. */
export async function admitResendWebhook(req: NextRequest): Promise<WebhookAdmission> {
    if (!isPmInboundEmailOpen() && !isPmEmailCommentsOpen()) return { answer: resendWebhookReceived() };
    if (!isRateLimitBypassed()) {
        const blocked = enforceRateLimit(req, { scope: 'pm-intake-email-webhook', config: PM_INTAKE_EMAIL_WEBHOOK_LIMIT }).response;
        if (blocked) return { answer: blocked };
    }
    const rawBody = await readCappedBody(req, WEBHOOK_MAX_BYTES);
    const svixId = req.headers.get('svix-id');
    const check = verifySvixSignature({
        secret: env.PM_RESEND_WEBHOOK_SECRET,
        id: svixId,
        timestamp: req.headers.get('svix-timestamp'),
        signature: req.headers.get('svix-signature'),
        rawBody,
    });
    if (!check.ok || !svixId) {
        logger.warn('pm intake email webhook refused', { component: 'pm-intake-email', reason: check.ok ? 'MISSING_HEADERS' : check.reason });
        throw new AppError('The webhook signature is not valid.', 'WEBHOOK_SIGNATURE_REFUSED', 401);
    }
    try {
        return { answer: null, input: { svixId, payload: JSON.parse(rawBody) as unknown } };
    } catch {
        throw badRequest('The webhook body must be JSON.');
    }
}
