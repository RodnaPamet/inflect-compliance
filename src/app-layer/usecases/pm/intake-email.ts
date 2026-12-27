/**
 * The PM module's inbound email intake (Islestone module A9c; Islestone's
 * `usecases/intake-email.ts`, sub-phase 2.6c, same licensor; its owner
 * decisions 87, 98, 99 and 120 to 123).
 *
 * Two halves, because Resend's `email.received` webhook carries metadata only
 * (decision 122):
 *
 * 1. `receiveInboundEmailEvent`: the webhook, after its route verified the
 *    Svix signature and capped the body. It finds the project's address
 *    (`<token>@<domain>`, or a reply address `<token>+r<replyToken>@…`) under
 *    `runWithoutRls({ reason: 'webhook-ingest' })`, this surface's one read
 *    before a workspace is known. An unknown or closed address, an archived
 *    or deleted project, a deleted workspace, one without the module now, or
 *    inbound email closed on the deployment stores nothing and answers the same
 *    200. Then, in the workspace's context as its system user: a repeat delivery (`svix-id`) or a repeat email (`email_id`) is a
 *    no-op (one still pending is enqueued again, so a lost enqueue heals on
 *    the provider's retry); the per-address and per-sender throttles and the
 *    blocked senders record a DROPPED row (counted, never fetched); anything
 *    else records a PENDING row and enqueues `pm-intake-email-fetch`. Nothing
 *    is fetched inline. While the module may only be read (a plan that lapsed,
 *    8.1b), the row is recorded and nothing else happens: an email is not lost
 *    to that, and nobody is told. The provider keeps the email itself, for as
 *    long as the row is kept.
 * 2. `processInboundEmail`: the job. It claims the row, retrieves the email
 *    from Resend's API, downloads the raw `.eml` from its signed URL (pinned
 *    hosts, `safeFetch`, a capped read), parses it, and makes the request or
 *    the follow-up in one transaction. Idempotent: a settled row is skipped,
 *    a message already stored (by its Message-ID's hash) is not stored twice.
 *    `askWaitingInboundEmails`, run nightly with the other intake jobs, asks
 *    again for what still waits: it came while the module could only be read, or
 *    its job was lost.
 *
 * Sender authentication (decision 123): only the configured mail server's
 * `Authentication-Results` is believed. VERIFIED is acknowledged
 * (`PM_INTAKE_RECEIVED_ACK`, which names the request's reply address), counts
 * as a confirmed address for later notices, and names the member whose
 * address it is, when they are active and hold a role in the module (decision
 * 99). Anything else is stored and never answered. Nothing is scored as spam:
 * that is a person's decision, with the blocked senders, so even FAILED is
 * left for triage. Auto-replies and bounces are dropped and never answered,
 * which also keeps another system's responder from looping with ours.
 *
 * Audit entries name ids, the channel, codes and counts; never an address,
 * name, subject or text.
 *
 * Not yet ported, each with its area: an email's files, only counted here in
 * `attachmentsDropped` (Islestone's 4.4d, with the files, A31). The
 * acknowledgement names its reply address in its text, and in its `Reply-To`.
 *
 * The same webhook takes a member's emailed reply to a comment (A38a): a
 * recipient that is a comment address goes to `./comment-email.ts`, while that
 * is open, whether or not intake is.
 */
import { z } from 'zod';

import { buildTenantSystemJobContext } from '@/app-layer/context-system';
import { logEvent } from '@/app-layer/events/audit';
import { enqueue } from '@/app-layer/jobs/queue';
import { enqueueEmail } from '@/app-layer/notifications/enqueue';
import { IntakeEmailRepository, type InboundRow } from '@/app-layer/repositories/pm/IntakeEmailRepository';
import { IntakeRepository } from '@/app-layer/repositories/pm/IntakeRepository';
import { PmMemberRepository } from '@/app-layer/repositories/pm/PmMemberRepository';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { runWithoutRls } from '@/lib/db/rls-middleware';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';
import { addressesIn, mailboxOf, mintReplyToken, parseCommentAddress, parseIntakeAddress, replyAddress, type IntakeAddress } from '@/lib/pm/intake/email/address';
import { NO_SUBJECT, type InboundContent } from '@/lib/pm/intake/email/content';
import { readInboundContent } from '@/lib/pm/intake/email/read-content';
import { ResendTerminalError } from '@/lib/pm/intake/email/resend-api';
import { isPmEmailCommentsOpen } from '@/lib/pm/comment-email/switch';
import { isPmInboundEmailOpen, pmIntakeEmailDomain } from '@/lib/pm/intake/email/switch';
import { intakeReference } from '@/lib/pm/intake/reference';
import { requesterAddressHash } from '@/lib/pm/intake/requester-address';
import { cleanRequesterName } from '@/lib/pm/intake/requester-name';
import { hashForLookup } from '@/lib/security/encryption';
import { readableModulesOf, readModuleAccess } from '@/lib/server/module-grants.server';

