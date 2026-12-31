/**
 * Comment by email, received (Islestone module A38a; Islestone's
 * `usecases/comment-email.ts`, sub-phase 5.4d, same licensor; its owner
 * decisions 714 to 717, 757 and 758). What goes out is `./comment-mail.ts`: an
 * email about a comment carries its text and each recipient's own reply address
 * for the item, while the deployment opens it (`PM_EMAIL_COMMENTS`).
 *
 * In, two halves, as intake's (`./intake-email.ts`):
 *
 * 1. `receiveCommentEmailEvent`: the webhook, after its route verified the Svix
 *    signature and `receiveInboundEmailEvent` found a comment address among the
 *    recipients. The token's hash names the address under
 *    `runWithoutRls({ reason: 'webhook-ingest' })`, the surface's one read
 *    before a workspace is known; an unknown or expired address, a deleted
 *    workspace or one without the module now stores nothing. Then, as the
 *    workspace's system user, under the address's lock and the workspace's: a
 *    repeat (`svix-id`, `email_id`) is a no-op, the throttles (30 an hour per
 *    address, 300 a day per workspace) record a DROPPED row, anything else a
 *    PENDING row and `pm-comment-email-fetch`. Nothing is fetched inline. While
 *    the module may only be read (8.1b) the row alone is recorded: the reply
 *    becomes a comment when the module may be written again, by the sweep.
 * 2. `processCommentEmail`: the job. It claims the row under a lease, reads the
 *    message as intake does, and posts the text above the quoted history as the
 *    member's comment only when every check of decision 715 holds: the `From` is
 *    the addressee's own sign-in address (its lookup hash; a look-alike
 *    character refused), the sender check is VERIFIED, it is no auto-reply or
 *    bounce, the member is ACTIVE, may comment and sees the item, and the item is
 *    live in an unarchived project. The comment goes through `addComment` as that
 *    member, as a plain string, so its mentions, watchers, bells, change notice
 *    and automation event follow as for any comment; the row is settled in the
 *    comment's own transaction, and one message becomes one comment. Anything
 *    else settles the row DROPPED with its code and, when the `From` was the
 *    member's own address, rings them once in the app: never the text, never an
 *    email, so no auto-responder can loop with ours. Attachments are dropped and
 *    counted.
 *
 * The sweep queues again the pending replies whose job was lost, or that waited
 * while the module could only be read; the purge removes replies after 30 days, and expired addresses.
 *
 * Logs and audit entries carry ids, codes and counts; never an address, a
 * subject or text.
 */
import type { IntakeSenderCheck } from '@prisma/client';

import { buildTenantSystemJobContext, resolveMemberContext } from '@/app-layer/context-system';
import { formatKey } from '@/app-layer/domain/pm/work-item-key';
import { logEvent } from '@/app-layer/events/audit';
import { enqueue } from '@/app-layer/jobs/queue';
import { mayCommentOnWorkItems } from '@/app-layer/policies/pm/work-item';
import { CommentEmailRepository, type CommentEmailOutcome, type InboundCommentRow } from '@/app-layer/repositories/pm/CommentEmailRepository';
import { PmMemberRepository } from '@/app-layer/repositories/pm/PmMemberRepository';
import { WorkItemRepository } from '@/app-layer/repositories/pm/WorkItemRepository';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { runWithoutRls } from '@/lib/db/rls-middleware';
import { AppError } from '@/lib/errors/types';
import { logger } from '@/lib/observability/logger';
import { isPmEmailCommentsOpen } from '@/lib/pm/comment-email/switch';
import { commentTokenHash } from '@/lib/pm/comment-email/token';
import { runInPmContext } from '@/lib/pm/db-context';
import { hasAsciiLookalike } from '@/lib/pm/intake/email/address';
import type { InboundContent } from '@/lib/pm/intake/email/content';
import { readInboundContent } from '@/lib/pm/intake/email/read-content';
import { ResendTerminalError } from '@/lib/pm/intake/email/resend-api';
import { hashForLookup } from '@/lib/security/encryption';
import { readableModulesOf, readModuleAccess } from '@/lib/server/module-grants.server';

