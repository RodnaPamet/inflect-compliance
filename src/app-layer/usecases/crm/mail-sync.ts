/**
 * Reading a team mailbox into CRM's inbox (Inflect Business P08.2).
 *
 * A manager asks for a synchronisation (`requestCrmMailboxSync`), which
 * records ONE event in the module outbox per connection at a time; the
 * `crm-channel-sync` job reads it (`applyCrmChannelSync`) and runs
 * `syncCrmMailbox` as the workspace's system principal. The job's workspace
 * comes from the outbox row, never from a caller.
 *
 * A synchronisation reads the provider page by page from the connection's
 * cursor, OUTSIDE any transaction, then writes each page in a transaction of
 * its own that locks the connection row and asks again: still live, not
 * paused, the grant it read with still the one on file, and the cursor still
 * the one it read from. If anything moved (a revocation, a pause, a narrower
 * grant, another synchronisation) the page is dropped and nothing is written,
 * so a revocation stops a synchronisation already under way.
 *
 * Each message is stored once per connection and provider id (unique), so
 * the same message read three times is one message. A provider that can no
 * longer resume from the cursor (`CURSOR_EXPIRED`) is read again from the
 * start, once, which writes nothing twice.
 *
 * Conversations are routed by the addresses on the other side (an inbound
 * message's sender, an outbound message's recipients, never the mailbox
 * itself), matched to CRM people by their keyed address hash. An address
 * two people share, or a message to more addresses than it reads, is
 * ambiguous; a private person, or a person at a private account, is private.
 * Either makes the conversation PRIVATE, seen only by the mailbox's members
 * who review private mail. Otherwise it is SHARED with the mailbox's members,
 * and linked to the one shared person it matched (and that person's one team
 * account) when it matched exactly one. A shared conversation that brings in
 * a private or ambiguous address becomes private again.
 *
 * The subject is metadata and is always kept; a body only while the
 * connection's content opt-in is on (checked under the lock). Nothing here
 * changes the provider's mail.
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
import { buildTenantSystemJobContext } from '@/app-layer/context-system';
import { ConflictError } from '@/lib/errors/types';
import { sanitizePlainText } from '@/lib/security/sanitize';
import { emailForLookup } from '@/lib/crm/normalize';
import { CRM_MAIL_DIRECTIONS, type ChannelFailure, type ChannelMailMessage } from '@/lib/crm/channels/contract';
import { channelAdapterFor } from '@/lib/crm/channels/resolve';
import type { SyntheticMailbox, SyntheticMailboxMessage } from '@/lib/crm/channels/synthetic';
import { assertCrmChannelManager } from './policy';
import { crmEmailHash } from './records';
import { readChannelConnection, toChannelConnectionView, type CrmChannelConnectionView } from './channel-connections';
import { checkCrmMailDeliveries } from './mail-replies';

/** The job that reads a mailbox, one outbox event per request. */
export const CRM_CHANNEL_SYNC_JOB = 'crm-channel-sync';
/** Messages asked of the provider per page. */
export const CRM_MAIL_SYNC_PAGE_SIZE = 100;
/** Pages read per synchronisation; the rest waits for the next one. */
export const CRM_MAIL_SYNC_MAX_PAGES = 10;
/** A request while an unapplied one is younger than this joins it. */
export const CRM_MAIL_SYNC_COALESCE_MS = 15 * 60_000;
/** Addresses read on the other side of one message; more is ambiguous. */
export const CRM_MAIL_COUNTERPARTS_MAX = 20;
/** CRM people read to route one page; more routes the page private. */
export const CRM_MAIL_ROUTING_PEOPLE_MAX = 2000;
/** The longest subject kept, and the longest body. */
export const CRM_MAIL_SUBJECT_MAX = 500;
export const CRM_MAIL_BODY_MAX = 100_000;
/** An address as kept: the longest an address may be, with room for a display name. */
export const CRM_MAIL_ADDRESS_MAX = 320;
/** The recipients a message keeps; a longer list is cut, never refused. */
export const CRM_MAIL_RECIPIENTS_KEPT = 200;

const PROVIDER_ID = /^[^\u0000-\u001f\u007f]{1,200}$/;

export type CrmMailPrivateReason = 'AMBIGUOUS_SENDER' | 'PRIVATE_RECORD';

