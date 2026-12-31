/**
 * CRM's inbox (Inflect Business P08.2): the conversations read from the team
 * mailboxes, as the members each mailbox names see and work them.
 *
 * Who sees what is `visibleMailThreadWhere`: a conversation of a mailbox that
 * names the caller, SHARED, or PRIVATE too for a reviewer of private mail
 * (`crm.mail_review`). A key sees none. An unseen conversation is a 404,
 * never named. A linked account or person is named only to a reader who may
 * see it.
 *
 * Every command names the version it read (409 `CRM_STALE_VERSION` with the
 * conversation as it is now); a command already in effect is answered as it
 * is (`replayed: true`) and records nothing. Linking and unlinking change
 * only CRM's association: the provider's mail and the messages CRM keeps are
 * never altered. Taking a conversation is any member's; giving one to
 * somebody else, or taking it from them, is a sales manager's; moving a
 * private conversation into the shared inbox is a reviewer's.
 */
import type { Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { permissionsForMembership } from '@/lib/permissions';
import { assertSeatsInTx } from '@/lib/server/module-seat-people';
import {
    assertCrm,
    assertCrmMailReviewer,
    assertMayAssignMailToOthers,
    holdsCrmKey,
    isCrmMailReviewer,
    isRecordId,
    mayReplyOnMailThread,
    visibleMailThreadWhere,
    visiblePersonWhere,
    visibleRecordWhere,
} from './policy';
import { staleVersion } from './records';
import { listCrmMailRepliesInTx, type CrmMailReplyView } from './mail-replies';

/** Conversations per page. */
export const CRM_MAIL_THREAD_PAGE_MAX = 100;
/** Messages shown with a conversation, oldest first. */
export const CRM_MAIL_MESSAGES_SHOWN = 200;

/** The inbox views; a unit test holds the route's list to it. */
export const CRM_MAIL_THREAD_VIEWS = ['inbox', 'mine', 'unassigned', 'review', 'closed', 'all'] as const;
export type CrmMailThreadView = (typeof CRM_MAIL_THREAD_VIEWS)[number];

const threadSelect = {
    id: true,
    connectionId: true,
    threadSubject: true,
    visibility: true,
    privateReason: true,
    status: true,
    assigneeUserId: true,
    accountId: true,
    personId: true,
    linkedAt: true,
    linkedByUserId: true,
    sharedAt: true,
    closedAt: true,
    firstMessageAt: true,
    lastMessageAt: true,
    lastInboundAt: true,
    messageCount: true,
    version: true,
    connection: {
        select: { connectionLabel: true, assigneeUserIds: true, revokedAt: true, syncPausedAt: true, replyEnabledAt: true },
    },
} satisfies Prisma.CrmMailThreadSelect;

type ThreadRow = Prisma.CrmMailThreadGetPayload<{ select: typeof threadSelect }>;

export interface CrmMailThreadItem {
    id: string;
    connectionId: string;
    connectionLabel: string;
    /** Whether the mailbox's grant was revoked; its conversations stay, without bodies. */
    connectionRevoked: boolean;
    subject: string | null;
    visibility: 'SHARED' | 'PRIVATE';
    privateReason: string | null;
    status: 'OPEN' | 'CLOSED';
    assigneeUserId: string | null;
    /** The linked account and person, named only when the reader may see them. */
    account: { id: string; name: string } | null;
    person: { id: string; name: string } | null;
    /** Whether something is linked that the reader may not see. */
    linkedOutOfSight: boolean;
    linkedAt: Date | null;
    /** Whether a member linked it (false: the synchronisation matched the sender). */
    linkedByMember: boolean;
    sharedAt: Date | null;
    closedAt: Date | null;
    firstMessageAt: Date;
    lastMessageAt: Date;
    lastInboundAt: Date | null;
    messageCount: number;
    version: number;
}

export interface CrmMailMessageItem {
    id: string;
    direction: 'INBOUND' | 'OUTBOUND';
    sender: string;
    recipients: string[];
    subject: string | null;
    /** Null when the mailbox's content is not kept, or was removed. */
    body: string | null;
    bodyRemovedAt: Date | null;
    sentAt: Date;
}

export interface CrmMailThreadCan {
    take: boolean;
    assignOthers: boolean;
    link: boolean;
    unlink: boolean;
    close: boolean;
    reopen: boolean;
    share: boolean;
    /** Write a reply: the conversation is open, worked by the caller (or they manage the team), and its mailbox may send. */
    reply: boolean;
}

export interface CrmMailThreadDetail extends CrmMailThreadItem {
    messages: CrmMailMessageItem[];
    messagesTruncated: boolean;
    /** The replies written here, newest last. */
    replies: CrmMailReplyView[];
    repliesTruncated: boolean;
    can: CrmMailThreadCan;
}

const NOT_FOUND = () => notFound('Conversation not found.', { reason: 'CRM_MAIL_THREAD_NOT_FOUND' });

/** Names of the linked records the reader may see. */
async function linkedNames(db: PrismaTx, ctx: RequestContext, rows: ThreadRow[]) {
    const accountIds = [...new Set(rows.map((r) => r.accountId).filter((v): v is string => v !== null))];
    const personIds = [...new Set(rows.map((r) => r.personId).filter((v): v is string => v !== null))];
    const [accounts, people] = await Promise.all([
        accountIds.length === 0
            ? []
            : db.crmAccount.findMany({
                  where: { tenantId: ctx.tenantId, id: { in: accountIds }, ...visibleRecordWhere(ctx) },
                  select: { id: true, name: true },
                  take: accountIds.length,
              }),
        personIds.length === 0
            ? []
            : db.crmPerson.findMany({
                  where: { tenantId: ctx.tenantId, id: { in: personIds }, ...visiblePersonWhere(ctx) },
                  select: { id: true, fullName: true },
                  take: personIds.length,
              }),
    ]);
    return {
        accounts: new Map(accounts.map((a) => [a.id, a.name])),
        people: new Map(people.map((p) => [p.id, p.fullName])),
    };
}

function toItem(row: ThreadRow, names: Awaited<ReturnType<typeof linkedNames>>): CrmMailThreadItem {
    const accountName = row.accountId ? names.accounts.get(row.accountId) : undefined;
    const personName = row.personId ? names.people.get(row.personId) : undefined;
    return {
        id: row.id,
        connectionId: row.connectionId,
        connectionLabel: row.connection.connectionLabel,
        connectionRevoked: row.connection.revokedAt !== null,
        subject: row.threadSubject,
        visibility: row.visibility,
        privateReason: row.privateReason,
        status: row.status,
        assigneeUserId: row.assigneeUserId,
        account: row.accountId && accountName !== undefined ? { id: row.accountId, name: accountName } : null,
        person: row.personId && personName !== undefined ? { id: row.personId, name: personName } : null,
        linkedOutOfSight: (row.accountId !== null && accountName === undefined) || (row.personId !== null && personName === undefined),
        linkedAt: row.linkedAt,
        linkedByMember: row.linkedByUserId !== null,
        sharedAt: row.sharedAt,
        closedAt: row.closedAt,
        firstMessageAt: row.firstMessageAt,
        lastMessageAt: row.lastMessageAt,
        lastInboundAt: row.lastInboundAt,
        messageCount: row.messageCount,
        version: row.version,
    };
}

function canOf(ctx: RequestContext, row: ThreadRow): CrmMailThreadCan {
    const manager = holdsCrmKey(ctx, 'team_manage');
    return {
        take: row.assigneeUserId !== ctx.userId && (row.assigneeUserId === null || manager),
        assignOthers: manager,
        link: true,
        unlink: row.accountId !== null || row.personId !== null,
        close: row.status === 'OPEN',
        reopen: row.status === 'CLOSED',
        share: row.visibility === 'PRIVATE' && isCrmMailReviewer(ctx),
        reply:
            row.status === 'OPEN' &&
            mayReplyOnMailThread(ctx, row.assigneeUserId) &&
            row.connection.revokedAt === null &&
            row.connection.syncPausedAt === null &&
            row.connection.replyEnabledAt !== null,
    };
}

function viewWhere(ctx: RequestContext, view: CrmMailThreadView): Prisma.CrmMailThreadWhereInput {
    switch (view) {
        case 'inbox':
            return { visibility: 'SHARED', status: 'OPEN' };
        case 'mine':
            return { status: 'OPEN', assigneeUserId: ctx.userId };
        case 'unassigned':
            return { visibility: 'SHARED', status: 'OPEN', assigneeUserId: null };
        case 'review':
            return { visibility: 'PRIVATE', status: 'OPEN' };
        case 'closed':
            return { status: 'CLOSED' };
        case 'all':
            return {};
    }
}

export interface CrmMailThreadListQuery {
    view?: CrmMailThreadView;
    connectionId?: string;
    accountId?: string;
    personId?: string;
    limit?: number;
    cursor?: string;
}

/** The conversations the caller may see, newest activity first. */
export async function listCrmMailThreads(
    ctx: RequestContext,
    query: CrmMailThreadListQuery = {},
): Promise<{ items: CrmMailThreadItem[]; nextCursor: string | null }> {
    await assertCrm(ctx, 'view', 'CrmMailThread');
    const view = query.view ?? 'inbox';
    if (!(CRM_MAIL_THREAD_VIEWS as readonly string[]).includes(view)) {
        throw badRequest('Choose a view.', { reason: 'CRM_FIELD_INVALID', field: 'view' });
    }
    const take = Math.max(1, Math.min(CRM_MAIL_THREAD_PAGE_MAX, Math.trunc(query.limit ?? 50)));
    const filters: Prisma.CrmMailThreadWhereInput[] = [visibleMailThreadWhere(ctx), viewWhere(ctx, view)];
    if (query.connectionId !== undefined) filters.push({ connectionId: isRecordId(query.connectionId) ? query.connectionId : '-' });
    if (query.accountId !== undefined) filters.push({ accountId: isRecordId(query.accountId) ? query.accountId : '-' });
    if (query.personId !== undefined) filters.push({ personId: isRecordId(query.personId) ? query.personId : '-' });
    return runInTenantContext(ctx, async (db) => {
        const rows = await db.crmMailThread.findMany({
            where: { tenantId: ctx.tenantId, AND: filters },
            orderBy: [{ lastMessageAt: 'desc' }, { id: 'desc' }],
            take: take + 1,
            ...(query.cursor && isRecordId(query.cursor) ? { cursor: { id: query.cursor }, skip: 1 } : {}),
            select: threadSelect,
        });
        const page = rows.slice(0, take);
        const names = await linkedNames(db, ctx, page);
        const items = page.map((r) => toItem(r, names));
        return { items, nextCursor: rows.length > take ? items[items.length - 1].id : null };
    });
}

/** The inbox's mailbox filter caps here; a workspace has a handful. */
export const CRM_INBOX_MAILBOXES_MAX = 50;

export interface CrmInboxMailbox {
    id: string;
    label: string;
    /** Its grant was revoked: its conversations stay, without bodies. */
    revoked: boolean;
}

/**
 * The mailboxes whose conversations the caller sees (P08.2b): the ones that
 * name them, by label. A key sees none, as it sees no conversation. Nothing
 * else of the connection is read: the address, the grant and the sync state
 * stay the sales manager's page.
 */
export async function listCrmInboxMailboxes(ctx: RequestContext): Promise<CrmInboxMailbox[]> {
    await assertCrm(ctx, 'view', 'CrmMailThread');
    if (ctx.apiKeyId || !ctx.userId) return [];
    const userId = ctx.userId;
    return runInTenantContext(ctx, async (db) => {
        const rows = await db.crmChannelConnection.findMany({
            where: { tenantId: ctx.tenantId, kind: 'MAILBOX', assigneeUserIds: { has: userId } },
            orderBy: [{ connectionLabelKey: 'asc' }, { id: 'asc' }],
            take: CRM_INBOX_MAILBOXES_MAX,
            select: { id: true, connectionLabel: true, revokedAt: true },
        });
        return rows.map((r) => ({ id: r.id, label: r.connectionLabel, revoked: r.revokedAt !== null }));
    });
}

async function readVisibleThread(db: PrismaTx, ctx: RequestContext, threadId: string): Promise<ThreadRow> {
    if (!isRecordId(threadId)) throw NOT_FOUND();
    const row = await db.crmMailThread.findFirst({
        where: { tenantId: ctx.tenantId, id: threadId, ...visibleMailThreadWhere(ctx) },
        select: threadSelect,
    });
    if (!row) throw NOT_FOUND();
    return row;
}

function recipientsOf(value: string): string[] {
    try {
        const parsed: unknown = JSON.parse(value);
        return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : [];
    } catch {
        return [];
    }
}

async function detailOf(db: PrismaTx, ctx: RequestContext, row: ThreadRow): Promise<CrmMailThreadDetail> {
    const [names, messages, replies] = await Promise.all([
        linkedNames(db, ctx, [row]),
        db.crmMailMessage.findMany({
            where: { tenantId: ctx.tenantId, threadId: row.id },
            orderBy: [{ sentAt: 'asc' }, { id: 'asc' }],
            take: CRM_MAIL_MESSAGES_SHOWN + 1,
            select: {
                id: true,
                direction: true,
                senderAddress: true,
                recipientAddresses: true,
                messageSubject: true,
                messageBody: true,
                bodyRemovedAt: true,
                sentAt: true,
            },
        }),
        listCrmMailRepliesInTx(db, ctx, row.id),
    ]);
    return {
        ...toItem(row, names),
        messages: messages.slice(0, CRM_MAIL_MESSAGES_SHOWN).map((m) => ({
            id: m.id,
            direction: m.direction,
            sender: m.senderAddress,
            recipients: recipientsOf(m.recipientAddresses),
            subject: m.messageSubject,
            body: m.messageBody,
            bodyRemovedAt: m.bodyRemovedAt,
            sentAt: m.sentAt,
        })),
        messagesTruncated: messages.length > CRM_MAIL_MESSAGES_SHOWN,
        replies: replies.replies,
        repliesTruncated: replies.truncated,
        can: canOf(ctx, row),
    };
}

/** One conversation the caller may see, with its messages. */
export async function getCrmMailThread(ctx: RequestContext, threadId: string): Promise<CrmMailThreadDetail> {
    await assertCrm(ctx, 'view', 'CrmMailThread', isRecordId(threadId) ? threadId : '-');
    return runInTenantContext(ctx, async (db) => detailOf(db, ctx, await readVisibleThread(db, ctx, threadId)));
}

export interface CrmMailThreadCommandResult {
    thread: CrmMailThreadDetail;
    replayed: boolean;
}

function versionField(value: unknown): number {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
        throw badRequest('Name the version you read.', { reason: 'CRM_VERSION_INVALID', field: 'expectedVersion' });
    }
    return value;
}