import { ringCommentNotPosted, type CommentNotPostedReason } from './bells';
import { inIntakeWriteQueue } from './intake-write-queue';
import { withPmRowsVisible } from './pm-rows-visible';
import { addComment } from './work-item-collab';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

/** Received replies are kept this long. */
export const COMMENT_EMAIL_RETENTION_DAYS = 30;
/** Per address an hour; per workspace a day. */
export const COMMENT_EMAIL_THROTTLE = { addressPerHour: 30, workspacePerDay: 300 } as const;
/** The fetch job's attempts before a reply is settled FAILED. */
export const COMMENT_EMAIL_MAX_ATTEMPTS = 5;
/** How long one attempt holds a reply. */
export const COMMENT_EMAIL_LEASE_MS = 10 * 60 * 1000;
/** A pending reply older than this with no live lease is queued again by the sweep. */
export const COMMENT_EMAIL_STALE_MS = 15 * 60 * 1000;

// ─── The webhook ──────────────────────────────────────────────────────────

export type CommentEmailReceiveOutcome = 'UNKNOWN_ADDRESS' | 'DUPLICATE' | 'REQUEUED' | 'THROTTLED' | 'THROTTLED_WORKSPACE' | 'WAITING' | 'QUEUED';

interface ResolvedCommentAddress {
    id: string;
    tenantId: string;
    tenantSlug: string;
    userId: string;
    workItemId: string;
    /** The workspace may only read the module now. */
    readsOnly: boolean;
}

/** The live comment address a token names, in a workspace that has PM now, if only to read, or null. */
async function resolveCommentAddress(token: string, now: Date): Promise<ResolvedCommentAddress | null> {
    const row = await runWithoutRls({ reason: 'webhook-ingest' }, (db) => CommentEmailRepository.addressByTokenHash(db, commentTokenHash(token)));
    if (!row || row.expiresAt <= now || row.tenant.deletedAt) return null;
    const access = await readModuleAccess(row.tenant);
    if (!readableModulesOf(access).includes('PM')) return null;
    return { id: row.id, tenantId: row.tenantId, tenantSlug: row.tenant.slug, userId: row.userId, workItemId: row.workItemId, readsOnly: !access.full.includes('PM') };
}

function isUniqueViolation(err: unknown): boolean {
    return typeof err === 'object' && err !== null && (err as { code?: unknown }).code === 'P2002';
}

/** The fetch job's id: one per reply and attempt, so a lost job can be queued again. */
export function commentEmailJobId(inboundId: string, attempts: number): string {
    return `pm-comment-email-fetch-${inboundId}-${attempts}`;
}

/**
 * Take one verified webhook delivery addressed to a comment address. The answer
 * to the provider is the same 200 whatever the outcome.
 */