export type CrmMailboxSyncOutcome =
    /** Every page the provider had was read. */
    | 'SYNCED'
    /** The page limit was reached; the next synchronisation goes on from the cursor. */
    | 'MORE_TO_READ'
    | 'NOT_FOUND'
    | 'NOT_A_MAILBOX'
    /** Revoked here, before or during the synchronisation. */
    | 'REVOKED'
    | 'PAUSED'
    /** The grant or the cursor moved while a page was read: nothing of it was written. */
    | 'OVERTAKEN'
    /** The provider no longer knows the grant. */
    | 'GRANT_REVOKED'
    /** The provider failed or answered out of shape; recorded on the connection. */
    | 'PROVIDER_FAILED';

export interface CrmMailboxSyncResult {
    outcome: CrmMailboxSyncOutcome;
    failure: ChannelFailure | null;
    pages: number;
    messagesRead: number;
    messagesAdded: number;
    threadsAdded: number;
    /** Whether an expired cursor made it read from the start. */
    restarted: boolean;
}

/**
 * The synthetic provider's mailbox for a connection: CRM keeps it in
 * `CrmChannelFixtureMessage`, in the order the provider received it.
 */
export function syntheticMailboxFor(ctx: RequestContext, connectionId: string): SyntheticMailbox {
    return {
        read: (afterSeq, take) =>
            runInTenantContext(ctx, async (db) => {
                const [rows, first] = await Promise.all([
                    db.crmChannelFixtureMessage.findMany({
                        where: { tenantId: ctx.tenantId, connectionId, seq: { gt: afterSeq } },
                        orderBy: { seq: 'asc' },
                        take,
                        select: {
                            seq: true,
                            providerMessageId: true,
                            providerThreadId: true,
                            direction: true,
                            fixtureSender: true,
                            fixtureRecipients: true,
                            fixtureSubject: true,
                            fixtureBody: true,
                            fixtureSentAt: true,
                        },
                    }),
                    db.crmChannelFixtureMessage.aggregate({
                        where: { tenantId: ctx.tenantId, connectionId },
                        _min: { seq: true },
                    }),
                ]);
                const messages: SyntheticMailboxMessage[] = rows.map((r) => ({
                    seq: r.seq,
                    providerMessageId: r.providerMessageId,
                    providerThreadId: r.providerThreadId,
                    direction: r.direction,
                    sender: r.fixtureSender,
                    recipients: [...r.fixtureRecipients],
                    subject: r.fixtureSubject,
                    body: r.fixtureBody,
                    sentAt: r.fixtureSentAt,
                }));
                return { messages, firstSeq: first._min.seq ?? null };
            }),
    };
}

function cleanText(value: string | null, max: number): string | null {
    if (value === null) return null;
    const text = sanitizePlainText(value).trim();
    return text === '' ? null : text.slice(0, max);
}

/** An address as the mailbox reported it, kept as plain text (a display name may come with it). */
function cleanAddress(value: string): string {
    return sanitizePlainText(value).trim().slice(0, CRM_MAIL_ADDRESS_MAX);
}

/** Whether a message is in the documented shape, so it can be keyed and stored. */
function readable(m: ChannelMailMessage): boolean {
    return (
        typeof m.providerMessageId === 'string' &&
        PROVIDER_ID.test(m.providerMessageId) &&
        typeof m.providerThreadId === 'string' &&
        PROVIDER_ID.test(m.providerThreadId) &&
        (CRM_MAIL_DIRECTIONS as readonly string[]).includes(m.direction) &&
        typeof m.sender === 'string' &&
        Array.isArray(m.recipients) &&
        m.recipients.every((r) => typeof r === 'string') &&
        m.sentAt instanceof Date &&
        !Number.isNaN(m.sentAt.getTime())
    );
}

/** The addresses on the other side of a message, as matched; null when there are too many to read. */
function counterpartsOf(m: ChannelMailMessage, own: string | null): string[] | null {
    const raw = m.direction === 'INBOUND' ? [m.sender] : m.recipients;
    const out = new Set<string>();
    for (const value of raw) {
        const address = emailForLookup(value);
        if (address && address !== own) out.add(address);
    }
    return out.size > CRM_MAIL_COUNTERPARTS_MAX ? null : [...out];
}