/**
 * Run a command on a conversation the caller may see: answered as it is when
 * already in effect, refused when the version moved, else applied (version
 * by one) and recorded.
 */
async function command(
    ctx: RequestContext,
    threadId: string,
    expectedVersion: unknown,
    action: string,
    apply: (db: PrismaTx, row: ThreadRow) => Promise<Prisma.CrmMailThreadUpdateManyMutationInput | null>,
    details: (row: ThreadRow) => Record<string, unknown> = () => ({}),
): Promise<CrmMailThreadCommandResult> {
    await assertCrm(ctx, 'view', 'CrmMailThread', isRecordId(threadId) ? threadId : '-');
    const version = versionField(expectedVersion);
    return runInTenantContext(ctx, async (db) => {
        const row = await readVisibleThread(db, ctx, threadId);
        const data = await apply(db, row);
        if (data === null) return { thread: await detailOf(db, ctx, row), replayed: true };
        if (row.version !== version) throw staleVersion('CrmMailThread', row.version);
        const moved = await db.crmMailThread.updateMany({
            where: { tenantId: ctx.tenantId, id: row.id, version },
            data: { ...data, version: { increment: 1 } },
        });
        if (moved.count === 0) throw staleVersion('CrmMailThread', (await readVisibleThread(db, ctx, threadId)).version);
        const after = await readVisibleThread(db, ctx, threadId);
        await logEvent(db, ctx, {
            action,
            entityType: 'CrmMailThread',
            entityId: row.id,
            details: 'Inbox conversation changed',
            detailsJson: { category: 'custom', event: action.toLowerCase(), connectionId: row.connectionId, ...details(row) },
        });
        return { thread: await detailOf(db, ctx, after), replayed: false };
    });
}