export async function receiveCommentEmailEvent(input: { svixId: string; emailId: string; token: string }): Promise<CommentEmailReceiveOutcome> {
    const now = new Date();
    const address = await resolveCommentAddress(input.token, now);
    if (!address) return 'UNKNOWN_ADDRESS';
    const ctx = await buildTenantSystemJobContext({ tenantId: address.tenantId, tenantSlug: address.tenantSlug, job: 'pm-comment-email-webhook' });
    let result: { outcome: CommentEmailReceiveOutcome; enqueue: { id: string; attempts: number } | null };
    try {
        // One workspace's replies take their turn in this process, then under
        // the address's lock and the workspace's: the repeat check and the
        // throttles count one reply after another, and a waiter holds no
        // connection (`intake-write-queue.ts`).
        const record = async (db: PrismaTx): Promise<typeof result> => {
            if (!(await CommentEmailRepository.lockAddress(db, ctx, address.id))) return { outcome: 'UNKNOWN_ADDRESS', enqueue: null };
            await CommentEmailRepository.lockWorkspaceReplies(db, ctx);
            const seen = await CommentEmailRepository.findInbound(db, ctx, input.svixId, input.emailId);
            if (seen && seen.status !== 'PENDING') return { outcome: 'DUPLICATE', enqueue: null };
            if (seen) return address.readsOnly ? { outcome: 'WAITING', enqueue: null } : { outcome: 'REQUEUED', enqueue: { id: seen.id, attempts: seen.attempts } };
            let dropped: Extract<CommentEmailOutcome, 'THROTTLED' | 'THROTTLED_WORKSPACE'> | null = null;
            if ((await CommentEmailRepository.countInboundSince(db, ctx, new Date(now.getTime() - HOUR), address.id)) >= COMMENT_EMAIL_THROTTLE.addressPerHour) {
                dropped = 'THROTTLED';
            } else if ((await CommentEmailRepository.countInboundSince(db, ctx, new Date(now.getTime() - DAY))) >= COMMENT_EMAIL_THROTTLE.workspacePerDay) {
                dropped = 'THROTTLED_WORKSPACE';
            }
            const row = await CommentEmailRepository.createInbound(db, ctx, {
                addressId: address.id,
                userId: address.userId,
                workItemId: address.workItemId,
                svixId: input.svixId,
                emailId: input.emailId,
                status: dropped ? 'DROPPED' : 'PENDING',
                outcomeCode: dropped,
            });
            if (dropped) return { outcome: dropped, enqueue: null };
            return address.readsOnly ? { outcome: 'WAITING', enqueue: null } : { outcome: 'QUEUED', enqueue: { id: row.id, attempts: row.attempts } };
        };
        // Past the module's row policy only for a reply that has to wait, as intake's (`./intake-email.ts`).
        result = await inIntakeWriteQueue(`comment-email:${address.tenantId}`, () =>
            runInPmContext(ctx, (db) => (address.readsOnly ? withPmRowsVisible(db, () => record(db)) : record(db))),
        );
    } catch (err) {
        // Two deliveries of one email racing: the other recorded it.
        if (isUniqueViolation(err)) return 'DUPLICATE';
        throw err;
    }
    if (result.enqueue) {
        // A failure here answers 500, so the provider retries; the retry finds
        // the pending row and queues it again.
        await enqueue('pm-comment-email-fetch', { tenantId: address.tenantId, inboundId: result.enqueue.id }, { jobId: commentEmailJobId(result.enqueue.id, result.enqueue.attempts) });
    }
    return result.outcome;
}

// ─── The job ──────────────────────────────────────────────────────────────

export type CommentEmailProcessOutcome = 'SKIPPED' | 'POSTED' | 'DROPPED' | 'FAILED';

/** The codes that mean "your own reply, refused", as the member's bell says them. */
const BELL_REASON: Partial<Record<CommentEmailOutcome, CommentNotPostedReason>> = {
    SENDER_UNVERIFIED: 'UNVERIFIED',
    NOT_ALLOWED: 'NOT_ALLOWED',
    ITEM_UNAVAILABLE: 'ITEM_UNAVAILABLE',
    NO_CONTENT: 'NO_CONTENT',
};

/** Settle a reply DROPPED or FAILED, and ring the member once when `own` says the reply was their own. */
async function settle(
    ctx: RequestContext,
    row: InboundCommentRow,
    status: 'DROPPED' | 'FAILED',
    code: CommentEmailOutcome,
    { own = false, ...read }: { senderCheck?: IntakeSenderCheck; attachmentsDropped?: number; own?: boolean } = {},
): Promise<CommentEmailProcessOutcome> {
    const reason = own ? BELL_REASON[code] : undefined;
    await runInPmContext(ctx, async (db) => {
        const settled = await CommentEmailRepository.dropInbound(db, ctx, row.id, { status, outcomeCode: code, ...read });
        if (settled === 1 && reason) ringCommentNotPosted(db, ctx, { inboundId: row.id, userId: row.userId, workItemId: row.workItemId, reason });
    });
    logger.info('pm comment email settled', { component: 'pm-comment-email', inboundId: row.id, status, code });
    return status;
}