import { recordAutomationEvent } from './automation-events';
import { ringIntakeReceived } from './bells';
import { receiveCommentEmailEvent, type CommentEmailReceiveOutcome } from './comment-email';
import { cleanText, cleanTitle } from './intake-request';
import { inIntakeWriteQueue } from './intake-write-queue';
import { withPmRowsVisible } from './pm-rows-visible';

/** Per address: emails an hour and a day; per sender on an address: an hour (Islestone's `docs/porting/maps/2.6.md`). */
export const INBOUND_THROTTLE = { addressPerHour: 30, addressPerDay: 300, senderPerHour: 10 } as const;
/** The fetch job's attempts before a delivery is settled FAILED. */
export const INBOUND_MAX_ATTEMPTS = 5;

const HOUR = 60 * 60 * 1000;

// ─── The webhook ──────────────────────────────────────────────────────────

/**
 * Resend's `email.received` event, as far as intake reads it (field names from
 * Resend's documentation via search; re-check against resend.com before
 * go-live). Unknown fields are ignored; another event type is acknowledged and
 * ignored.
 */
const EventSchema = z
    .object({
        type: z.string(),
        data: z
            .object({
                email_id: z.string().min(1).max(200),
                from: z.string().max(2000).nullish(),
                to: z.union([z.array(z.string().max(2000)).max(100), z.string().max(20_000)]).nullish(),
                cc: z.union([z.array(z.string().max(2000)).max(100), z.string().max(20_000)]).nullish(),
            })
            .passthrough(),
    })
    .passthrough();

export type InboundOutcome =
    | 'IGNORED'
    | 'CLOSED'
    | 'UNKNOWN_ADDRESS'
    | 'DUPLICATE'
    | 'REQUEUED'
    | 'THROTTLED'
    | 'THROTTLED_SENDER'
    | 'BLOCKED'
    /** Recorded, and read once the module may be written again. */
    | 'WAITING'
    | 'QUEUED';

interface ResolvedAddress extends IntakeAddress {
    tenantId: string;
    tenantSlug: string;
    projectId: string;
    /** The workspace may only read the module now. */
    readsOnly: boolean;
}

function recipientsOf(data: { to?: string[] | string | null; cc?: string[] | string | null }): string[] {
    const list = (v: string[] | string | null | undefined) => (Array.isArray(v) ? v.flatMap(addressesIn) : v ? addressesIn(v) : []);
    return [...list(data.to), ...list(data.cc)];
}

const addressTenantSelect = { id: true, slug: true, organizationId: true, deletedAt: true } as const;

/** The first recipient that is an open intake address, or null (one indexed read, then the module grant of each match, at most a few). */
async function resolveAddress(recipients: readonly string[]): Promise<ResolvedAddress | null> {
    const domain = pmIntakeEmailDomain();
    const candidates = recipients
        .map((r) => parseIntakeAddress(r, domain))
        .filter((a): a is IntakeAddress => a !== null)
        .slice(0, 5);
    if (candidates.length === 0) return null;
    const rows = await runWithoutRls({ reason: 'webhook-ingest' }, (db) =>
        db.projectIntake.findMany({
            where: { emailToken: { in: candidates.map((c) => c.token) } },
            take: candidates.length,
            select: {
                emailToken: true,
                enabled: true,
                emailEnabled: true,
                tenantId: true,
                projectId: true,
                project: { select: { archivedAt: true, deletedAt: true } },
                tenant: { select: addressTenantSelect },
            },
        }),
    );
    for (const c of candidates) {
        const r = rows.find((x) => x.emailToken === c.token);
        if (!r || !r.enabled || !r.emailEnabled || r.project.archivedAt || r.project.deletedAt || r.tenant.deletedAt) continue;
        // guardrail-allow: n+1 — at most five addresses of one email, and the first open one ends the loop.
        const access = await readModuleAccess(r.tenant);
        if (!readableModulesOf(access).includes('PM')) continue;
        return { ...c, tenantId: r.tenantId, tenantSlug: r.tenant.slug, projectId: r.projectId, readsOnly: !access.full.includes('PM') };
    }
    return null;
}