/** Whether a member may be given this conversation: named by its mailbox, active, able to read it, and with a seat where seats are counted. */
async function assertAssignable(db: PrismaTx, ctx: RequestContext, row: ThreadRow, userId: string): Promise<void> {
    const refuse = () =>
        badRequest('That member cannot work this conversation.', { reason: 'CRM_MAIL_ASSIGNEE_NOT_ELIGIBLE', field: 'assigneeUserId' });
    if (!isRecordId(userId) || !row.connection.assigneeUserIds.includes(userId)) throw refuse();
    const member = await db.tenantMembership.findFirst({
        where: { tenantId: ctx.tenantId, userId, status: 'ACTIVE' },
        select: {
            role: true,
            restrictedAccess: true,
            customRole: { select: { permissionsJson: true, baseRole: true } },
        },
    });
    if (!member) throw refuse();
    const crm = permissionsForMembership(member).crm;
    if (!crm.view || (row.visibility === 'PRIVATE' && !crm.mail_review)) throw refuse();
    await assertSeatsInTx(db, ctx, 'CRM', [userId], refuse());
}

/**
 * Give the conversation to a member (`null`: nobody). Anybody who sees it may
 * take an unassigned one or leave their own; anything else is a manager's.
 */
export async function assignCrmMailThread(
    ctx: RequestContext,
    threadId: string,
    input: { expectedVersion: number; assigneeUserId: string | null },
): Promise<CrmMailThreadCommandResult> {
    if (input.assigneeUserId !== null && typeof input.assigneeUserId !== 'string') {
        throw badRequest('Name the member by their id.', { reason: 'CRM_FIELD_INVALID', field: 'assigneeUserId' });
    }
    const target = input.assigneeUserId;
    return command(
        ctx,
        threadId,
        input.expectedVersion,
        'CRM_MAIL_THREAD_ASSIGNED',
        async (db, row) => {
            if (row.assigneeUserId === target) return null;
            const own = (target === ctx.userId && row.assigneeUserId === null) || (target === null && row.assigneeUserId === ctx.userId);
            if (!own) await assertMayAssignMailToOthers(ctx, row.id);
            if (target !== null) await assertAssignable(db, ctx, row, target);
            return { assigneeUserId: target };
        },
        () => ({ assigned: target !== null }),
    );
}