/** The `pm-comment-email-fetch` job: read one reply and post it as the member's comment, or settle it with its code. */
export async function processCommentEmail(input: { tenantId: string; inboundId: string }): Promise<CommentEmailProcessOutcome> {
    const ctx = await buildTenantSystemJobContext({ tenantId: input.tenantId, job: 'pm-comment-email-fetch' });
    const now = new Date();
    const row = await runInPmContext(ctx, async (db) => {
        const found = await CommentEmailRepository.getInbound(db, ctx, input.inboundId);
        if (!found || found.status !== 'PENDING') return null;
        return (await CommentEmailRepository.claimInbound(db, ctx, found.id, found.attempts, now, new Date(now.getTime() + COMMENT_EMAIL_LEASE_MS))) === 1 ? found : null;
    });
    if (!row) return 'SKIPPED';
    const { addressId } = row;
    const lastAttempt = row.attempts + 1 >= COMMENT_EMAIL_MAX_ATTEMPTS;
    // A failure the queue retries gives its lease back first, so the retry can claim the row.
    const retryLater = async (err: unknown): Promise<never> => {
        await runInPmContext(ctx, (db) => CommentEmailRepository.releaseLease(db, ctx, row.id));
        throw err;
    };

    if (!isPmEmailCommentsOpen()) return settle(ctx, row, 'DROPPED', 'CLOSED');
    if (!addressId) return settle(ctx, row, 'DROPPED', 'ADDRESS_GONE');

    let content: InboundContent | null;
    try {
        content = await readInboundContent(row.emailId, { component: 'pm-comment-email', inboundId: row.id });
    } catch (err) {
        if (err instanceof ResendTerminalError) return settle(ctx, row, 'FAILED', `FETCH_${err.code}`);
        if (lastAttempt) return settle(ctx, row, 'FAILED', 'FETCH_FAILED');
        return retryLater(err);
    }
    if (!content) return settle(ctx, row, 'DROPPED', 'NO_CONTENT');
    const { senderCheck, attachmentsDropped, dedupeHash, fromAddress, body } = content;
    const read = { senderCheck, attachmentsDropped };
    // An auto-reply or a bounce is never a person's reply: dropped, never answered, never rung.
    if (content.automated) return settle(ctx, row, 'DROPPED', 'AUTO_REPLY', read);

    // The addressee's own sign-in address, by its lookup hash; a look-alike is no match.
    const addressee = await runInPmContext(ctx, (db) => CommentEmailRepository.addresseeOf(db, ctx, row.userId));
    const fromMatches = fromAddress !== null && !hasAsciiLookalike(fromAddress) && addressee?.user.emailHash != null && addressee.user.emailHash === hashForLookup(fromAddress);
    if (!fromMatches) return settle(ctx, row, 'DROPPED', 'SENDER_MISMATCH', read);
    // Rung only while the member is still ACTIVE: a deactivated one hears nothing.
    if (senderCheck !== 'VERIFIED') return settle(ctx, row, 'DROPPED', 'SENDER_UNVERIFIED', { ...read, own: addressee.status === 'ACTIVE' });

    const member = await resolveMemberContext({ tenantId: ctx.tenantId, userId: row.userId, job: 'pm-comment-email-fetch', discriminator: row.id });
    if (!member) return settle(ctx, row, 'DROPPED', 'MEMBER_NOT_ACTIVE', read);
    const own = { ...read, own: true };
    const { item, sees, posted } = await runInPmContext(ctx, async (db) => {
        const [found] = await WorkItemRepository.listForFanOut(db, ctx, [row.workItemId]);
        return {
            item: found ?? null,
            sees: found !== undefined && (await PmMemberRepository.activeUserIds(db, ctx, found.projectId, [row.userId])).has(row.userId),
            posted: await CommentEmailRepository.processedByDedupeHash(db, ctx, dedupeHash),
        };
    });
    if (!item) return settle(ctx, row, 'DROPPED', 'ITEM_UNAVAILABLE', own);
    if (!sees || !mayCommentOnWorkItems(member)) return settle(ctx, row, 'DROPPED', 'NOT_ALLOWED', own);
    if (!body) return settle(ctx, row, 'DROPPED', 'NO_CONTENT', own);
    if (posted) return settle(ctx, row, 'DROPPED', 'DUPLICATE', read);

    const asMember: RequestContext = { ...member, pmVia: { via: 'email', emailCommentAddressId: addressId, inboundCommentEmailId: row.id } };
    try {
        await addComment(asMember, row.workItemId, { body }, {
            inTx: async (db, created) => {
                const settled = await CommentEmailRepository.settleProcessed(db, asMember, row.id, { commentId: created.id, sourceDedupeHash: dedupeHash, senderCheck, attachmentsDropped });
                // Another attempt settled it first: this comment is not made.
                if (settled !== 1) throw new AppError('The reply was settled by another attempt.', 'COMMENT_EMAIL_RACED', 409);
                await CommentEmailRepository.markAddressUsed(db, asMember, addressId, new Date());
                await logEvent(db, asMember, {
                    action: 'COMMENT_EMAIL_POSTED',
                    entityType: 'PmComment',
                    entityId: created.id,
                    details: `A reply by email became a comment on ${formatKey(item.project.keyPrefix, item.number)}`,
                    detailsJson: { category: 'entity_lifecycle', entityName: 'PmComment', operation: 'created', summary: 'COMMENT_EMAIL_POSTED' },
                    metadata: { workItemId: row.workItemId, attachmentsDropped },
                });
            },
        });
    } catch (err) {
        if (isUniqueViolation(err)) return settle(ctx, row, 'DROPPED', 'DUPLICATE', read);
        if (err instanceof AppError) {
            if (err.code === 'COMMENT_EMAIL_RACED') return 'SKIPPED';
            if (err.status === 403 || err.status === 404) return settle(ctx, row, 'DROPPED', 'NOT_ALLOWED', own);
            if (err.status === 409) return settle(ctx, row, 'DROPPED', 'ITEM_UNAVAILABLE', own);
            if (err.status === 400) return settle(ctx, row, 'DROPPED', 'NO_CONTENT', own);
        }
        if (lastAttempt) return settle(ctx, row, 'FAILED', 'STORE_FAILED', read);
        return retryLater(err);
    }
    logger.info('pm comment email posted', { component: 'pm-comment-email', inboundId: row.id });
    return 'POSTED';
}