function isUniqueViolation(err: unknown): boolean {
    return typeof err === 'object' && err !== null && (err as { code?: unknown }).code === 'P2002';
}

/** One job for a delivery, and one more for each night that asks for it again. */
function jobIdFor(inboundId: string, night?: number): string {
    return ['pm-intake-email-fetch', inboundId, night].filter((part) => part !== undefined).join('-');
}

/** Why a new delivery is recorded and not fetched, or null: the address's throttles, the sender's, then the blocks. */
async function dropReason(
    db: PrismaTx,
    ctx: RequestContext,
    projectId: string,
    senderAddressHash: string | null,
    now: number,
): Promise<Extract<InboundOutcome, 'THROTTLED' | 'THROTTLED_SENDER' | 'BLOCKED'> | null> {
    const hourAgo = new Date(now - HOUR);
    if (
        (await IntakeEmailRepository.countInboundSince(db, ctx, projectId, hourAgo)) >= INBOUND_THROTTLE.addressPerHour ||
        (await IntakeEmailRepository.countInboundSince(db, ctx, projectId, new Date(now - 24 * HOUR))) >= INBOUND_THROTTLE.addressPerDay
    ) {
        return 'THROTTLED';
    }
    if (!senderAddressHash) return null;
    if ((await IntakeEmailRepository.countInboundSince(db, ctx, projectId, hourAgo, senderAddressHash)) >= INBOUND_THROTTLE.senderPerHour) return 'THROTTLED_SENDER';
    return (await IntakeEmailRepository.isBlocked(db, ctx, projectId, senderAddressHash)) ? 'BLOCKED' : null;
}

/**
 * Take one verified webhook delivery. The answer to the provider is the same
 * 200 whatever the outcome; the outcome is for logs and tests.
 */
export async function receiveInboundEmailEvent(input: { svixId: string; payload: unknown }): Promise<InboundOutcome | CommentEmailReceiveOutcome> {
    if (!isPmInboundEmailOpen() && !isPmEmailCommentsOpen()) return 'CLOSED';
    const parsed = EventSchema.safeParse(input.payload);
    if (!parsed.success || parsed.data.type !== 'email.received') return 'IGNORED';
    const data = parsed.data.data;
    const recipients = recipientsOf(data);
    if (isPmEmailCommentsOpen()) {
        const domain = pmIntakeEmailDomain();
        const token = recipients.map((r) => parseCommentAddress(r, domain)).find((t) => t !== null);
        if (token) return receiveCommentEmailEvent({ svixId: input.svixId, emailId: data.email_id, token });
    }
    if (!isPmInboundEmailOpen()) return 'UNKNOWN_ADDRESS';
    const address = await resolveAddress(recipients);
    if (!address) return 'UNKNOWN_ADDRESS';

    const sender = mailboxOf(data.from ?? '').address;
    const senderAddressHash = sender ? requesterAddressHash(sender) : null;
    const ctx = await buildTenantSystemJobContext({ tenantId: address.tenantId, tenantSlug: address.tenantSlug, job: 'pm-intake-email-webhook' });
    const now = Date.now();

    let result: { outcome: InboundOutcome; enqueueId: string | null };
    try {
        // One address's deliveries take their turn in this process, then under
        // its project intake row's lock: the repeat check and the throttles
        // count one delivery after another, and a waiter holds no connection
        // (`intake-write-queue.ts`; H2f).
        const record = async (db: PrismaTx): Promise<typeof result> => {
            await IntakeEmailRepository.lockProjectIntake(db, ctx, address.projectId);
            const seen = await IntakeEmailRepository.findInbound(db, ctx, input.svixId, data.email_id);
            if (seen && seen.status !== 'PENDING') return { outcome: 'DUPLICATE', enqueueId: null };
            if (seen) return address.readsOnly ? { outcome: 'WAITING', enqueueId: null } : { outcome: 'REQUEUED', enqueueId: seen.id };

            const dropped = await dropReason(db, ctx, address.projectId, senderAddressHash, now);
            const row = await IntakeEmailRepository.createInbound(db, ctx, {
                projectId: address.projectId,
                svixId: input.svixId,
                emailId: data.email_id,
                senderAddressHash,
                replyToken: address.replyToken,
                status: dropped ? 'DROPPED' : 'PENDING',
                outcome: dropped,
            });
            if (dropped) return { outcome: dropped, enqueueId: null };
            return address.readsOnly ? { outcome: 'WAITING', enqueueId: null } : { outcome: 'QUEUED', enqueueId: row.id };
        };
        // The workspace's own context reaches the module's rows only while it holds the
        // module in full, so an email that has to wait is recorded past that, and alone.
        result = await inIntakeWriteQueue(`inbound:${address.tenantId}:${address.projectId}`, () =>
            runInPmContext(ctx, (db) => (address.readsOnly ? withPmRowsVisible(db, () => record(db)) : record(db))),
        );
    } catch (err) {
        // Two deliveries of one email racing: the other recorded it.
        if (isUniqueViolation(err)) return 'DUPLICATE';
        throw err;
    }
    if (result.enqueueId) {
        // A failure here answers 500, so the provider retries; the retry finds
        // the pending row and enqueues it again (the job id is the row's, so
        // BullMQ keeps one).
        await enqueue('pm-intake-email-fetch', { tenantId: address.tenantId, inboundId: result.enqueueId }, { jobId: jobIdFor(result.enqueueId) });
    }
    return result.outcome;
}

