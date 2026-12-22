/**
 * Replying from CRM's inbox (Inflect Business P08.2): a reviewed outbox.
 *
 * A member working a conversation (its assignee) or a sales manager writes a
 * reply (`queueCrmMailReply`). It is stored QUEUED, with the module event
 * that asks for it to be sent, in one transaction; nothing leaves CRM then.
 * The recipient is the sender of the conversation's latest inbound message,
 * never an address the caller names, and an address whose latest consent
 * fact withdraws it from replies (`mail_reply`) or from every purpose is
 * refused, whatever else CRM holds about it.
 *
 * The `crm-mail-reply-send` job (`applyCrmMailReplySend`) asks everything
 * again when it sends, under the connection's and the reply's locks: the
 * author is still an active member who sees the conversation and may reply on
 * it, the mailbox is live, not paused and still allowed to send, the text is
 * still kept, and the recipient is still not suppressed. A refusal settles
 * the reply FAILED (or SUPPRESSED) with its reason and sends nothing. Before
 * the provider is asked, the reply is moved to SENDING and committed, so an
 * attempt is on record before any request leaves.
 *
 * The provider's answer settles it once: SENT with the provider's id and an
 * OUTBOUND copy on the conversation; FAILED when the provider said it did
 * not send it (`SEND_FAILURES_NOT_SENT`); UNKNOWN for any other answer (no
 * answer in time, an answer out of shape, a throw). An UNKNOWN reply, or one
 * left SENDING past `CRM_MAIL_REPLY_SEND_GRACE_MS` by a job that died, is
 * never sent again on a guess: its author or a sales manager records what
 * happened (`resolveCrmMailReply`) after looking in the mailbox. The job, run
 * twice, finds the reply no longer QUEUED and leaves it.
 *
 * A sent reply's delivery is asked of the provider afterwards
 * (`checkCrmMailDeliveries`, after a send and after each synchronisation);
 * a bounce is recorded as FAILED delivery and audited. It is not a consent
 * withdrawal: only the person, or a member recording their words, withdraws.
 */