interface RoutedPerson {
    id: string;
    visibility: 'TEAM' | 'PRIVATE';
    accounts: { id: string; visibility: 'TEAM' | 'PRIVATE' }[];
}

export type CrmMailRoute =
    | { visibility: 'PRIVATE'; privateReason: CrmMailPrivateReason }
    | { visibility: 'SHARED'; personId: string | null; accountId: string | null };

/**
 * Where a conversation's new messages send it (pure): private when any
 * address is ambiguous or names a private record, else shared, linked to the
 * one shared person it matched and that person's one team account.
 */
export function routeMailThread(
    counterparts: (string[] | null)[],
    peopleByAddress: ReadonlyMap<string, readonly RoutedPerson[]>,
): CrmMailRoute {
    let privateRecord = false;
    const matched = new Map<string, RoutedPerson>();
    for (const addresses of counterparts) {
        if (addresses === null) return { visibility: 'PRIVATE', privateReason: 'AMBIGUOUS_SENDER' };
        for (const address of addresses) {
            const people = peopleByAddress.get(address) ?? [];
            if (people.length > 1) return { visibility: 'PRIVATE', privateReason: 'AMBIGUOUS_SENDER' };
            const [person] = people;
            if (!person) continue;
            if (person.visibility === 'PRIVATE' || person.accounts.some((a) => a.visibility === 'PRIVATE')) privateRecord = true;
            matched.set(person.id, person);
        }
    }
    if (privateRecord) return { visibility: 'PRIVATE', privateReason: 'PRIVATE_RECORD' };
    if (matched.size !== 1) return { visibility: 'SHARED', personId: null, accountId: null };
    const [person] = [...matched.values()];
    const teamAccounts = person.accounts.filter((a) => a.visibility === 'TEAM');
    return { visibility: 'SHARED', personId: person.id, accountId: teamAccounts.length === 1 ? teamAccounts[0].id : null };
}

/** CRM people by the addresses on a page, every visibility; null when there are more than the router reads. */
async function peopleByAddress(db: PrismaTx, ctx: RequestContext, addresses: string[]): Promise<Map<string, RoutedPerson[]> | null> {
    const byHash = new Map<string, string>();
    for (const address of addresses) {
        const hash = crmEmailHash(address);
        if (hash) byHash.set(hash, address);
    }
    const out = new Map<string, RoutedPerson[]>();
    if (byHash.size === 0) return out;
    const rows = await db.crmPerson.findMany({
        where: { tenantId: ctx.tenantId, emailHash: { in: [...byHash.keys()] } },
        select: {
            id: true,
            emailHash: true,
            visibility: true,
            accounts: { select: { account: { select: { id: true, visibility: true } } } },
        },
        orderBy: { id: 'asc' },
        take: CRM_MAIL_ROUTING_PEOPLE_MAX + 1,
    });
    if (rows.length > CRM_MAIL_ROUTING_PEOPLE_MAX) return null;
    for (const row of rows) {
        const address = row.emailHash ? byHash.get(row.emailHash) : undefined;
        if (!address) continue;
        const list = out.get(address) ?? [];
        list.push({ id: row.id, visibility: row.visibility, accounts: row.accounts.map((a) => a.account) });
        out.set(address, list);
    }
    return out;
}

interface PageWrite {
    outcome: 'WRITTEN' | 'REVOKED' | 'PAUSED' | 'OVERTAKEN';
    messagesAdded: number;
    threadsAdded: number;
}

/**
 * Write one page under the connection's lock, if the connection is still as
 * it was read: live, unpaused, the same grant and the same cursor.
 */