/** A delivery still pending this long after it came has no job at work: the queue's own retries are over. */
export const INBOUND_WAITING_MS = HOUR;

/**
 * Ask again for one workspace's emails that still wait: they came while the module
 * could only be read, their job met it so, or their job was lost. The night's
 * number in the job's id keeps a job that ended without reading one from standing
 * in the way of the next.
 */
export async function askWaitingInboundEmails(ctx: RequestContext, now: Date = new Date()): Promise<{ asked: number }> {
    if (!isPmInboundEmailOpen()) return { asked: 0 };
    const waiting = await runInPmReadContext(ctx, (db) => IntakeEmailRepository.waitingInbound(db, ctx, new Date(now.getTime() - INBOUND_WAITING_MS)));
    const night = Math.floor(now.getTime() / (24 * HOUR));
    for (const { id } of waiting) {
        // guardrail-allow: n+1 — one queue write per waiting email, bounded by INBOUND_WAITING_TAKE.
        await enqueue('pm-intake-email-fetch', { tenantId: ctx.tenantId, inboundId: id }, { jobId: jobIdFor(id, night) });
    }
    return { asked: waiting.length };
}

// ─── The job ──────────────────────────────────────────────────────────────

export type ProcessOutcome =
    | 'SKIPPED'
    | 'REQUEST_CREATED'
    | 'FOLLOW_UP_ADDED'
    | 'DUPLICATE'
    | 'AUTO_REPLY'
    | 'BLOCKED'
    | 'REQUEST_CLOSED'
    | 'ADDRESS_OFF'
    | 'NO_CONTENT'
    | 'FAILED';

type Done = Exclude<ProcessOutcome, 'SKIPPED' | 'FAILED'>;

/** Settle a claimed delivery in a transaction of its own. */
async function settle(ctx: RequestContext, row: InboundRow, status: 'DROPPED' | 'FAILED', outcome: string): Promise<void> {
    await runInPmContext(ctx, (db) => IntakeEmailRepository.finishInbound(db, ctx, row.id, { status, outcome }));
}

/** Settle a delivery DROPPED inside the transaction that decided it. */
async function drop<T extends Done>(db: PrismaTx, ctx: RequestContext, row: InboundRow, outcome: T): Promise<T> {
    await IntakeEmailRepository.finishInbound(db, ctx, row.id, { status: 'DROPPED', outcome });
    return outcome;
}

/** The subject as a request's title. One that sanitising empties (only markup, only direction marks) reads as no subject. */
function titleOf(subject: string): string {
    try {
        return cleanTitle(subject);
    } catch {
        return NO_SUBJECT;
    }
}

/**
 * The active member whose sign-in address a verified sender wrote from, when
 * they see the project they wrote to (decision 99): the only way a request from
 * outside names a member (a CHECK holds it). Their membership is read FOR KEY
 * SHARE, so a removal in flight is waited for and they are not named.
 */