import type { Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import {
    appendModuleEvent,
    consumeModuleEventInTx,
    type ModuleEventJobPayload,
} from '@/app-layer/automation/module-outbox';
import { buildTenantSystemJobContext, resolveMemberContext } from '@/app-layer/context-system';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { sanitizePlainText } from '@/lib/security/sanitize';
import { emailForLookup } from '@/lib/crm/normalize';
import { consentEligibility } from '@/lib/crm/consent';
import {
    SEND_FAILURES_NOT_SENT,
    CHANNEL_DELIVERY_ASK_MAX,
    type ChannelFailure,
    type ChannelMailSent,
    type ChannelResult,
    type CrmChannelProviderName,
} from '@/lib/crm/channels/contract';
import { channelAdapterFor } from '@/lib/crm/channels/resolve';
import {
    assertCrm,
    assertMayChangeMailReply,
    assertMayReplyOnMailThread,
    holdsCrmKey,
    isRecordId,
    mayChangeMailReply,
    visibleMailThreadWhere,
} from './policy';
import { crmEmailHash, staleVersion } from './records';
import { readDecidingConsentFacts } from './consent';
import { CRM_COMMAND_KEY } from './deals';
import { sha256Of } from './invoice-intents';

/** The job that sends one queued reply, one outbox event per reply. */
export const CRM_MAIL_REPLY_SEND_JOB = 'crm-mail-reply-send';
/** The longest reply CRM keeps and sends. */
export const CRM_MAIL_REPLY_BODY_MAX = 20_000;
/** The longest subject a reply carries. */
export const CRM_MAIL_REPLY_SUBJECT_MAX = 500;
/** A reply SENDING for longer than this was left by a job that stopped: it reads UNKNOWN. */
export const CRM_MAIL_REPLY_SEND_GRACE_MS = 15 * 60_000;
/** The consent purpose a reply is sent under; withdrawing it (or every purpose) suppresses replies. */
export const CRM_MAIL_REPLY_PURPOSE = 'mail_reply';
/** Sent replies whose delivery is still asked about: settled within this window. */
export const CRM_MAIL_DELIVERY_WINDOW_MS = 7 * 24 * 60 * 60_000;
/** Sent replies asked about at once. */
export const CRM_MAIL_DELIVERY_ASK_PER_PASS = Math.min(50, CHANNEL_DELIVERY_ASK_MAX);
/** Replies shown with a conversation, newest last. */
export const CRM_MAIL_REPLIES_SHOWN = 50;

const PROVIDER_ID = /^[^\u0000-\u001f\u007f]{1,200}$/;

export type CrmMailReplyStatusName =
    | 'QUEUED'
    | 'SENDING'
    | 'SENT'
    | 'FAILED'
    | 'SUPPRESSED'
    | 'CANCELLED'
    | 'UNKNOWN'
    | 'RESOLVED_SENT'
    | 'RESOLVED_NOT_SENT';

/** Why a reply was refused at send, failed, or is unknown; the database holds the same list, and the inbox page a copy. */
export const CRM_MAIL_REPLY_OUTCOME_CODES = [
    'AUTHOR_NOT_ALLOWED',
    'CONNECTION_REVOKED',
    'CONNECTION_PAUSED',
    'SENDING_NOT_GRANTED',
    'PROVIDER_REFUSED',
    'GRANT_REVOKED',
    'PROVIDER_UNAVAILABLE',
    'RECIPIENT_SUPPRESSED',
    'TIMEOUT',
    'UNEXPECTED_ANSWER',
    'STALLED',
    'RESTORE_UNCERTAIN',
] as const;
export type CrmMailReplyOutcomeCode = (typeof CRM_MAIL_REPLY_OUTCOME_CODES)[number];

const replySelect = {
    id: true,
    connectionId: true,
    threadId: true,
    inReplyToMessageId: true,
    authorUserId: true,
    commandFingerprint: true,
    replyRecipient: true,
    replyRecipientHash: true,
    replySubject: true,
    replyBody: true,
    bodyRemovedAt: true,
    status: true,
    outcomeCode: true,
    sendingAt: true,
    settledAt: true,
    deliveryState: true,
    deliveryCheckedAt: true,
    cancelledByUserId: true,
    resolvedByUserId: true,
    resolvedAt: true,
    version: true,
    createdAt: true,
} satisfies Prisma.CrmMailReplySelect;

type ReplyRow = Prisma.CrmMailReplyGetPayload<{ select: typeof replySelect }>;

export interface CrmMailReplyView {
    id: string;
    threadId: string;
    /**
     * The status as it should be read: a reply left SENDING past the grace
     * reads UNKNOWN (`outcomeCode` STALLED), because nobody knows whether it
     * left.
     */
    status: CrmMailReplyStatusName;
    outcomeCode: CrmMailReplyOutcomeCode | null;
    recipient: string;
    subject: string;
    /** Null once the mailbox's content was turned off or its grant revoked. */
    body: string | null;
    bodyRemovedAt: Date | null;
    authorUserId: string;
    createdAt: Date;
    sendingAt: Date | null;
    settledAt: Date | null;
    deliveryState: 'PENDING' | 'DELIVERED' | 'FAILED' | null;
    deliveryCheckedAt: Date | null;
    cancelledByUserId: string | null;
    resolvedByUserId: string | null;
    resolvedAt: Date | null;
    version: number;
    can: { cancel: boolean; resolve: boolean };
}

/** Whether a SENDING reply was left by a job that stopped. */
function stalled(row: { status: string; sendingAt: Date | null }, now: Date): boolean {
    return row.status === 'SENDING' && row.sendingAt !== null && now.getTime() - row.sendingAt.getTime() > CRM_MAIL_REPLY_SEND_GRACE_MS;
}

/** The status and reason a reply should be read with (see `CrmMailReplyView.status`). */
export function shownReplyState(
    row: { status: string; outcomeCode: string | null; sendingAt: Date | null },
    now: Date,
): { status: CrmMailReplyStatusName; outcomeCode: CrmMailReplyOutcomeCode | null } {
    if (stalled(row, now)) return { status: 'UNKNOWN', outcomeCode: 'STALLED' };
    return { status: row.status as CrmMailReplyStatusName, outcomeCode: row.outcomeCode as CrmMailReplyOutcomeCode | null };
}

function toView(ctx: RequestContext, row: ReplyRow, now: Date): CrmMailReplyView {
    const shown = shownReplyState(row, now);
    const mine = mayChangeMailReply(ctx, row.authorUserId);
    return {
        id: row.id,
        threadId: row.threadId,
        status: shown.status,
        outcomeCode: shown.outcomeCode,
        recipient: row.replyRecipient,
        subject: row.replySubject,
        body: row.replyBody,
        bodyRemovedAt: row.bodyRemovedAt,
        authorUserId: row.authorUserId,
        createdAt: row.createdAt,
        sendingAt: row.sendingAt,
        settledAt: row.settledAt,
        deliveryState: row.deliveryState,
        deliveryCheckedAt: row.deliveryCheckedAt,
        cancelledByUserId: row.cancelledByUserId,
        resolvedByUserId: row.resolvedByUserId,
        resolvedAt: row.resolvedAt,
        version: row.version,
        can: { cancel: mine && row.status === 'QUEUED', resolve: mine && shown.status === 'UNKNOWN' },
    };
}

/**
 * The replies on a conversation the caller already reads, newest last (at
 * most `CRM_MAIL_REPLIES_SHOWN`), for the conversation's detail.
 */
export async function listCrmMailRepliesInTx(
    db: PrismaTx,
    ctx: RequestContext,
    threadId: string,
): Promise<{ replies: CrmMailReplyView[]; truncated: boolean }> {
    const rows = await db.crmMailReply.findMany({
        where: { tenantId: ctx.tenantId, threadId },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: CRM_MAIL_REPLIES_SHOWN + 1,
        select: replySelect,
    });
    const now = new Date();
    return {
        replies: rows.slice(0, CRM_MAIL_REPLIES_SHOWN).reverse().map((r) => toView(ctx, r, now)),
        truncated: rows.length > CRM_MAIL_REPLIES_SHOWN,
    };
}

/** The subject of a reply: `Re: ` once, before the conversation's subject. */
export function replySubjectFor(threadSubject: string | null): string {
    const base = (threadSubject ?? '').replace(/^(\s*(re|aw|fwd?|отн)\s*:\s*)+/i, '').trim();
    return (base === '' ? 'Re:' : `Re: ${base}`).slice(0, CRM_MAIL_REPLY_SUBJECT_MAX);
}

/** Whether an address's latest consent fact withdraws it from replies. */
async function recipientSuppressed(db: PrismaTx, tenantId: string, recipientHash: string): Promise<boolean> {
    const facts = await readDecidingConsentFacts(db, tenantId, 'EMAIL', recipientHash, CRM_MAIL_REPLY_PURPOSE);
    const decided = consentEligibility(facts, CRM_MAIL_REPLY_PURPOSE);
    return decided.reason === 'WITHDRAWN_FOR_PURPOSE' || decided.reason === 'WITHDRAWN_FROM_EVERY_PURPOSE';
}

async function lockConnection(db: PrismaTx, tenantId: string, connectionId: string): Promise<void> {
    await db.$queryRawUnsafe(
        'SELECT "id" FROM "CrmChannelConnection" WHERE "tenantId" = $1 AND "id" = $2 FOR UPDATE',
        tenantId,
        connectionId,
    );
}

async function lockReply(db: PrismaTx, tenantId: string, replyId: string): Promise<void> {
    await db.$queryRawUnsafe('SELECT "id" FROM "CrmMailReply" WHERE "tenantId" = $1 AND "id" = $2 FOR UPDATE', tenantId, replyId);
}

const THREAD_NOT_FOUND = () => notFound('Conversation not found.', { reason: 'CRM_MAIL_THREAD_NOT_FOUND' });
const REPLY_NOT_FOUND = () => notFound('Reply not found.', { reason: 'CRM_MAIL_REPLY_NOT_FOUND' });

function versionField(value: unknown): number {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
        throw badRequest('Name the version you read.', { reason: 'CRM_VERSION_INVALID', field: 'expectedVersion' });
    }
    return value;
}