// ─── The sweep and the purge ──────────────────────────────────────────────

/** Queue again the pending replies of one workspace whose job was lost, or that waited while the module could only be read (no live lease, older than 15 minutes). */
export async function sweepCommentEmails(ctx: RequestContext, now: Date = new Date()): Promise<{ requeued: number }> {
    const stale = await runInPmContext(ctx, (db) => CommentEmailRepository.stalePending(db, ctx, new Date(now.getTime() - COMMENT_EMAIL_STALE_MS), now));
    for (const r of stale) {
        // guardrail-allow: n+1 — one queue write per stale reply, bounded by COMMENT_EMAIL_SWEEP_TAKE.
        await enqueue('pm-comment-email-fetch', { tenantId: ctx.tenantId, inboundId: r.id }, { jobId: commentEmailJobId(r.id, r.attempts) });
    }
    return { requeued: stale.length };
}

/** At most this many pages of each kind per workspace per run: the next night continues. */
const PURGE_MAX_PAGES = 20;

/** Remove one workspace's replies past retention and its expired addresses; one counts-only entry when anything went. */
export async function purgeCommentEmails(ctx: RequestContext, now: Date = new Date()): Promise<{ replies: number; addresses: number }> {
    const before = new Date(now.getTime() - COMMENT_EMAIL_RETENTION_DAYS * DAY);
    const inPages = async (removePage: () => Promise<number>): Promise<number> => {
        let removed = 0;
        for (let page = 0; page < PURGE_MAX_PAGES; page++) {
            // guardrail-allow: n+1 — one transaction per bounded page, so a backlog commits as it goes.
            const n = await removePage();
            removed += n;
            if (n === 0) break;
        }
        return removed;
    };
    const replies = await inPages(() => runInPmContext(ctx, (db) => CommentEmailRepository.purgeInbound(db, ctx, before)));
    const addresses = await inPages(() => runInPmContext(ctx, (db) => CommentEmailRepository.purgeExpiredAddresses(db, ctx, now)));
    if (replies + addresses > 0) {
        await runInPmContext(ctx, (db) =>
            logEvent(db, ctx, {
                action: 'EMAIL_COMMENTS_PURGED',
                entityType: 'InboundCommentEmail',
                entityId: ctx.tenantId,
                details: `Purged ${replies} received repl(ies) and ${addresses} expired comment address(es)`,
                detailsJson: { category: 'data_lifecycle', operation: 'purged', recordCount: replies + addresses, model: 'InboundCommentEmail', reason: 'retention' },
                metadata: { replies, addresses },
            }),
        );
    }
    return { replies, addresses };
}