/**
 * Link the conversation to an account and/or a person the caller may see. A
 * shared conversation is never linked to a private record. Leaves the
 * messages as they are.
 */
export async function linkCrmMailThread(
    ctx: RequestContext,
    threadId: string,
    input: { expectedVersion: number; accountId?: string | null; personId?: string | null },
): Promise<CrmMailThreadCommandResult> {
    if (input.accountId === undefined && input.personId === undefined) {
        throw badRequest('Name an account or a person.', { reason: 'CRM_FIELD_REQUIRED', field: 'accountId' });
    }
    return command(
        ctx,
        threadId,
        input.expectedVersion,
        'CRM_MAIL_THREAD_LINKED',
        async (db, row) => {
            const accountId = input.accountId === undefined ? row.accountId : input.accountId;
            const personId = input.personId === undefined ? row.personId : input.personId;
            if (accountId === null && personId === null) {
                throw badRequest('Name an account or a person.', { reason: 'CRM_FIELD_REQUIRED', field: 'accountId' });
            }
            if (accountId === row.accountId && personId === row.personId) return null;
            if (accountId !== null && accountId !== row.accountId) {
                const account = isRecordId(accountId)
                    ? await db.crmAccount.findFirst({
                          where: { tenantId: ctx.tenantId, id: accountId, ...visibleRecordWhere(ctx) },
                          select: { visibility: true },
                      })
                    : null;
                if (!account) throw notFound('Account not found.', { reason: 'CRM_ACCOUNT_NOT_FOUND' });
                if (account.visibility === 'PRIVATE' && row.visibility === 'SHARED') throw privateRecord();
            }
            if (personId !== null && personId !== row.personId) {
                const person = isRecordId(personId)
                    ? await db.crmPerson.findFirst({
                          where: { tenantId: ctx.tenantId, id: personId, ...visiblePersonWhere(ctx) },
                          select: { visibility: true },
                      })
                    : null;
                if (!person) throw notFound('Person not found.', { reason: 'CRM_PERSON_NOT_FOUND' });
                if (person.visibility === 'PRIVATE' && row.visibility === 'SHARED') throw privateRecord();
            }
            return { accountId, personId, linkedAt: new Date(), linkedByUserId: ctx.userId ?? null };
        },
        () => ({ linked: true }),
    );
}