export interface CrmMailReplyResult {
    reply: CrmMailReplyView;
    replayed: boolean;
}

/**
 * Queue a reply on a conversation the caller sees and works, as described
 * above. The same command id with the same text, by the same person, answers
 * the first reply; anything else under it is refused.
 */
export async function queueCrmMailReply(
    ctx: RequestContext,
    threadId: string,
    input: { body: unknown; commandId: unknown },
): Promise<CrmMailReplyResult> {
    await assertCrm(ctx, 'view', 'CrmMailThread', isRecordId(threadId) ? threadId : '-');
    if (typeof input.commandId !== 'string' || !CRM_COMMAND_KEY.test(input.commandId)) {
        throw badRequest('A command key is 8 to 200 letters, digits or . _ : -', { reason: 'CRM_COMMAND_ID_INVALID', field: 'commandId' });
    }
    const commandId = input.commandId;
    const text = typeof input.body === 'string' ? sanitizePlainText(input.body).trim() : '';
    if (text === '') throw badRequest('Write the reply.', { reason: 'CRM_FIELD_REQUIRED', field: 'body' });
    if (text.length > CRM_MAIL_REPLY_BODY_MAX) {
        throw badRequest('A reply is at most 20,000 characters.', { reason: 'CRM_FIELD_TOO_LONG', field: 'body' });
    }
    if (!isRecordId(threadId)) throw THREAD_NOT_FOUND();
    const fingerprint = sha256Of({ scope: 'crm-mail-reply', userId: ctx.userId ?? null, threadId, body: text });

    return runInTenantContext(ctx, async (db) => {
        await db.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', `crm-mail-reply:${ctx.tenantId}:${commandId}`);
        const thread = await db.crmMailThread.findFirst({
            where: { tenantId: ctx.tenantId, id: threadId, ...visibleMailThreadWhere(ctx) },
            select: {
                id: true,
                connectionId: true,
                threadSubject: true,
                status: true,
                assigneeUserId: true,
                connection: { select: { revokedAt: true, syncPausedAt: true, replyEnabledAt: true } },
            },
        });
        if (!thread) throw THREAD_NOT_FOUND();

        const prior = await db.crmMailReply.findFirst({ where: { tenantId: ctx.tenantId, commandId }, select: replySelect });
        if (prior) {
            if (prior.authorUserId === ctx.userId && prior.threadId === threadId && prior.commandFingerprint === fingerprint) {
                return { reply: toView(ctx, prior, new Date()), replayed: true };
            }
            throw new ConflictError('That command id was already used for another reply.', { reason: 'CRM_MAIL_REPLY_COMMAND_REUSED' });
        }

        await assertMayReplyOnMailThread(ctx, thread.id, thread.assigneeUserId);
        if (thread.status !== 'OPEN') {
            throw new ConflictError('Reopen the conversation to reply on it.', { reason: 'CRM_MAIL_THREAD_CLOSED' });
        }
        if (thread.connection.revokedAt) {
            throw new ConflictError('This connection was revoked.', { reason: 'CRM_CHANNEL_CONNECTION_REVOKED' });
        }
        if (thread.connection.syncPausedAt) {
            throw new ConflictError('Synchronisation of this mailbox is paused.', { reason: 'CRM_CHANNEL_SYNC_PAUSED' });
        }
        if (!thread.connection.replyEnabledAt) {
            throw new ConflictError('Replies are not switched on for this mailbox.', { reason: 'CRM_MAIL_REPLY_NOT_ENABLED' });
        }

        const answered = await db.crmMailMessage.findFirst({
            where: { tenantId: ctx.tenantId, threadId, direction: 'INBOUND' },
            orderBy: [{ sentAt: 'desc' }, { id: 'desc' }],
            select: { id: true, senderAddress: true },
        });
        const recipient = answered ? emailForLookup(answered.senderAddress) : null;
        const recipientHash = recipient ? crmEmailHash(recipient) : null;
        if (!answered || !recipient || !recipientHash) {
            throw new ConflictError('This conversation has no message from a customer to answer.', {
                reason: 'CRM_MAIL_REPLY_NO_RECIPIENT',
            });
        }
        if (await recipientSuppressed(db, ctx.tenantId, recipientHash)) {
            throw new ConflictError('This address asked not to be written to.', { reason: 'CRM_MAIL_RECIPIENT_SUPPRESSED' });
        }

        const created = await db.crmMailReply.create({
            data: {
                tenantId: ctx.tenantId,
                connectionId: thread.connectionId,
                threadId,
                inReplyToMessageId: answered.id,
                authorUserId: ctx.userId as string,
                commandId,
                commandFingerprint: fingerprint,
                replyRecipient: recipient,
                replyRecipientHash: recipientHash,
                replySubject: replySubjectFor(thread.threadSubject),
                replyBody: text,
            },
            select: replySelect,
        });
        await appendModuleEvent(db, ctx, {
            owner: 'CRM',
            jobName: CRM_MAIL_REPLY_SEND_JOB,
            entityType: 'CrmMailReply',
            entityId: created.id,
        });
        await logEvent(db, ctx, {
            action: 'CRM_MAIL_REPLY_QUEUED',
            entityType: 'CrmMailReply',
            entityId: created.id,
            details: 'Inbox reply queued',
            detailsJson: { category: 'custom', event: 'crm_mail_reply_queued', threadId, connectionId: thread.connectionId },
        });
        return { reply: toView(ctx, created, new Date()), replayed: false };
    });
}

