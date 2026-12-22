/**
 * Idempotent requests (Islestone module A37b; Islestone's
 * `ApiIdempotencyRepository`, same licensor; its owner decision 643). The only
 * module with queries against `ApiIdempotentRequest`.
 *
 * Every statement names the workspace, and every lookup the API key, so a key's
 * `Idempotency-Key` values are its own: another key, or another workspace,
 * using the same value meets nothing. The answer is written through the
 * encryption extension (`responseBodyEncrypted` is in the manifest), and the
 * writes are `createMany` / `updateMany` / `deleteMany`, so the audit
 * extension's rows carry counts, never the answer.
 */
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';

export interface IdempotentRequestRow {
    id: string;
    requestHash: string;
    httpStatus: number | null;
    responseBodyEncrypted: string | null;
    completedAt: Date | null;
    expiresAt: Date;
}

const rowSelect = {
    id: true,
    requestHash: true,
    httpStatus: true,
    responseBodyEncrypted: true,
    completedAt: true,
    expiresAt: true,
} as const;

export const ApiIdempotencyRepository = {
    /** Claim a key's value for a request: 1 when this request now holds it, 0 when a row already does. */
    async claim(
        db: PrismaTx,
        ctx: RequestContext,
        row: { id: string; apiKeyId: string; idempotencyKeyHash: string; requestHash: string; createdAt: Date; expiresAt: Date },
    ): Promise<number> {
        const r = await db.apiIdempotentRequest.createMany({
            data: [{ tenantId: ctx.tenantId, ...row }],
            skipDuplicates: true,
        });
        return r.count;
    },

    /** The row holding a key's value, if any. */
    async find(db: PrismaTx, ctx: RequestContext, apiKeyId: string, idempotencyKeyHash: string): Promise<IdempotentRequestRow | null> {
        return db.apiIdempotentRequest.findUnique({
            where: { tenantId_apiKeyId_idempotencyKeyHash: { tenantId: ctx.tenantId, apiKeyId, idempotencyKeyHash } },
            select: rowSelect,
        });
    },

    /**
     * A row past its expiry that the purge has not reached yet, taken over by
     * a new request: conditional on the expiry, so two requests racing for it
     * take it once.
     */
    async takeOverExpired(
        db: PrismaTx,
        ctx: RequestContext,
        id: string,
        next: { requestHash: string; createdAt: Date; expiresAt: Date },
    ): Promise<number> {
        const r = await db.apiIdempotentRequest.updateMany({
            where: { tenantId: ctx.tenantId, id, expiresAt: { lte: next.createdAt } },
            data: { requestHash: next.requestHash, createdAt: next.createdAt, expiresAt: next.expiresAt, httpStatus: null, responseBodyEncrypted: null, completedAt: null },
        });
        return r.count;
    },

    /** Record the request's answer, once: only a row still in flight takes one. */
    async complete(db: PrismaTx, ctx: RequestContext, id: string, answer: { httpStatus: number; body: string; at: Date }): Promise<number> {
        const r = await db.apiIdempotentRequest.updateMany({
            where: { tenantId: ctx.tenantId, id, completedAt: null },
            data: { httpStatus: answer.httpStatus, responseBodyEncrypted: answer.body, completedAt: answer.at },
        });
        return r.count;
    },

    /** Let a request that did not succeed go: the row is deleted while still in flight. */
    async release(db: PrismaTx, ctx: RequestContext, id: string): Promise<number> {
        const r = await db.apiIdempotentRequest.deleteMany({ where: { tenantId: ctx.tenantId, id, completedAt: null } });
        return r.count;
    },

    /** One page of a workspace's rows past their expiry, deleted (the purge). */
    async purgeExpiredPage(db: PrismaTx, ctx: RequestContext, now: Date, take: number): Promise<number> {
        const ids = await db.apiIdempotentRequest.findMany({
            where: { tenantId: ctx.tenantId, expiresAt: { lte: now } },
            orderBy: { expiresAt: 'asc' },
            take,
            select: { id: true },
        });
        if (ids.length === 0) return 0;
        const r = await db.apiIdempotentRequest.deleteMany({ where: { tenantId: ctx.tenantId, id: { in: ids.map((i) => i.id) } } });
        return r.count;
    },
};