async function memberOf(db: PrismaTx, ctx: RequestContext, projectId: string, address: string): Promise<string | null> {
    const member = await IntakeEmailRepository.activeMemberByEmailHash(db, ctx, hashForLookup(address));
    if (!member) return null;
    return (await PmMemberRepository.lockActiveUserIds(db, ctx, projectId, [member.userId])).has(member.userId) ? member.userId : null;
}

/** The `pm-intake-email-fetch` job: fetch one delivery's email and make its request or follow-up. */
export async function processInboundEmail(input: { tenantId: string; inboundId: string }): Promise<ProcessOutcome> {
    const ctx = await buildTenantSystemJobContext({ tenantId: input.tenantId, job: 'pm-intake-email-fetch' });
    const row = await runInPmContext(ctx, async (db) => {
        const found = await IntakeEmailRepository.getInbound(db, ctx, input.inboundId);
        if (!found || found.status !== 'PENDING') return null;
        return (await IntakeEmailRepository.claimInbound(db, ctx, found.id, found.attempts)) === 1 ? found : null;
    });
    if (!row) return 'SKIPPED';
    const lastAttempt = row.attempts + 1 >= INBOUND_MAX_ATTEMPTS;

    let content: InboundContent | null;
    try {
        // The raw `.eml` when it can be read, else the API's parsed fields, unauthenticated.
        content = await readInboundContent(row.emailId, { component: 'pm-intake-email', inboundId: row.id });
    } catch (err) {
        if (err instanceof ResendTerminalError) {
            await settle(ctx, row, 'FAILED', `FETCH_${err.code}`);
            return 'FAILED';
        }
        if (lastAttempt) {
            await settle(ctx, row, 'FAILED', 'FETCH_FAILED');
            return 'FAILED';
        }
        throw err; // retried by the queue
    }
    if (!content) {
        await settle(ctx, row, 'DROPPED', 'NO_CONTENT');
        return 'NO_CONTENT';
    }
    if (content.automated) {
        await settle(ctx, row, 'DROPPED', 'AUTO_REPLY');
        return 'AUTO_REPLY';
    }
    const c = content;
    try {
        return await runInPmContext(ctx, (db) => storeInbound(db, ctx, row, c));
    } catch (err) {
        if (!lastAttempt) throw err; // retried by the queue
        // Nothing of the last attempt committed: the delivery says so instead
        // of staying pending, and the queue still records why.
        await settle(ctx, row, 'FAILED', 'STORE_FAILED');
        throw err;
    }
}