/** A reply the caller may act on: on a conversation they see. Locked for the caller's transaction. */
async function readReplyForChange(db: PrismaTx, ctx: RequestContext, replyId: string): Promise<ReplyRow> {
    if (!isRecordId(replyId)) throw REPLY_NOT_FOUND();
    await lockReply(db, ctx.tenantId, replyId);
    const row = await db.crmMailReply.findFirst({
        where: { tenantId: ctx.tenantId, id: replyId, thread: visibleMailThreadWhere(ctx) },
        select: replySelect,
    });
    if (!row) throw REPLY_NOT_FOUND();
    return row;
}

const notQueued = () =>
    new ConflictError('This reply is no longer waiting to be sent.', { reason: 'CRM_MAIL_REPLY_NOT_QUEUED' });

/** Cancel a reply still waiting to be sent; its author or a sales manager. */
export async function cancelCrmMailReply(
    ctx: RequestContext,
    replyId: string,
    input: { expectedVersion: unknown },
): Promise<CrmMailReplyResult> {
    await assertCrm(ctx, 'view', 'CrmMailReply', isRecordId(replyId) ? replyId : '-');
    const version = versionField(input.expectedVersion);
    return runInTenantContext(ctx, async (db) => {
        const row = await readReplyForChange(db, ctx, replyId);
        await assertMayChangeMailReply(ctx, row.id, row.authorUserId);
        if (row.status === 'CANCELLED') return { reply: toView(ctx, row, new Date()), replayed: true };
        if (row.status !== 'QUEUED') throw notQueued();
        if (row.version !== version) throw staleVersion('CrmMailReply', row.version);
        const after = await db.crmMailReply.update({
            where: { id: row.id },
            data: {
                status: 'CANCELLED',
                cancelledByUserId: ctx.userId as string,
                settledAt: new Date(),
                version: { increment: 1 },
            },
            select: replySelect,
        });
        await logEvent(db, ctx, {
            action: 'CRM_MAIL_REPLY_CANCELLED',
            entityType: 'CrmMailReply',
            entityId: row.id,
            details: 'Inbox reply cancelled before it was sent',
            detailsJson: { category: 'custom', event: 'crm_mail_reply_cancelled', threadId: row.threadId },
        });
        return { reply: toView(ctx, after, new Date()), replayed: false };
    });
}

/**
 * Record what happened to a reply whose outcome is unknown (UNKNOWN, or left
 * SENDING past the grace): sent or not sent, as its author or a sales
 * manager found in the mailbox. Nothing is sent.
 */