async function writePage(
    ctx: RequestContext,
    connectionId: string,
    read: { grantedAt: Date; storedCursor: string | null; nextCursor: string; own: string | null },
    messages: ChannelMailMessage[],
): Promise<PageWrite> {
    return runInTenantContext(ctx, async (db) => {
        await db.$queryRawUnsafe(
            'SELECT "id" FROM "CrmChannelConnection" WHERE "tenantId" = $1 AND "id" = $2 FOR UPDATE',
            ctx.tenantId,
            connectionId,
        );
        const now = await db.crmChannelConnection.findFirst({
            where: { id: connectionId, tenantId: ctx.tenantId },
            select: { revokedAt: true, syncPausedAt: true, grantedAt: true, syncCursor: true, contentEnabledAt: true },
        });
        if (!now || now.revokedAt) return { outcome: 'REVOKED', messagesAdded: 0, threadsAdded: 0 };
        if (now.syncPausedAt) return { outcome: 'PAUSED', messagesAdded: 0, threadsAdded: 0 };
        if (now.grantedAt.getTime() !== read.grantedAt.getTime() || now.syncCursor !== read.storedCursor) {
            return { outcome: 'OVERTAKEN', messagesAdded: 0, threadsAdded: 0 };
        }

        // Once per provider id: within the page, then against what is stored.
        const unique = new Map<string, ChannelMailMessage>();
        for (const m of messages) if (!unique.has(m.providerMessageId)) unique.set(m.providerMessageId, m);
        const stored = unique.size === 0
            ? []
            : await db.crmMailMessage.findMany({
                  where: { tenantId: ctx.tenantId, connectionId, providerMessageId: { in: [...unique.keys()] } },
                  select: { providerMessageId: true },
                  take: unique.size,
              });
        for (const s of stored) unique.delete(s.providerMessageId);
        const fresh = [...unique.values()].sort((a, b) => a.sentAt.getTime() - b.sentAt.getTime());

        let threadsAdded = 0;
        if (fresh.length > 0) {
            const byThread = new Map<string, ChannelMailMessage[]>();
            for (const m of fresh) byThread.set(m.providerThreadId, [...(byThread.get(m.providerThreadId) ?? []), m]);
            const counterparts = new Map(fresh.map((m) => [m.providerMessageId, counterpartsOf(m, read.own)] as const));
            const addresses = [...new Set([...counterparts.values()].flatMap((c) => c ?? []))];
            const people = await peopleByAddress(db, ctx, addresses);

            const threadIds = [...byThread.keys()];
            const existingIds = await db.crmMailThread.findMany({
                where: { tenantId: ctx.tenantId, connectionId, providerThreadId: { in: threadIds } },
                select: { id: true },
                take: threadIds.length,
            });
            if (existingIds.length > 0) {
                await db.$queryRawUnsafe(
                    'SELECT "id" FROM "CrmMailThread" WHERE "tenantId" = $1 AND "id" = ANY($2::text[]) ORDER BY "id" FOR UPDATE',
                    ctx.tenantId,
                    existingIds.map((t) => t.id),
                );
            }
            const existing = await db.crmMailThread.findMany({
                where: { tenantId: ctx.tenantId, connectionId, providerThreadId: { in: threadIds } },
                select: {
                    id: true,
                    providerThreadId: true,
                    visibility: true,
                    status: true,
                    firstMessageAt: true,
                    lastMessageAt: true,
                    lastInboundAt: true,
                },
                take: threadIds.length,
            });
            const existingByProvider = new Map(existing.map((t) => [t.providerThreadId, t]));
            const keepBodies = now.contentEnabledAt !== null;
            const rows: Prisma.CrmMailMessageCreateManyInput[] = [];

            for (const [providerThreadId, list] of byThread) {
                const route: CrmMailRoute = people === null
                    ? { visibility: 'PRIVATE', privateReason: 'AMBIGUOUS_SENDER' }
                    : routeMailThread(list.map((m) => counterparts.get(m.providerMessageId) ?? null), people);
                const first = list[0].sentAt;
                const last = list[list.length - 1].sentAt;
                const inbound = list.filter((m) => m.direction === 'INBOUND');
                const lastInbound = inbound.length > 0 ? inbound[inbound.length - 1].sentAt : null;
                const prior = existingByProvider.get(providerThreadId);
                let threadId: string;
                if (!prior) {
                    const created = await db.crmMailThread.create({
                        data: {
                            tenantId: ctx.tenantId,
                            connectionId,
                            providerThreadId,
                            threadSubject: cleanText(list[0].subject, CRM_MAIL_SUBJECT_MAX),
                            visibility: route.visibility,
                            privateReason: route.visibility === 'PRIVATE' ? route.privateReason : null,
                            personId: route.visibility === 'SHARED' ? route.personId : null,
                            accountId: route.visibility === 'SHARED' ? route.accountId : null,
                            linkedAt: route.visibility === 'SHARED' && (route.personId || route.accountId) ? new Date() : null,
                            firstMessageAt: first,
                            lastMessageAt: last,
                            lastInboundAt: lastInbound,
                            messageCount: list.length,
                        },
                        select: { id: true },
                    });
                    threadId = created.id;
                    threadsAdded += 1;
                } else {
                    threadId = prior.id;
                    const data: Prisma.CrmMailThreadUpdateManyMutationInput = {
                        messageCount: { increment: list.length },
                        firstMessageAt: first < prior.firstMessageAt ? first : prior.firstMessageAt,
                        lastMessageAt: last > prior.lastMessageAt ? last : prior.lastMessageAt,
                        lastInboundAt:
                            lastInbound && (!prior.lastInboundAt || lastInbound > prior.lastInboundAt) ? lastInbound : prior.lastInboundAt,
                        version: { increment: 1 },
                    };
                    // A customer writing again reopens a closed conversation.
                    if (prior.status === 'CLOSED' && inbound.length > 0) {
                        data.status = 'OPEN';
                        data.closedAt = null;
                        data.closedByUserId = null;
                    }
                    // A shared conversation that brings in a private or ambiguous address goes back to review.
                    if (route.visibility === 'PRIVATE' && prior.visibility === 'SHARED') {
                        data.visibility = 'PRIVATE';
                        data.privateReason = route.privateReason;
                        data.sharedAt = null;
                        data.sharedByUserId = null;
                        data.assigneeUserId = null;
                    }
                    await db.crmMailThread.updateMany({ where: { tenantId: ctx.tenantId, id: prior.id }, data });
                }
                for (const m of list) {
                    rows.push({
                        tenantId: ctx.tenantId,
                        connectionId,
                        threadId,
                        providerMessageId: m.providerMessageId,
                        direction: m.direction,
                        senderAddress: cleanAddress(m.sender),
                        senderHash: crmEmailHash(m.sender),
                        recipientAddresses: JSON.stringify(m.recipients.slice(0, CRM_MAIL_RECIPIENTS_KEPT).map(cleanAddress)),
                        messageSubject: cleanText(m.subject, CRM_MAIL_SUBJECT_MAX),
                        messageBody: keepBodies ? cleanText(m.body, CRM_MAIL_BODY_MAX) : null,
                        sentAt: m.sentAt,
                    });
                }
            }
            await db.crmMailMessage.createMany({ data: rows });
        }
        await db.crmChannelConnection.updateMany({
            where: { id: connectionId, tenantId: ctx.tenantId, revokedAt: null },
            data: { syncCursor: read.nextCursor },
        });
        return { outcome: 'WRITTEN', messagesAdded: fresh.length, threadsAdded };
    });
}

