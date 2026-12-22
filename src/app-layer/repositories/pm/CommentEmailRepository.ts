/**
 * Comment by email's rows in the PM module (Islestone module A38a; Islestone's
 * `CommentEmailRepository.ts`, sub-phase 5.4d, same licensor): members' comment
 * addresses and the replies received through them. Every query is filtered by
 * `tenantId` and runs in the caller's module transaction; the webhook's address
 * lookup, before any workspace is known, is the usecase's, under its named
 * bypass.
 */
import type { InboundCommentEmailStatus, IntakeSenderCheck, Prisma } from '@prisma/client';

import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';

type Ctx = Pick<RequestContext, 'tenantId'>;

/** The replies one purge statement removes at most. */
export const COMMENT_EMAIL_PURGE_PAGE = 1_000;
/** The pending replies one sweep looks at. */
export const COMMENT_EMAIL_SWEEP_TAKE = 200;

/** The codes a settled reply names (the CHECK `InboundCommentEmail_outcome_codes`). */
export const COMMENT_EMAIL_OUTCOMES = [
    'CLOSED',
    'THROTTLED',
    'THROTTLED_WORKSPACE',
    'ADDRESS_GONE',
    'NO_CONTENT',
    'AUTO_REPLY',
    'SENDER_MISMATCH',
    'SENDER_UNVERIFIED',
    'MEMBER_NOT_ACTIVE',
    'NOT_ALLOWED',
    'ITEM_UNAVAILABLE',
    'DUPLICATE',
    'STORE_FAILED',
    'FETCH_FAILED',
    'FETCH_NO_API_KEY',
    'FETCH_NOT_FOUND',
    'FETCH_UNAUTHORISED',
    'FETCH_MALFORMED',
] as const;
export type CommentEmailOutcome = (typeof COMMENT_EMAIL_OUTCOMES)[number];

export const inboundCommentSelect = {
    id: true,
    tenantId: true,
    addressId: true,
    userId: true,
    workItemId: true,
    emailId: true,
    status: true,
    outcomeCode: true,
    attempts: true,
    leaseUntil: true,
    commentId: true,
    receivedAt: true,
} satisfies Prisma.InboundCommentEmailSelect;

export type InboundCommentRow = Prisma.InboundCommentEmailGetPayload<{ select: typeof inboundCommentSelect }>;

export class CommentEmailRepository {
    // ─── Addresses ──────────────────────────────────────────────────────

    /** Remove the expired addresses of these people on this item: a new email makes a new address, so a new token. */
    static async removeExpiredAddresses(db: PrismaTx, ctx: Ctx, workItemId: string, userIds: readonly string[], now: Date): Promise<void> {
        await db.emailCommentAddress.deleteMany({ where: { tenantId: ctx.tenantId, workItemId, userId: { in: [...userIds] }, expiresAt: { lte: now } } });
    }

    /** Insert the addresses that do not exist yet (a person's existing one is kept). */
    static async insertAddresses(
        db: PrismaTx,
        ctx: Ctx,
        rows: ReadonlyArray<{ id: string; userId: string; workItemId: string; tokenHash: string; expiresAt: Date }>,
    ): Promise<void> {
        if (rows.length === 0) return;
        await db.emailCommentAddress.createMany({ data: rows.map((r) => ({ tenantId: ctx.tenantId, ...r })), skipDuplicates: true });
    }

    /** These people's addresses on this item. */
    static async addressesOf(db: PrismaTx, ctx: Ctx, workItemId: string, userIds: readonly string[]) {
        if (userIds.length === 0) return [];
        return db.emailCommentAddress.findMany({
            where: { tenantId: ctx.tenantId, workItemId, userId: { in: [...userIds] } },
            take: userIds.length,
            select: { id: true, userId: true },
        });
    }

    /** Push the addresses' expiry on: 90 days after the email that carries them. */
    static async extendAddresses(db: PrismaTx, ctx: Ctx, ids: readonly string[], expiresAt: Date): Promise<void> {
        if (ids.length === 0) return;
        await db.emailCommentAddress.updateMany({ where: { tenantId: ctx.tenantId, id: { in: [...ids] } }, data: { expiresAt } });
    }

    static async markAddressUsed(db: PrismaTx, ctx: Ctx, id: string, at: Date): Promise<void> {
        await db.emailCommentAddress.updateMany({ where: { tenantId: ctx.tenantId, id }, data: { lastUsedAt: at } });
    }