/** Store one read email as a follow-up or a request, and settle its delivery, in the caller's transaction. */
async function storeInbound(db: PrismaTx, ctx: RequestContext, row: InboundRow, c: InboundContent): Promise<Done> {
    const intake = await IntakeEmailRepository.getProjectEmail(db, ctx, row.projectId);
    if (!intake || !intake.enabled || !intake.emailEnabled || !intake.emailToken || intake.project.archivedAt || intake.project.deletedAt) {
        return drop(db, ctx, row, 'ADDRESS_OFF');
    }
    const fromHash = c.fromAddress ? requesterAddressHash(c.fromAddress) : null;
    if (fromHash && (await IntakeEmailRepository.isBlocked(db, ctx, row.projectId, fromHash))) return drop(db, ctx, row, 'BLOCKED');
    const body = cleanText(c.body);

    // A reply to a request's reply address, from its requester: a follow-up.
    // From anyone else it is a new request.
    if (row.replyToken && fromHash) {
        const target = await IntakeEmailRepository.findRequestByReplyToken(db, ctx, row.projectId, row.replyToken);
        if (target && target.requesterAddressHash === fromHash) return addFollowUp(db, ctx, row, c, target.id, body);
    }

    // A new request, once per message.
    if (await IntakeEmailRepository.requestByDedupeHash(db, ctx, c.dedupeHash)) return drop(db, ctx, row, 'DUPLICATE');
    const authenticated = c.senderCheck === 'VERIFIED' && c.fromAddress !== null;
    const memberUserId = authenticated ? await memberOf(db, ctx, row.projectId, c.fromAddress!) : null;
    const replyToken = mintReplyToken();
    const created = await IntakeRepository.createRequest(db, ctx, {
        projectId: row.projectId,
        channel: 'EMAIL',
        formId: null,
        formDefinitionVersion: null,
        title: titleOf(c.title),
        requestBody: body,
        answersJson: null,
        requesterUserId: memberUserId,
        requesterDisplayName: cleanRequesterName(c.fromName),
        requesterAddress: c.fromAddress,
        requesterAddressHash: fromHash,
        // A verified sender's address counts as confirmed for later notices.
        updatesRequested: authenticated,
        updatesConfirmedAt: authenticated ? new Date() : null,
        senderCheck: c.senderCheck,
        replyToken,
        sourceDedupeHash: c.dedupeHash,
        attachmentsDropped: c.attachmentsDropped,
    });
    await logEvent(db, ctx, {
        action: 'INTAKE_REQUEST_RECEIVED',
        entityType: 'IntakeRequest',
        entityId: created.id,
        details: `Request received in project ${intake.project.keyPrefix} by email`,
        detailsJson: { category: 'entity_lifecycle', entityName: 'IntakeRequest', operation: 'created', summary: 'INTAKE_REQUEST_RECEIVED' },
        metadata: {
            projectId: row.projectId,
            channel: 'EMAIL',
            inboundId: row.id,
            senderCheck: c.senderCheck,
            attributedToMember: memberUserId !== null,
            attachmentsDropped: c.attachmentsDropped,
        },
    });
    recordAutomationEvent(db, ctx, {
        event: 'INTAKE_REQUEST_RECEIVED',
        entityId: created.id,
        stableKey: created.id,
        data: { projectId: row.projectId, channel: 'EMAIL', status: 'PENDING', formId: null, workItemId: null, declineReason: null },
    });
    ringIntakeReceived(db, ctx, created, intake.project.keyPrefix);
    if (authenticated) {
        await enqueueEmail(db, {
            tenantId: ctx.tenantId,
            type: 'PM_INTAKE_RECEIVED_ACK',
            toEmail: c.fromAddress!,
            entityId: created.id,
            payload: {
                module: 'PM',
                fields: { formName: null, reference: intakeReference(created.id), replyAddress: replyAddress(intake.emailToken, replyToken, pmIntakeEmailDomain()) },
            },
            sourceModules: ['PM'],
            requestId: ctx.requestId,
            replyTo: replyAddress(intake.emailToken, replyToken, pmIntakeEmailDomain()),
        });
    }
    await IntakeEmailRepository.finishInbound(db, ctx, row.id, { status: 'PROCESSED', outcome: null, requestId: created.id });
    return 'REQUEST_CREATED';
}

/** Add an email to the open request it answers, read again under the request's lock. */
async function addFollowUp(db: PrismaTx, ctx: RequestContext, row: InboundRow, c: InboundContent, requestId: string, body: string | null): Promise<Done> {
    await IntakeRepository.lockRequest(db, ctx, requestId);
    const target = await IntakeEmailRepository.findRequestByReplyToken(db, ctx, row.projectId, row.replyToken!);
    if (!target || (target.status !== 'PENDING' && target.status !== 'SNOOZED')) return drop(db, ctx, row, 'REQUEST_CLOSED');
    if (await IntakeEmailRepository.followUpByDedupeHash(db, ctx, c.dedupeHash)) return drop(db, ctx, row, 'DUPLICATE');
    if (!body) return drop(db, ctx, row, 'NO_CONTENT');
    const follow = await IntakeEmailRepository.createFollowUp(db, ctx, {
        requestId: target.id,
        followUpBody: body,
        sourceDedupeHash: c.dedupeHash,
        attachmentsDropped: c.attachmentsDropped,
    });
    // A follow-up brings a snoozed request back (Islestone's decision 90).
    const woke =
        target.status === 'SNOOZED' &&
        (await IntakeRepository.claimAndUpdate(db, ctx, target.id, ['SNOOZED'], target.version, { status: 'PENDING', snoozedUntil: null, snoozedByUserId: null })) === 1;
    await logEvent(db, ctx, {
        action: 'INTAKE_FOLLOW_UP_RECEIVED',
        entityType: 'IntakeRequest',
        entityId: target.id,
        details: `A follow-up email was added to request ${target.id}`,
        detailsJson: { category: 'entity_lifecycle', entityName: 'IntakeFollowUp', operation: 'created', summary: 'INTAKE_FOLLOW_UP_RECEIVED' },
        metadata: { followUpId: follow.id, inboundId: row.id, woke, attachmentsDropped: c.attachmentsDropped },
    });
    await IntakeEmailRepository.finishInbound(db, ctx, row.id, { status: 'PROCESSED', outcome: null, followUpId: follow.id, requestId: target.id });
    return 'FOLLOW_UP_ADDED';
}