/** Record a failed synchronisation on a live connection; moves no version. */
async function recordFailure(ctx: RequestContext, connectionId: string, failure: ChannelFailure): Promise<void> {
    await runInTenantContext(ctx, (db) =>
        db.crmChannelConnection.updateMany({
            where: { id: connectionId, tenantId: ctx.tenantId, revokedAt: null },
            data: {
                lastSyncAt: new Date(),
                lastSyncOutcome: failure === 'GRANT_REVOKED' ? 'REVOKED' : 'FAILED',
                lastSyncCode: failure,
                syncFailureCount: { increment: 1 },
            },
        }),
    );
}

/**
 * Read a mailbox into CRM's inbox, as described above. Run by the
 * `crm-channel-sync` job as the workspace's system principal; it decides
 * routing over every CRM person, whoever can see them.
 */
export async function syncCrmMailbox(ctx: RequestContext, connectionId: string): Promise<CrmMailboxSyncResult> {
    const result: CrmMailboxSyncResult = {
        outcome: 'SYNCED',
        failure: null,
        pages: 0,
        messagesRead: 0,
        messagesAdded: 0,
        threadsAdded: 0,
        restarted: false,
    };
    const done = (outcome: CrmMailboxSyncOutcome): CrmMailboxSyncResult => ({ ...result, outcome });

    const start = await runInTenantContext(ctx, (db) =>
        db.crmChannelConnection.findFirst({
            where: { id: connectionId, tenantId: ctx.tenantId },
            select: {
                kind: true,
                provider: true,
                channelAddress: true,
                grantToken: true,
                grantedAt: true,
                revokedAt: true,
                syncPausedAt: true,
                syncCursor: true,
            },
        }),
    );
    if (!start) return done('NOT_FOUND');
    if (start.kind !== 'MAILBOX') return done('NOT_A_MAILBOX');
    if (start.revokedAt || !start.grantToken) return done('REVOKED');
    if (start.syncPausedAt) return done('PAUSED');

    const adapter = channelAdapterFor({ provider: start.provider }, { mailbox: syntheticMailboxFor(ctx, connectionId) });
    const own = emailForLookup(start.channelAddress);
    let storedCursor = start.syncCursor;
    let readFrom = start.syncCursor;
    let more = true;

    while (more && result.pages < CRM_MAIL_SYNC_MAX_PAGES) {
        let page;
        try {
            page = await adapter.listMail(start.grantToken, { cursor: readFrom, limit: CRM_MAIL_SYNC_PAGE_SIZE });
        } catch {
            page = { ok: false as const, failure: 'UNEXPECTED_SHAPE' as const };
        }
        if (!page.ok && page.failure === 'CURSOR_EXPIRED' && readFrom !== null && !result.restarted) {
            result.restarted = true;
            readFrom = null;
            continue;
        }
        const failure: ChannelFailure | null = !page.ok
            ? page.failure
            : page.value.messages.every(readable) && typeof page.value.nextCursor === 'string'
                ? null
                : 'UNEXPECTED_SHAPE';
        if (failure !== null || !page.ok) {
            const code = failure ?? 'UNEXPECTED_SHAPE';
            await recordFailure(ctx, connectionId, code);
            await logSync(ctx, connectionId, { ...result, outcome: code === 'GRANT_REVOKED' ? 'GRANT_REVOKED' : 'PROVIDER_FAILED', failure: code });
            return { ...result, outcome: code === 'GRANT_REVOKED' ? 'GRANT_REVOKED' : 'PROVIDER_FAILED', failure: code };
        }
        result.pages += 1;
        result.messagesRead += page.value.messages.length;
        const written = await writePage(
            ctx,
            connectionId,
            { grantedAt: start.grantedAt, storedCursor, nextCursor: page.value.nextCursor, own },
            page.value.messages,
        );
        if (written.outcome !== 'WRITTEN') return done(written.outcome);
        result.messagesAdded += written.messagesAdded;
        result.threadsAdded += written.threadsAdded;
        storedCursor = page.value.nextCursor;
        readFrom = page.value.nextCursor;
        more = page.value.more;
    }

    const outcome: CrmMailboxSyncOutcome = more ? 'MORE_TO_READ' : 'SYNCED';
    const recorded = await runInTenantContext(ctx, (db) =>
        db.crmChannelConnection.updateMany({
            where: { id: connectionId, tenantId: ctx.tenantId, revokedAt: null, syncCursor: storedCursor },
            data: {
                lastSyncAt: new Date(),
                lastSyncOutcome: 'OK',
                lastSyncCode: more ? 'CRM_MAIL_SYNC_MORE_TO_READ' : null,
                syncFailureCount: 0,
            },
        }),
    );
    if (recorded.count === 0) return done('OVERTAKEN');
    await logSync(ctx, connectionId, { ...result, outcome });
    // The sent replies' delivery is asked about with each synchronisation; a
    // question that fails waits for the next one and fails nothing here.
    await checkCrmMailDeliveries(ctx, connectionId).catch(() => undefined);
    return done(outcome);
}