    /**
     * The address a token names, across workspaces (the webhook resolves it
     * before any workspace is known, under `webhook-ingest`): one probe of
     * the unique `EmailCommentAddress_tokenHash_key`.
     */
    static async addressByTokenHash(db: PrismaTx, tokenHash: string) {
        return db.emailCommentAddress.findUnique({
            where: { tokenHash },
            select: { id: true, tenantId: true, userId: true, workItemId: true, expiresAt: true, tenant: { select: { id: true, slug: true, organizationId: true, deletedAt: true } } },
        });
    }

    /** One page of the addresses expired before `before`, oldest first (the purge's read, on `(tenantId, expiresAt)`). */
    static async expiredAddressPage(db: PrismaTx, ctx: Ctx, before: Date): Promise<string[]> {
        const page = await db.emailCommentAddress.findMany({
            where: { tenantId: ctx.tenantId, expiresAt: { lt: before } },
            orderBy: { expiresAt: 'asc' },
            take: COMMENT_EMAIL_PURGE_PAGE,
            select: { id: true },
        });
        return page.map((p) => p.id);
    }

    /** Remove addresses expired before `before` (the purge), one page. */
    static async purgeExpiredAddresses(db: PrismaTx, ctx: Ctx, before: Date): Promise<number> {
        const ids = await CommentEmailRepository.expiredAddressPage(db, ctx, before);
        if (ids.length === 0) return 0;
        const r = await db.emailCommentAddress.deleteMany({ where: { tenantId: ctx.tenantId, id: { in: ids } } });
        return r.count;
    }

    // ─── Received replies ───────────────────────────────────────────────

    /**
     * Lock an address for the rest of the transaction: a reply's repeat check,
     * throttle and insert run under it, one at a time per address.
     */
    static async lockAddress(db: PrismaTx, ctx: Ctx, addressId: string): Promise<boolean> {
        const rows = await db.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM pm."EmailCommentAddress" WHERE "id" = ${addressId} AND "tenantId" = ${ctx.tenantId} FOR UPDATE`;
        return rows.length === 1;
    }

    /**
     * The workspace's own lock on its replies' daily count (an advisory lock
     * on the transaction, `pm-comment-email:<workspace>`): two addresses' replies
     * count the workspace's day one after another.
     */
    static async lockWorkspaceReplies(db: PrismaTx, ctx: Ctx): Promise<void> {
        await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`pm-comment-email:${ctx.tenantId}`}))`;
    }

    static async findInbound(db: PrismaTx, ctx: Ctx, svixId: string, emailId: string) {
        return db.inboundCommentEmail.findFirst({ where: { tenantId: ctx.tenantId, OR: [{ svixId }, { emailId }] }, select: inboundCommentSelect });
    }

    static async getInbound(db: PrismaTx, ctx: Ctx, id: string) {
        return db.inboundCommentEmail.findFirst({ where: { id, tenantId: ctx.tenantId }, select: inboundCommentSelect });
    }

    /** Replies received since `since`, through one address or across the workspace: the throttles. */
    static async countInboundSince(db: PrismaTx, ctx: Ctx, since: Date, addressId?: string): Promise<number> {
        return db.inboundCommentEmail.count({ where: { tenantId: ctx.tenantId, receivedAt: { gte: since }, ...(addressId ? { addressId } : {}) } });
    }

    static async createInbound(
        db: PrismaTx,
        ctx: Ctx,
        data: { addressId: string; userId: string; workItemId: string; svixId: string; emailId: string; status: 'PENDING' | 'DROPPED'; outcomeCode: CommentEmailOutcome | null },
    ) {
        return db.inboundCommentEmail.create({
            data: { tenantId: ctx.tenantId, ...data, settledAt: data.status === 'PENDING' ? null : new Date() },
            select: inboundCommentSelect,
        });
    }

    /**
     * Claim a pending reply for one attempt, under a lease: 0 when it is not
     * pending, another attempt holds it, or another claim counted first.
     */
    static async claimInbound(db: PrismaTx, ctx: Ctx, id: string, attempts: number, now: Date, leaseUntil: Date): Promise<number> {
        const r = await db.inboundCommentEmail.updateMany({
            where: { id, tenantId: ctx.tenantId, status: 'PENDING', attempts, OR: [{ leaseUntil: null }, { leaseUntil: { lt: now } }] },
            data: { attempts: { increment: 1 }, leaseUntil },
        });
        return r.count;
    }