const privateRecord = () =>
    new ConflictError('A shared conversation is not linked to a private record.', { reason: 'CRM_MAIL_THREAD_PRIVATE_RECORD' });

/** Unlink the conversation from its account and person; the messages stay as they are. */
export async function unlinkCrmMailThread(
    ctx: RequestContext,
    threadId: string,
    input: { expectedVersion: number },
): Promise<CrmMailThreadCommandResult> {
    return command(ctx, threadId, input.expectedVersion, 'CRM_MAIL_THREAD_UNLINKED', async (_db, row) => {
        if (row.accountId === null && row.personId === null) return null;
        return { accountId: null, personId: null, linkedAt: null, linkedByUserId: null };
    });
}

/** Close the conversation; a customer writing again reopens it. */
export async function closeCrmMailThread(
    ctx: RequestContext,
    threadId: string,
    input: { expectedVersion: number },
): Promise<CrmMailThreadCommandResult> {
    return command(ctx, threadId, input.expectedVersion, 'CRM_MAIL_THREAD_CLOSED', async (_db, row) => {
        if (row.status === 'CLOSED') return null;
        return { status: 'CLOSED', closedAt: new Date(), closedByUserId: ctx.userId ?? null };
    });
}

/** Reopen a closed conversation. */
export async function reopenCrmMailThread(
    ctx: RequestContext,
    threadId: string,
    input: { expectedVersion: number },
): Promise<CrmMailThreadCommandResult> {
    return command(ctx, threadId, input.expectedVersion, 'CRM_MAIL_THREAD_REOPENED', async (_db, row) => {
        if (row.status === 'OPEN') return null;
        return { status: 'OPEN', closedAt: null, closedByUserId: null };
    });
}