async function logSync(ctx: RequestContext, connectionId: string, result: CrmMailboxSyncResult): Promise<void> {
    await runInTenantContext(ctx, (db) =>
        logEvent(db, ctx, {
            action: 'CRM_MAILBOX_SYNCED',
            entityType: 'CrmChannelConnection',
            entityId: connectionId,
            details: 'Mailbox read into the CRM inbox',
            detailsJson: {
                category: 'custom',
                event: 'crm_mailbox_synced',
                outcome: result.outcome,
                failure: result.failure,
                pages: result.pages,
                messagesRead: result.messagesRead,
                messagesAdded: result.messagesAdded,
                threadsAdded: result.threadsAdded,
                restarted: result.restarted,
            },
        }),
    );
}

export interface CrmMailboxSyncRequest {
    /** False when an earlier request is still waiting to be applied; this one joined it. */
    requested: boolean;
    requestedAt: Date;
    connection: CrmChannelConnectionView;
}

/**
 * A manager asks for a mailbox to be read. One event per connection at a
 * time: a request while an earlier one waits (unapplied, not held back, less
 * than 15 minutes old) joins it.
 */
export async function requestCrmMailboxSync(ctx: RequestContext, connectionId: string): Promise<CrmMailboxSyncRequest> {
    await assertCrmChannelManager(ctx, connectionId);
    return runInTenantContext(ctx, async (db) => {
        await db.$queryRawUnsafe(
            'SELECT "id" FROM "CrmChannelConnection" WHERE "tenantId" = $1 AND "id" = $2 FOR UPDATE',
            ctx.tenantId,
            connectionId,
        );
        const row = await readChannelConnection(db, ctx, connectionId);
        if (row.revokedAt) throw new ConflictError('This connection was revoked.', { reason: 'CRM_CHANNEL_CONNECTION_REVOKED' });
        if (row.kind !== 'MAILBOX') {
            throw new ConflictError('Only a mailbox is read into the inbox.', { reason: 'CRM_CHANNEL_SYNC_NOT_OFFERED' });
        }
        if (row.syncPausedAt) {
            throw new ConflictError('Synchronisation of this mailbox is paused.', { reason: 'CRM_CHANNEL_SYNC_PAUSED' });
        }
        const waiting = await db.moduleOutboxEvent.findFirst({
            where: {
                tenantId: ctx.tenantId,
                jobName: CRM_CHANNEL_SYNC_JOB,
                entityType: 'CrmChannelConnection',
                entityId: connectionId,
                consumedAt: null,
                heldBackAt: null,
                createdAt: { gte: new Date(Date.now() - CRM_MAIL_SYNC_COALESCE_MS) },
            },
            orderBy: { createdAt: 'desc' },
            select: { createdAt: true },
        });
        if (waiting) return { requested: false, requestedAt: waiting.createdAt, connection: toChannelConnectionView(row) };
        await appendModuleEvent(db, ctx, {
            owner: 'CRM',
            jobName: CRM_CHANNEL_SYNC_JOB,
            entityType: 'CrmChannelConnection',
            entityId: connectionId,
        });
        await logEvent(db, ctx, {
            action: 'CRM_MAILBOX_SYNC_REQUESTED',
            entityType: 'CrmChannelConnection',
            entityId: connectionId,
            details: 'Mailbox synchronisation requested',
            detailsJson: { category: 'custom', event: 'crm_mailbox_sync_requested' },
        });
        return { requested: true, requestedAt: new Date(), connection: toChannelConnectionView(row) };
    });
}

