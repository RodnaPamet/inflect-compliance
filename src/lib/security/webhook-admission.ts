/**
 * What every inbound webhook passes before anybody looks at what it says: a
 * per-address budget, then a body read under a cap.
 *
 * Webhook routes are public and deliberately not wrapped by
 * `withApiErrorHandling` (`src/lib/errors/route-exemptions.ts`), so the default
 * mutation limit does not reach them and they ask for these two themselves.
 */
import { createHash, randomUUID, timingSafeEqual } from 'crypto';
import { NextResponse, type NextRequest } from 'next/server';
import { readCappedBody } from '@/lib/http/read-capped-body';
import { WEBHOOK_INBOUND_LIMIT } from '@/lib/security/rate-limit';
import { enforceRateLimit, isRateLimitBypassed } from '@/lib/security/rate-limit-middleware';

/**
 * 1 MiB. The deliveries acted on are GitHub `branch_protection_rule` events,
 * ServiceNow change records, Microsoft Graph change notifications, scan results
 * and Stripe events: tens of kilobytes at most. A sender's documented maximum
 * is not the cap. GitHub allows a payload of up to 25 MB, which only an event
 * nothing here acts on (a very large `push`) approaches, and the answer to one
 * is a 413 in the sender's own delivery log.
 */
export const WEBHOOK_MAX_BODY_BYTES = 1024 * 1024;

/** A 413 for a body over the cap. Nothing of the delivery is kept. */
export function webhookBodyTooLarge(): NextResponse {
    return NextResponse.json({ error: 'Webhook body too large' }, { status: 413 });
}

/** The 429 to answer when the caller's address has spent its budget, or null. */
export function webhookRateLimited(req: NextRequest, scope: string): NextResponse | null {
    if (isRateLimitBypassed()) return null;
    const { response } = enforceRateLimit(req, { scope, config: WEBHOOK_INBOUND_LIMIT });
    if (!response) return null;
    response.headers.set('x-request-id', req.headers.get('x-request-id') || randomUUID());
    return response;
}

export type WebhookAdmission =
    | { readonly ok: true; readonly rawBody: string }
    | { readonly ok: false; readonly response: NextResponse };

/** The budget, then the capped body: the raw text, or the response to return. */
export async function admitWebhook(req: NextRequest, scope: string): Promise<WebhookAdmission> {
    const limited = webhookRateLimited(req, scope);
    if (limited) return { ok: false, response: limited };
    const read = await readCappedBody(req, WEBHOOK_MAX_BODY_BYTES);
    if (!read.ok) return { ok: false, response: webhookBodyTooLarge() };
    return { ok: true, rawBody: read.body };
}

/** Compared as digests, so neither the content nor the length shows in the time. */
export function equalInConstantTime(a: string, b: string): boolean {
    const digest = (value: string) => createHash('sha256').update(value, 'utf8').digest();
    return timingSafeEqual(digest(a), digest(b));
}