/**
 * A reviewer of private mail moves a private conversation into the shared
 * inbox. A later message from a private or ambiguous address moves it back.
 */
export async function shareCrmMailThread(
    ctx: RequestContext,
    threadId: string,
    input: { expectedVersion: number },
): Promise<CrmMailThreadCommandResult> {
    return command(
        ctx,
        threadId,
        input.expectedVersion,
        'CRM_MAIL_THREAD_SHARED',
        async (db, row) => {
            if (row.visibility === 'SHARED') return null;
            await assertCrmMailReviewer(ctx, row.id);
            if (row.accountId || row.personId) {
                const [account, person] = await Promise.all([
                    row.accountId
                        ? db.crmAccount.findFirst({ where: { tenantId: ctx.tenantId, id: row.accountId }, select: { visibility: true } })
                        : null,
                    row.personId
                        ? db.crmPerson.findFirst({ where: { tenantId: ctx.tenantId, id: row.personId }, select: { visibility: true } })
                        : null,
                ]);
                if (account?.visibility === 'PRIVATE' || person?.visibility === 'PRIVATE') throw privateRecord();
            }
            return { visibility: 'SHARED', privateReason: null, sharedAt: new Date(), sharedByUserId: ctx.userId ?? null };
        },
        (row) => ({ privateReason: row.privateReason }),
    );
}
