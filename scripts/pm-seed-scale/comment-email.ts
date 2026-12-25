/**
 * The scale seed's comment by email (Islestone module A38a; after Islestone's
 * `scripts/seed-scale/comment-email.ts`, sub-phase 5.4d, its owner decision
 * 758, same licensor), so the webhook's address read, the throttles' counts,
 * the sweep's and the purge's pages meet real volume:
 *
 *   - ten comment addresses a live item, each a different writer's, at every
 *     shape (its decision 759). The token is derived from the row's id as the
 *     app derives it, and stored as its hash. Their emails were sent over the
 *     last 120 days, so about a quarter of the addresses, which live 90, have
 *     expired;
 *   - three received replies a live item, each through one of those, over the
 *     last 31 days, so the purge's 30-day page finds a full page: 85 %
 *     PROCESSED, 12 % DROPPED, 2 % FAILED, 1 % PENDING, whose job was lost. The
 *     last day holds one hour's few alone, below both throttles.
 *
 * Written once a workspace.
 */
import { createHash } from 'node:crypto';

import type { Prisma } from '@prisma/client';

import { commentTokenFor, commentTokenHash } from '@/lib/pm/comment-email/token';
import { prisma } from '@/lib/prisma';

import { stream } from './random';

const DAY_MS = 86_400_000;
const CHUNK = 5_000;
/** Comment addresses per live item. */
const ADDRESSES_PER_ITEM = 10;
/** Received replies per live item, through its first addresses. */
const REPLIES_PER_ITEM = 3;
const REPLY_DAYS = 31;
const ADDRESS_DAYS = 120;
/** `COMMENT_ADDRESS_LIFETIME_DAYS`. */
const LIFETIME_DAYS = 90;
/** Replies of the last hour. */
const FRESH_REPLIES = 20;
const DROPPED = ['THROTTLED', 'SENDER_MISMATCH', 'AUTO_REPLY', 'NO_CONTENT', 'SENDER_UNVERIFIED', 'DUPLICATE'] as const;

/** The comment addresses and received replies of one workspace; written once, when it holds none. */
export async function ensureCommentEmail(tenantId: string, slug: string, writers: readonly string[]): Promise<void> {
    if ((await prisma.emailCommentAddress.count({ where: { tenantId } })) > 0) return;
    const rng = stream(slug, 'comment-email');
    const now = Date.now();
    const items = await prisma.workItem.findMany({ where: { tenantId, deletedAt: null }, orderBy: { id: 'asc' }, select: { id: true } });
    const comments = await prisma.pmComment.findMany({ where: { tenantId, workItemId: { not: null }, deletedAt: null }, orderBy: { id: 'asc' }, take: 10_000, select: { id: true } });
    let addresses: Prisma.EmailCommentAddressCreateManyInput[] = [];
    let replies: Prisma.InboundCommentEmailCreateManyInput[] = [];
    let fresh = 0;
    for (const [n, { id: workItemId }] of items.entries()) {
        for (const [i, userId] of rng.sample(writers, ADDRESSES_PER_ITEM).entries()) {
            const id = rng.id();
            const sentAt = now - Math.floor(rng.next() * ADDRESS_DAYS * DAY_MS);
            addresses.push({ id, tenantId, userId, workItemId, tokenHash: commentTokenHash(commentTokenFor(id)), createdAt: new Date(sentAt), expiresAt: new Date(sentAt + LIFETIME_DAYS * DAY_MS) });
            if (i >= REPLIES_PER_ITEM) continue;
            const age = fresh++ < FRESH_REPLIES ? rng.next() / 24 : 1 + rng.next() * (REPLY_DAYS - 1);
            const receivedAt = new Date(now - Math.floor(age * DAY_MS));
            const replyId = rng.id();
            const reply = { id: replyId, tenantId, addressId: id, userId, workItemId, receivedAt, attempts: 1, svixId: `msg_seed_${replyId}`, emailId: `seed_${replyId}`, settledAt: new Date(receivedAt.getTime() + 60_000) };
            const roll = rng.next();
            if (roll < 0.85 && comments.length > 0) replies.push({ ...reply, status: 'PROCESSED', senderCheck: 'VERIFIED', commentId: rng.pick(comments).id, sourceDedupeHash: createHash('sha256').update(replyId).digest('hex') });
            else if (roll < 0.97) replies.push({ ...reply, status: 'DROPPED', outcomeCode: rng.pick(DROPPED) });
            else if (roll < 0.99) replies.push({ ...reply, status: 'FAILED', outcomeCode: 'FETCH_FAILED', attempts: 5 });
            else replies.push({ ...reply, status: 'PENDING', settledAt: null });
        }
        if (addresses.length < CHUNK && n < items.length - 1) continue;
        // guardrail-allow: n+1 — a bulk insert in chunks, once; a reply names its address, written before it.
        await prisma.emailCommentAddress.createMany({ data: addresses });
        await prisma.inboundCommentEmail.createMany({ data: replies });
        addresses = [];
        replies = [];
    }
    await prisma.$executeRawUnsafe('VACUUM (ANALYZE, PARALLEL 0) "pm"."EmailCommentAddress"');
    await prisma.$executeRawUnsafe('VACUUM (ANALYZE, PARALLEL 0) "pm"."InboundCommentEmail"');
}

/** A live seeded address, by its token's hash: what the webhook's read and the throttle's name. */
export async function seededCommentAddress(tenantId: string): Promise<{ id: string; tokenHash: string } | null> {
    return prisma.emailCommentAddress.findFirst({ where: { tenantId, expiresAt: { gt: new Date() }, replies: { some: {} } }, orderBy: { id: 'asc' }, select: { id: true, tokenHash: true } });
}

/** What the comment addresses' rows promise, as problems (none when they hold). */
export async function verifyCommentEmail(tenantId: string, slug: string): Promise<string[]> {
    const writers = (await prisma.emailCommentAddress.groupBy({ by: ['userId'], where: { tenantId } })).length;
    const [items, addresses, replies] = await Promise.all([
        prisma.workItem.count({ where: { tenantId, deletedAt: null } }),
        prisma.emailCommentAddress.count({ where: { tenantId } }),
        prisma.inboundCommentEmail.count({ where: { tenantId } }),
    ]);
    const due = [items * Math.min(ADDRESSES_PER_ITEM, writers), items * Math.min(REPLIES_PER_ITEM, writers)];
    return addresses === due[0] && replies === due[1] ? [] : [`${slug} holds ${addresses} comment addresses and ${replies} received replies, not ${due.join(' and ')}`];
}
