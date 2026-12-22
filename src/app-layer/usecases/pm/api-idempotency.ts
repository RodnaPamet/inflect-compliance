/**
 * Idempotent requests (Islestone module A37b; Islestone's
 * `usecases/api-idempotency.ts`, same licensor; its owner decision 643).
 *
 * A v1 POST may carry `Idempotency-Key`. Per API key, a value is kept 24
 * hours from the request that first used it:
 *
 *   - the same value with the same method, path and body replays the first
 *     answer (its status and body, `Idempotent-Replayed: true`), and nothing
 *     is written again;
 *   - the same value with anything else is 422 `IDEMPOTENCY_KEY_REUSED`;
 *   - the same value while the first request is still running is 409
 *     `IDEMPOTENCY_KEY_IN_USE`.
 *
 * Only a success is kept (a 2xx answer). A request answered with an error
 * releases its value, so the program may send it again once it has fixed
 * what was wrong; the error itself is never replayed. A request whose
 * process stops before it answers keeps its value in flight until it
 * expires: a write may have committed, and a second one must not follow it.
 *
 * Neither the value nor the request's body is stored: their SHA-256s are, and
 * the answer is stored encrypted. Every statement names the workspace and the
 * key, so another key's values are never met.
 */
import crypto from 'node:crypto';

import { ApiIdempotencyRepository } from '@/app-layer/repositories/pm/ApiIdempotencyRepository';
import type { RequestContext } from '@/app-layer/types';
import { AppError, badRequest, forbidden } from '@/lib/errors/types';
import { runInPmContext } from '@/lib/pm/db-context';

import { pmGate } from './policy';

/** How long a value is kept (Islestone's decision 643). */
export const IDEMPOTENCY_WINDOW_MS = 24 * 60 * 60 * 1000;

/** A value: 1 to 255 visible ASCII characters (a UUID is the usual choice). */
export const IDEMPOTENCY_KEY_PATTERN = /^[\x21-\x7e]{1,255}$/;

export const IDEMPOTENCY_KEY_REUSED = 'IDEMPOTENCY_KEY_REUSED' as const;
export const IDEMPOTENCY_KEY_IN_USE = 'IDEMPOTENCY_KEY_IN_USE' as const;

export type IdempotencyStart = { kind: 'proceed'; id: string } | { kind: 'replay'; httpStatus: number; body: string };

function sha256(text: string): string {
    return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

/** The value's hash: what is stored and looked up. */
export function hashIdempotencyKey(value: string): string {
    return sha256(value);
}

/** The request's hash: its method, its path with its query, and its body as sent. */
export function hashIdempotentRequest(method: string, pathWithQuery: string, body: string): string {
    return sha256(`${method.toUpperCase()}\n${pathWithQuery}\n${body}`);
}

/** A value the header may carry, or a 400. */
export function parseIdempotencyKey(raw: string): string {
    if (!IDEMPOTENCY_KEY_PATTERN.test(raw)) {
        throw badRequest('Idempotency-Key must be 1 to 255 visible ASCII characters, such as a UUID.', { reason: 'IDEMPOTENCY_KEY_INVALID' });
    }
    return raw;
}

function keyOf(ctx: RequestContext): string {
    if (!ctx.apiKeyId) throw forbidden('This is the public API: call it with an API key.', { reason: 'API_KEY_REQUIRED' });
    return ctx.apiKeyId;
}

function reused(): AppError {
    return new AppError(
        'This Idempotency-Key was used in the last 24 hours for a different request. Use a new key for a new request.',
        IDEMPOTENCY_KEY_REUSED,
        422,
        true,
        { reason: IDEMPOTENCY_KEY_REUSED },
    );
}

function inUse(): AppError {
    return new AppError(
        'A request with this Idempotency-Key is still being answered. Wait for its answer, or use a new key.',
        IDEMPOTENCY_KEY_IN_USE,
        409,
        true,
        { reason: IDEMPOTENCY_KEY_IN_USE },
    );
}

/**
 * Before the request's own work: claim the value, or answer from the row
 * already holding it. One short transaction of its own, committed before the
 * work starts, so a second request with the same value sees it at once.
 */
export async function beginIdempotentRequest(
    ctx: RequestContext,
    input: { idempotencyKey: string; requestHash: string },
    now: Date = new Date(),
): Promise<IdempotencyStart> {
    await pmGate(ctx);
    const apiKeyId = keyOf(ctx);
    const idempotencyKeyHash = hashIdempotencyKey(input.idempotencyKey);
    const expiresAt = new Date(now.getTime() + IDEMPOTENCY_WINDOW_MS);
    return runInPmContext(ctx, async (db) => {
        const id = crypto.randomUUID();
        if ((await ApiIdempotencyRepository.claim(db, ctx, { id, apiKeyId, idempotencyKeyHash, requestHash: input.requestHash, createdAt: now, expiresAt })) === 1) {
            return { kind: 'proceed', id };
        }
        const held = await ApiIdempotencyRepository.find(db, ctx, apiKeyId, idempotencyKeyHash);
        // Released or purged between the claim and the read: the value is free; one more claim.
        if (!held) {
            const retried = await ApiIdempotencyRepository.claim(db, ctx, { id, apiKeyId, idempotencyKeyHash, requestHash: input.requestHash, createdAt: now, expiresAt });
            if (retried === 1) return { kind: 'proceed', id };
            throw inUse();
        }
        // Past its 24 hours and not yet purged: the value is new again.
        if (held.expiresAt.getTime() <= now.getTime()) {
            const taken = await ApiIdempotencyRepository.takeOverExpired(db, ctx, held.id, { requestHash: input.requestHash, createdAt: now, expiresAt });
            if (taken === 1) return { kind: 'proceed', id: held.id };
            throw inUse();
        }
        if (held.requestHash !== input.requestHash) throw reused();
        if (!held.completedAt || held.httpStatus === null || held.responseBodyEncrypted === null) throw inUse();
        return { kind: 'replay', httpStatus: held.httpStatus, body: held.responseBodyEncrypted };
    });
}

/** The request succeeded: keep its answer for the rest of the 24 hours. */
export async function finishIdempotentRequest(ctx: RequestContext, id: string, answer: { httpStatus: number; body: string }, now: Date = new Date()): Promise<void> {
    await pmGate(ctx);
    await runInPmContext(ctx, (db) => ApiIdempotencyRepository.complete(db, ctx, id, { ...answer, at: now }));
}

/** The request did not succeed: free its value, so the program may try again. */
export async function releaseIdempotentRequest(ctx: RequestContext, id: string): Promise<void> {
    await pmGate(ctx);
    await runInPmContext(ctx, (db) => ApiIdempotencyRepository.release(db, ctx, id));
}

/**
 * The purge's pass over one workspace: every row past its expiry, in bounded
 * pages. Run by the job alone, admitted only while the workspace holds the module.
 */
export async function purgeExpiredIdempotentRequests(ctx: RequestContext, now: Date, page = 5_000, maxPages = 100): Promise<number> {
    let purged = 0;
    for (let i = 0; i < maxPages; i += 1) {
        // guardrail-allow: n+1 — a bounded drain: each pass deletes one page of expired rows.
        const n = await runInPmContext(ctx, (db) => ApiIdempotencyRepository.purgeExpiredPage(db, ctx, now, page));
        purged += n;
        if (n < page) break;
    }
    return purged;
}