export type CrmChannelSyncJobOutcome = CrmMailboxSyncOutcome | 'ALREADY_CONSUMED' | 'NOT_A_CONNECTION';

/**
 * Apply one published `crm-channel-sync` event. An event already applied is
 * not read again; the event is stamped consumed once the synchronisation has
 * finished (whatever it found), and a synchronisation that throws leaves it
 * for the job's retry, which writes nothing twice.
 */
export async function applyCrmChannelSync(payload: ModuleEventJobPayload): Promise<CrmChannelSyncJobOutcome> {
    const ctx = await buildTenantSystemJobContext({
        tenantId: payload.tenantId,
        job: CRM_CHANNEL_SYNC_JOB,
        discriminator: payload.outboxEventId,
    });
    const event = await runInTenantContext(ctx, (db) =>
        db.moduleOutboxEvent.findFirst({
            where: { id: payload.outboxEventId, tenantId: ctx.tenantId },
            select: { consumedAt: true },
        }),
    );
    if (!event || event.consumedAt) return 'ALREADY_CONSUMED';
    const outcome: CrmChannelSyncJobOutcome = payload.entityType === 'CrmChannelConnection'
        ? (await syncCrmMailbox(ctx, payload.entityId)).outcome
        : 'NOT_A_CONNECTION';
    const consumed = await runInTenantContext(ctx, (db) => consumeModuleEventInTx(db, ctx, payload.outboxEventId));
    return consumed ? outcome : 'ALREADY_CONSUMED';
}