export async function resolveCrmMailReply(
    ctx: RequestContext,
    replyId: string,
    input: { expectedVersion: unknown; outcome: unknown },
): Promise<CrmMailReplyResult> {
    await assertCrm(ctx, 'view', 'CrmMailReply', isRecordId(replyId) ? replyId : '-');
    const version = versionField(input.expectedVersion);
    if (input.outcome !== 'SENT' && input.outcome !== 'NOT_SENT') {
        throw badRequest('Say whether the reply was sent.', { reason: 'CRM_FIELD_INVALID', field: 'outcome' });
    }
    const target = input.outcome === 'SENT' ? 'RESOLVED_SENT' : 'RESOLVED_NOT_SENT';
    return runInTenantContext(ctx, async (db) => {
        const row = await readReplyForChange(db, ctx, replyId);
        await assertMayChangeMailReply(ctx, row.id, row.authorUserId);
        const now = new Date();
        if (row.status === target) return { reply: toView(ctx, row, now), replayed: true };
        const wasStalled = stalled(row, now);
        if (row.status !== 'UNKNOWN' && !wasStalled) {
            throw new ConflictError('This reply has no unknown outcome to resolve.', { reason: 'CRM_MAIL_REPLY_NOT_UNKNOWN' });
        }
        if (row.version !== version) throw staleVersion('CrmMailReply', row.version);
        if (wasStalled) {
            // The job that claimed it stopped: on record as UNKNOWN first, so
            // the resolution keeps why it was unknown.
            await db.crmMailReply.update({
                where: { id: row.id },
                data: { status: 'UNKNOWN', outcomeCode: 'STALLED', settledAt: now, version: { increment: 1 } },
            });
        }
        const after = await db.crmMailReply.update({
            where: { id: row.id },
            data: { status: target, resolvedAt: now, resolvedByUserId: ctx.userId as string, version: { increment: 1 } },
            select: replySelect,
        });
        await logEvent(db, ctx, {
            action: 'CRM_MAIL_REPLY_RESOLVED',
            entityType: 'CrmMailReply',
            entityId: row.id,
            details: 'Unknown outcome of an inbox reply recorded',
            detailsJson: {
                category: 'custom',
                event: 'crm_mail_reply_resolved',
                threadId: row.threadId,
                outcome: input.outcome,
                unknownBecause: wasStalled ? 'STALLED' : row.outcomeCode,
            },
        });
        return { reply: toView(ctx, after, now), replayed: false };
    });
}

// ─── Sending ────────────────────────────────────────────────────────────────

export type CrmMailReplySendOutcome =
    | 'SENT'
    /** The provider said it did not send it. */
    | 'FAILED'
    /** Refused when the job asked again (the author, the mailbox, the text); settled FAILED with the reason. */
    | 'REFUSED'
    /** The recipient asked not to be written to since the reply was written. */
    | 'SUPPRESSED'
    | 'UNKNOWN'
    /** Cancelled, settled, or claimed by an earlier run: left as it is. */
    | 'NOT_QUEUED'
    /** A person recorded the outcome while the provider was asked; the answer is audited, not applied. */
    | 'OVERTAKEN'
    | 'NOT_FOUND'
    | 'NOT_A_REPLY'
    | 'ALREADY_CONSUMED';

async function logSettled(
    db: PrismaTx,
    ctx: RequestContext,
    row: { id: string; threadId: string },
    details: { status: string; outcomeCode: string | null; applied: boolean },
): Promise<void> {
    await logEvent(db, ctx, {
        action: 'CRM_MAIL_REPLY_SETTLED',
        entityType: 'CrmMailReply',
        entityId: row.id,
        details: 'Inbox reply settled',
        detailsJson: { category: 'custom', event: 'crm_mail_reply_settled', threadId: row.threadId, ...details },
    });
}

/** Why the author may no longer send the reply, asked as the author: null when they may. */
async function authorRefusal(
    db: PrismaTx,
    tenantId: string,
    row: { authorUserId: string; threadId: string },
): Promise<'AUTHOR_NOT_ALLOWED' | null> {
    const author = await resolveMemberContext({ tenantId, userId: row.authorUserId, job: CRM_MAIL_REPLY_SEND_JOB, discriminator: row.threadId });
    if (!author || !holdsCrmKey(author, 'view')) return 'AUTHOR_NOT_ALLOWED';
    const thread = await db.crmMailThread.findFirst({
        where: { tenantId, id: row.threadId, ...visibleMailThreadWhere(author) },
        select: { assigneeUserId: true },
    });
    if (!thread) return 'AUTHOR_NOT_ALLOWED';
    if (thread.assigneeUserId !== row.authorUserId && !holdsCrmKey(author, 'team_manage')) return 'AUTHOR_NOT_ALLOWED';
    return null;
}

type Claim =
    | { kind: 'done'; outcome: CrmMailReplySendOutcome }
    | {
          kind: 'send';
          token: string;
          provider: CrmChannelProviderName;
          request: {
              providerThreadId: string;
              inReplyToProviderMessageId: string;
              recipient: string;
              subject: string;
              body: string;
          };
      };