    /** Settle a pending reply as DROPPED or FAILED with its code. */
    static async dropInbound(
        db: PrismaTx,
        ctx: Ctx,
        id: string,
        data: { status: Extract<InboundCommentEmailStatus, 'DROPPED' | 'FAILED'>; outcomeCode: CommentEmailOutcome; senderCheck?: IntakeSenderCheck | null; attachmentsDropped?: number },
    ): Promise<number> {
        const r = await db.inboundCommentEmail.updateMany({
            where: { id, tenantId: ctx.tenantId, status: 'PENDING' },
            data: { ...data, leaseUntil: null, settledAt: new Date() },
        });
        return r.count;
    }

    /**
     * Settle a pending reply as the comment it became, in the comment's own
     * transaction. The unique `(tenantId, sourceDedupeHash)` refuses a second
     * comment from one message (P2002).
     */
    static async settleProcessed(
        db: PrismaTx,
        ctx: Ctx,
        id: string,
        data: { commentId: string; sourceDedupeHash: string; senderCheck: IntakeSenderCheck; attachmentsDropped: number },
    ): Promise<number> {
        const r = await db.inboundCommentEmail.updateMany({
            where: { id, tenantId: ctx.tenantId, status: 'PENDING' },
            data: { ...data, status: 'PROCESSED', outcomeCode: null, leaseUntil: null, settledAt: new Date() },
        });
        return r.count;
    }

    /** Whether a message already became a comment in this workspace. */
    static async processedByDedupeHash(db: PrismaTx, ctx: Ctx, hash: string): Promise<boolean> {
        const row = await db.inboundCommentEmail.findFirst({ where: { tenantId: ctx.tenantId, sourceDedupeHash: hash }, select: { id: true } });
        return row !== null;
    }

    /**
     * Pending replies received before `before` whose lease, if any, has run
     * out: the sweep. Raw SQL naming the 'PENDING' literal, so the partial
     * `InboundCommentEmail_pending` ("tenantId", "receivedAt") can serve it: a
     * bound status cannot prove the index's predicate (Islestone's decision 758).
     */
    static async stalePending(db: PrismaTx, ctx: Ctx, before: Date, now: Date): Promise<Array<{ id: string; attempts: number }>> {
        return db.$queryRaw<Array<{ id: string; attempts: number }>>`
            SELECT r."id", r."attempts"
              FROM pm."InboundCommentEmail" r
             WHERE r."tenantId" = ${ctx.tenantId}
               AND r."status" = 'PENDING'
               AND r."receivedAt" < ${before}
               AND (r."leaseUntil" IS NULL OR r."leaseUntil" < ${now})
             ORDER BY r."receivedAt"
             LIMIT ${COMMENT_EMAIL_SWEEP_TAKE}`;
    }

    /** One page of the settled replies received before `before`, oldest first (the purge's read, on `(tenantId, receivedAt)`). */
    static async purgeableInboundPage(db: PrismaTx, ctx: Ctx, before: Date): Promise<string[]> {
        const page = await db.inboundCommentEmail.findMany({
            where: { tenantId: ctx.tenantId, receivedAt: { lt: before }, status: { not: 'PENDING' } },
            orderBy: { receivedAt: 'asc' },
            take: COMMENT_EMAIL_PURGE_PAGE,
            select: { id: true },
        });
        return page.map((p) => p.id);
    }

    /** Remove settled replies received before `before` (the purge), one page. */
    static async purgeInbound(db: PrismaTx, ctx: Ctx, before: Date): Promise<number> {
        const ids = await CommentEmailRepository.purgeableInboundPage(db, ctx, before);
        if (ids.length === 0) return 0;
        const r = await db.inboundCommentEmail.deleteMany({ where: { tenantId: ctx.tenantId, id: { in: ids } } });
        return r.count;
    }

    /** Give an attempt's lease back, so the queue's retry can claim the reply. */
    static async releaseLease(db: PrismaTx, ctx: Ctx, id: string): Promise<void> {
        await db.inboundCommentEmail.updateMany({ where: { id, tenantId: ctx.tenantId, status: 'PENDING' }, data: { leaseUntil: null } });
    }

    /** The addressee's sign-in address's lookup hash and membership, as the reply's check reads them. */
    static async addresseeOf(db: PrismaTx, ctx: Ctx, userId: string) {
        return db.tenantMembership.findFirst({
            where: { tenantId: ctx.tenantId, userId },
            select: { status: true, user: { select: { emailHash: true } } },
        });
    }
}