/** Re-check everything under the locks, then refuse it or claim it as SENDING. */
async function claimForSending(ctx: RequestContext, payload: ModuleEventJobPayload, replyId: string): Promise<Claim> {
    return runInTenantContext(ctx, async (db) => {
        const peek = await db.crmMailReply.findFirst({ where: { tenantId: ctx.tenantId, id: replyId }, select: { connectionId: true } });
        if (!peek) {
            await consumeModuleEventInTx(db, ctx, payload.outboxEventId);
            return { kind: 'done', outcome: 'NOT_FOUND' };
        }
        await lockConnection(db, ctx.tenantId, peek.connectionId);
        await lockReply(db, ctx.tenantId, replyId);
        const row = await db.crmMailReply.findFirst({
            where: { tenantId: ctx.tenantId, id: replyId },
            select: {
                ...replySelect,
                thread: { select: { providerThreadId: true } },
                inReplyTo: { select: { providerMessageId: true } },
            },
        });
        if (!row || row.status !== 'QUEUED') {
            await consumeModuleEventInTx(db, ctx, payload.outboxEventId);
            return { kind: 'done', outcome: 'NOT_QUEUED' };
        }
        const connection = await db.crmChannelConnection.findFirst({
            where: { tenantId: ctx.tenantId, id: row.connectionId },
            select: { provider: true, grantToken: true, revokedAt: true, syncPausedAt: true, replyEnabledAt: true },
        });
        let refusal: CrmMailReplyOutcomeCode | null = await authorRefusal(db, ctx.tenantId, row);
        if (!refusal && (!connection || connection.revokedAt || !connection.grantToken)) refusal = 'CONNECTION_REVOKED';
        if (!refusal && connection?.syncPausedAt) refusal = 'CONNECTION_PAUSED';
        if (!refusal && (!connection?.replyEnabledAt || row.replyBody === null)) refusal = 'SENDING_NOT_GRANTED';
        if (!refusal && (await recipientSuppressed(db, ctx.tenantId, row.replyRecipientHash))) refusal = 'RECIPIENT_SUPPRESSED';

        if (refusal) {
            const status = refusal === 'RECIPIENT_SUPPRESSED' ? 'SUPPRESSED' : 'FAILED';
            await db.crmMailReply.update({
                where: { id: row.id },
                data: { status, outcomeCode: refusal, settledAt: new Date(), version: { increment: 1 } },
            });
            await consumeModuleEventInTx(db, ctx, payload.outboxEventId);
            await logSettled(db, ctx, row, { status, outcomeCode: refusal, applied: true });
            return { kind: 'done', outcome: status === 'SUPPRESSED' ? 'SUPPRESSED' : 'REFUSED' };
        }

        await db.crmMailReply.update({
            where: { id: row.id },
            data: { status: 'SENDING', sendingAt: new Date(), version: { increment: 1 } },
        });
        return {
            kind: 'send',
            token: connection?.grantToken as string,
            provider: connection?.provider as CrmChannelProviderName,
            request: {
                providerThreadId: row.thread.providerThreadId,
                inReplyToProviderMessageId: row.inReplyTo.providerMessageId,
                recipient: row.replyRecipient,
                subject: row.replySubject,
                body: row.replyBody as string,
            },
        };
    });
}

/** How a provider's answer settles a reply. */
export function settlementOf(
    answer: ChannelResult<ChannelMailSent>,
): { status: 'SENT'; sent: ChannelMailSent } | { status: 'FAILED' | 'UNKNOWN'; outcomeCode: CrmMailReplyOutcomeCode } {
    if (answer.ok) {
        const v = answer.value as Partial<ChannelMailSent> | null;
        const sentAt = v?.sentAt;
        if (v && typeof v.providerMessageId === 'string' && PROVIDER_ID.test(v.providerMessageId) && sentAt instanceof Date && !Number.isNaN(sentAt.getTime())) {
            return { status: 'SENT', sent: { providerMessageId: v.providerMessageId, sentAt } };
        }
        return { status: 'UNKNOWN', outcomeCode: 'UNEXPECTED_ANSWER' };
    }
    const failure: ChannelFailure = answer.failure;
    if (SEND_FAILURES_NOT_SENT.includes(failure)) {
        const code: CrmMailReplyOutcomeCode =
            failure === 'REFUSED' ? 'PROVIDER_REFUSED' : failure === 'GRANT_REVOKED' ? 'GRANT_REVOKED' : 'PROVIDER_UNAVAILABLE';
        return { status: 'FAILED', outcomeCode: code };
    }
    return { status: 'UNKNOWN', outcomeCode: failure === 'TIMEOUT' ? 'TIMEOUT' : 'UNEXPECTED_ANSWER' };
}

/** Write what the provider answered, once; a reply a person already settled keeps that. */
async function settleSending(
    ctx: RequestContext,
    payload: ModuleEventJobPayload,
    replyId: string,
    answer: ChannelResult<ChannelMailSent>,
): Promise<CrmMailReplySendOutcome> {
    const settled = settlementOf(answer);
    return runInTenantContext(ctx, async (db) => {
        const peek = await db.crmMailReply.findFirst({ where: { tenantId: ctx.tenantId, id: replyId }, select: { connectionId: true } });
        if (!peek) return 'NOT_FOUND';
        await lockConnection(db, ctx.tenantId, peek.connectionId);
        await lockReply(db, ctx.tenantId, replyId);
        const row = await db.crmMailReply.findFirst({ where: { tenantId: ctx.tenantId, id: replyId }, select: replySelect });
        if (!row) return 'NOT_FOUND';
        if (row.status !== 'SENDING') {
            // A person recorded what happened first; the provider's answer is
            // kept in the trail for them, and changes nothing.
            await consumeModuleEventInTx(db, ctx, payload.outboxEventId);
            await logSettled(db, ctx, row, {
                status: settled.status,
                outcomeCode: settled.status === 'SENT' ? null : settled.outcomeCode,
                applied: false,
            });
            return 'OVERTAKEN';
        }
        const now = new Date();
        let status: 'SENT' | 'FAILED' | 'UNKNOWN' = settled.status;
        let outcomeCode: CrmMailReplyOutcomeCode | null = settled.status === 'SENT' ? null : settled.outcomeCode;
        if (settled.status === 'SENT') {
            const copy = await recordOutboundCopy(db, ctx, row, settled.sent);
            if (copy === null) {
                status = 'UNKNOWN';
                outcomeCode = 'UNEXPECTED_ANSWER';
            } else {
                await db.crmMailReply.update({
                    where: { id: row.id },
                    data: {
                        status: 'SENT',
                        providerMessageId: settled.sent.providerMessageId,
                        sentMessageId: copy,
                        deliveryState: 'PENDING',
                        settledAt: now,
                        version: { increment: 1 },
                    },
                });
            }
        }
        if (status !== 'SENT') {
            await db.crmMailReply.update({
                where: { id: row.id },
                data: { status, outcomeCode, settledAt: now, version: { increment: 1 } },
            });
        }
        await consumeModuleEventInTx(db, ctx, payload.outboxEventId);
        await logSettled(db, ctx, row, { status, outcomeCode, applied: true });
        return status;
    });
}

/**
 * The OUTBOUND copy of a sent reply on its conversation, once per provider
 * id; null when that id already names another conversation's message or an
 * inbound one, which leaves the outcome for a person.
 */
async function recordOutboundCopy(db: PrismaTx, ctx: RequestContext, row: ReplyRow, sent: ChannelMailSent): Promise<string | null> {
    const existing = await db.crmMailMessage.findFirst({
        where: { tenantId: ctx.tenantId, connectionId: row.connectionId, providerMessageId: sent.providerMessageId },
        select: { id: true, threadId: true, direction: true },
    });
    if (existing) return existing.threadId === row.threadId && existing.direction === 'OUTBOUND' ? existing.id : null;
    const connection = await db.crmChannelConnection.findFirst({
        where: { tenantId: ctx.tenantId, id: row.connectionId },
        select: { channelAddress: true, contentEnabledAt: true, revokedAt: true },
    });
    const own = connection?.channelAddress ?? '';
    const keepBody = connection !== null && connection.revokedAt === null && connection.contentEnabledAt !== null;
    const created = await db.crmMailMessage.create({
        data: {
            tenantId: ctx.tenantId,
            connectionId: row.connectionId,
            threadId: row.threadId,
            providerMessageId: sent.providerMessageId,
            direction: 'OUTBOUND',
            senderAddress: own,
            senderHash: crmEmailHash(own),
            recipientAddresses: JSON.stringify([row.replyRecipient]),
            messageSubject: row.replySubject,
            messageBody: keepBody ? row.replyBody : null,
            sentAt: sent.sentAt,
        },
        select: { id: true },
    });
    const thread = await db.crmMailThread.findFirst({
        where: { tenantId: ctx.tenantId, id: row.threadId },
        select: { lastMessageAt: true },
    });
    await db.crmMailThread.updateMany({
        where: { tenantId: ctx.tenantId, id: row.threadId },
        data: {
            messageCount: { increment: 1 },
            ...(thread && sent.sentAt > thread.lastMessageAt ? { lastMessageAt: sent.sentAt } : {}),
            version: { increment: 1 },
        },
    });
    return created.id;
}

/**
 * Send one queued reply, as one published `crm-mail-reply-send` event asks
 * (see the file's description). Runs as the workspace's system principal and
 * asks the author's standing as the author. An event already applied, and a
 * reply no longer QUEUED, send nothing.
 */
export async function applyCrmMailReplySend(payload: ModuleEventJobPayload): Promise<CrmMailReplySendOutcome> {
    const ctx = await buildTenantSystemJobContext({
        tenantId: payload.tenantId,
        job: CRM_MAIL_REPLY_SEND_JOB,
        discriminator: payload.outboxEventId,
    });
    const event = await runInTenantContext(ctx, (db) =>
        db.moduleOutboxEvent.findFirst({ where: { id: payload.outboxEventId, tenantId: ctx.tenantId }, select: { consumedAt: true } }),
    );
    if (!event || event.consumedAt) return 'ALREADY_CONSUMED';
    if (payload.entityType !== 'CrmMailReply' || !isRecordId(payload.entityId)) {
        await runInTenantContext(ctx, (db) => consumeModuleEventInTx(db, ctx, payload.outboxEventId));
        return 'NOT_A_REPLY';
    }
    const replyId = payload.entityId;

    const claim = await claimForSending(ctx, payload, replyId);
    if (claim.kind === 'done') return claim.outcome;

    // The attempt is on record (SENDING, committed) before the request leaves.
    let answer: ChannelResult<ChannelMailSent>;
    try {
        answer = await channelAdapterFor({ provider: claim.provider }).sendMail(claim.token, claim.request);
    } catch {
        answer = { ok: false, failure: 'UNEXPECTED_SHAPE' };
    }
    const outcome = await settleSending(ctx, payload, replyId, answer);
    if (outcome === 'SENT') {
        const connectionId = await runInTenantContext(ctx, (db) =>
            db.crmMailReply.findFirst({ where: { tenantId: ctx.tenantId, id: replyId }, select: { connectionId: true } }),
        );
        // A delivery question that fails is asked again after the next synchronisation.
        if (connectionId) await checkCrmMailDeliveries(ctx, connectionId.connectionId).catch(() => undefined);
    }
    return outcome;
}

// ─── Delivery ───────────────────────────────────────────────────────────────

export interface CrmMailDeliveryCheck {
    asked: number;
    delivered: number;
    failed: number;
}

/**
 * Ask the provider how far a mailbox's sent replies have got (those settled
 * in the last seven days and still pending), and record what it reports. A
 * delivery moves once from PENDING; a bounce is audited. Run as the
 * workspace's system principal, after a send and after a synchronisation.
 */
export async function checkCrmMailDeliveries(ctx: RequestContext, connectionId: string): Promise<CrmMailDeliveryCheck> {
    const none: CrmMailDeliveryCheck = { asked: 0, delivered: 0, failed: 0 };
    const start = await runInTenantContext(ctx, async (db) => {
        const pending = await db.crmMailReply.findMany({
            where: {
                tenantId: ctx.tenantId,
                connectionId,
                status: 'SENT',
                deliveryState: 'PENDING',
                settledAt: { gte: new Date(Date.now() - CRM_MAIL_DELIVERY_WINDOW_MS) },
            },
            orderBy: [{ settledAt: 'asc' }, { id: 'asc' }],
            take: CRM_MAIL_DELIVERY_ASK_PER_PASS,
            select: { id: true, threadId: true, providerMessageId: true },
        });
        if (pending.length === 0) return null;
        const connection = await db.crmChannelConnection.findFirst({
            where: { tenantId: ctx.tenantId, id: connectionId },
            select: { provider: true, grantToken: true, revokedAt: true },
        });
        if (!connection || connection.revokedAt || !connection.grantToken) return null;
        return { pending, token: connection.grantToken, provider: connection.provider };
    });
    if (!start) return none;

    const ids = start.pending.map((p) => p.providerMessageId as string);
    let answer;
    try {
        answer = await channelAdapterFor({ provider: start.provider }).mailDelivery(start.token, ids);
    } catch {
        return { ...none, asked: ids.length };
    }
    if (!answer.ok || !Array.isArray(answer.value)) return { ...none, asked: ids.length };
    const byProviderId = new Map(start.pending.map((p) => [p.providerMessageId as string, p]));
    const groups: Record<'PENDING' | 'DELIVERED' | 'FAILED', string[]> = { PENDING: [], DELIVERED: [], FAILED: [] };
    for (const d of answer.value) {
        const row = d && typeof d.providerMessageId === 'string' ? byProviderId.get(d.providerMessageId) : undefined;
        if (!row || !(d.state in groups)) continue;
        groups[d.state].push(row.id);
        byProviderId.delete(d.providerMessageId);
    }
    return runInTenantContext(ctx, async (db) => {
        const at = new Date();
        // Only a delivery still pending moves: a second check changes nothing.
        const answered = [...groups.PENDING, ...groups.DELIVERED, ...groups.FAILED];
        const still = answered.length === 0
            ? []
            : await db.crmMailReply.findMany({
                  where: { tenantId: ctx.tenantId, id: { in: answered }, status: 'SENT', deliveryState: 'PENDING' },
                  select: { id: true },
                  take: answered.length,
              });
        const pendingNow = new Set(still.map((s) => s.id));
        const moved = { DELIVERED: [] as string[], FAILED: [] as string[] };
        for (const state of ['PENDING', 'DELIVERED', 'FAILED'] as const) {
            const chosen = groups[state].filter((id) => pendingNow.has(id));
            if (chosen.length === 0) continue;
            await db.crmMailReply.updateMany({
                where: { tenantId: ctx.tenantId, id: { in: chosen }, deliveryState: 'PENDING' },
                data: { deliveryState: state, deliveryCheckedAt: at },
            });
            if (state !== 'PENDING') moved[state] = chosen;
        }
        const threadOf = new Map(start.pending.map((p) => [p.id, p.threadId]));
        for (const id of moved.FAILED) {
            await logEvent(db, ctx, {
                action: 'CRM_MAIL_REPLY_DELIVERY_FAILED',
                entityType: 'CrmMailReply',
                entityId: id,
                details: 'Inbox reply was not delivered',
                detailsJson: { category: 'custom', event: 'crm_mail_reply_delivery_failed', threadId: threadOf.get(id) ?? null },
            });
        }
        return { asked: ids.length, delivered: moved.DELIVERED.length, failed: moved.FAILED.length };
    });
}
