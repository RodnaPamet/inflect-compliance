/**
 * Read-only bank feeds (Inflect Business P20.1b).
 *
 * A feed reads ONE bank account under a recorded consent: who agreed, the
 * bank's reference for it, the one scope there is (read transactions) and the
 * day it ends, at most 180 days on. It starts no payment and never holds a
 * bank user's credentials. Connecting one takes the approver's key; reading
 * it, pausing and revoking are the accountant's, always as a person.
 *
 * A read asks the provider outside any transaction and writes each page in
 * one of its own, under the account's lock and the connection's row lock,
 * after asking again: still live, not paused, the same epoch and the same
 * cursor. The statement, its movements, the checkpoint and the cursor commit
 * together, so an interrupted read leaves either all of a page or none of it,
 * and a consent revoked during a read stops everything after it. A page read
 * twice answers with the statement it already made.
 *
 * Pages must follow each other: a page whose opening balance is not the
 * closing balance read before it leaves a GAP. The page is kept, its
 * checkpoint is unverified and the feed stops until a person rolls the cursor
 * back to a verified checkpoint or accepts the gap as it is.
 *
 * `ERP_BANK_FEEDS_ACTIVE` is the brake. Only the synthetic bank is built.
 *
 * @module usecases/erp/bank-feeds
 */
import type { Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent, type AuditEventDetails } from '@/app-layer/events/audit';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { sanitizePlainText } from '@/lib/security/sanitize';
import { dateAsDay, dayAsDate, isCalendarDay } from '@/lib/erp/books';
import { daysBetween } from '@/lib/erp/open-items';
import { minorAsText } from '@/lib/erp/ledger';
import { ERP_BANK_FEEDS_ACTIVE } from '@/lib/erp/bank-brake';
import {
    BANK_CONSENT_MAX_DAYS,
    BANK_FEED_PROVIDERS,
    BANK_FEED_SCOPE,
    readFeedPage,
    type BankFeedAnswer,
    type BankFeedFailure,
    type BankFeedPage,
    type BankFeedProviderName,
    type BankFeedResult,
} from '@/lib/erp/bank-feed/contract';
import { bankFeedAdapterFor } from '@/lib/erp/bank-feed/resolve';
import { assertBankAccountActive, bankIdentifierHash, lockBankAccount, readBankAccount, readBankBook } from './bank-accounts';
import { ERP_BANK_STATEMENT_TX_TIMEOUT_MS, recordStatementInTx } from './bank-statements';
import { assertErpBank, assertErpBankPerson, erpFingerprint, erpStaleVersion, isErpRecordId } from './policy';

/** Pages one read takes at most; more waits for the next. */
export const ERP_BANK_FEED_PAGES_MAX = 10;

export type ErpBankFeedOutcome =
    | 'CAUGHT_UP' | 'MORE_TO_READ' | 'GAP' | 'FAILED' | 'UNREADABLE' | 'ACCOUNT_MISMATCH' | 'CONSENT_EXPIRED' | 'REVOKED'
    /** Something moved during the read (a pause, a roll-back, another read): nothing more was written. */
    | 'INTERRUPTED';

const feedSelect = {
    id: true, bookId: true, bankAccountId: true, feedProvider: true, consentScope: true, consentReference: true, consentedByUserId: true,
    consentedAt: true, consentExpiresOn: true, syncCursor: true, syncEpoch: true, lastSyncAt: true, lastSyncOutcome: true, lastSuccessAt: true,
    gapCheckpointId: true, pausedAt: true, revokedAt: true, revokedByUserId: true, revocationCode: true, version: true, createdAt: true,
} satisfies Prisma.ErpBankFeedConnectionSelect;
type FeedRow = Prisma.ErpBankFeedConnectionGetPayload<{ select: typeof feedSelect }>;

const checkpointSelect = {
    id: true, sequence: true, cursorAfter: true, statementId: true, throughDay: true, closingMinor: true, verified: true, gapMinor: true,
    acceptedAt: true, acceptedByUserId: true, rolledBackAt: true, createdAt: true,
} satisfies Prisma.ErpBankFeedCheckpointSelect;
type CheckpointRow = Prisma.ErpBankFeedCheckpointGetPayload<{ select: typeof checkpointSelect }>;

function audit(event: string, details: Record<string, unknown>): AuditEventDetails {
    return { category: 'custom', event, ...details };
}

function invalid(field: string, message: string, reason = 'ERP_FIELD_INVALID'): never {
    throw badRequest(message, { reason, field });
}

/** A checkpoint the cursor may stand on: verified, or a gap a person accepted, and not rolled back. */
function standable(c: CheckpointRow): boolean {
    return c.rolledBackAt === null && (c.verified || c.acceptedAt !== null);
}

function today(): string {
    return new Date().toISOString().slice(0, 10);
}

function feedView(f: FeedRow, checkpoints: readonly CheckpointRow[] = []) {
    const expiresOn = dateAsDay(f.consentExpiresOn);
    const live = f.revokedAt === null;
    return {
        id: f.id, bookId: f.bookId, bankAccountId: f.bankAccountId, provider: f.feedProvider,
        consent: {
            scope: f.consentScope, reference: f.consentReference, consentedByUserId: f.consentedByUserId, consentedAt: f.consentedAt,
            expiresOn, expired: expiresOn < today(),
        },
        lastRead: f.lastSyncAt ? { at: f.lastSyncAt, outcome: f.lastSyncOutcome } : null,
        /** The last read that ended with every page following the one before. */
        lastSuccessAt: f.lastSuccessAt,
        gapCheckpointId: f.gapCheckpointId, paused: f.pausedAt !== null,
        revoked: f.revokedAt ? { at: f.revokedAt, byUserId: f.revokedByUserId, code: f.revocationCode } : null,
        version: f.version, createdAt: f.createdAt,
        checkpoints: checkpoints.map((c) => ({
            id: c.id, sequence: c.sequence, statementId: c.statementId, throughDay: dateAsDay(c.throughDay), closing: minorAsText(c.closingMinor),
            verified: c.verified, gap: c.gapMinor === null ? null : minorAsText(c.gapMinor), acceptedAt: c.acceptedAt,
            rolledBackAt: c.rolledBackAt, canRollBackTo: live && standable(c),
        })),
        can: {
            read: live && f.pausedAt === null && f.gapCheckpointId === null && ERP_BANK_FEEDS_ACTIVE,
            pause: live && f.pausedAt === null, resume: live && f.pausedAt !== null, revoke: live, settleGap: live && f.gapCheckpointId !== null,
        },
    };
}
export type ErpBankFeedView = ReturnType<typeof feedView>;

async function readFeed(db: PrismaTx, ctx: RequestContext, feedId: string): Promise<FeedRow> {
    if (!isErpRecordId(feedId)) throw notFound('Bank feed not found.');
    const row = await db.erpBankFeedConnection.findFirst({ where: { id: feedId, tenantId: ctx.tenantId }, select: feedSelect });
    if (!row) throw notFound('Bank feed not found.');
    return row;
}

async function readCheckpoints(db: PrismaTx, ctx: RequestContext, connectionId: string): Promise<CheckpointRow[]> {
    return db.erpBankFeedCheckpoint.findMany({ where: { tenantId: ctx.tenantId, connectionId }, select: checkpointSelect, orderBy: { sequence: 'desc' }, take: 50 });
}

async function fullView(db: PrismaTx, ctx: RequestContext, feedId: string) {
    return feedView(await readFeed(db, ctx, feedId), await readCheckpoints(db, ctx, feedId));
}

function assertLive(f: FeedRow): void {
    if (f.revokedAt) throw new ConflictError('This bank feed was revoked.', { reason: 'ERP_BANK_FEED_REVOKED' });
}

/** The account's lock, then the connection's row: every write to a feed takes both, in this order. */
async function lockFeed(db: PrismaTx, ctx: RequestContext, feedId: string): Promise<FeedRow> {
    const first = await readFeed(db, ctx, feedId);
    await lockBankAccount(db, first.bankAccountId);
    await db.$queryRawUnsafe('SELECT "id" FROM "ErpBankFeedConnection" WHERE "tenantId" = $1 AND "id" = $2 FOR UPDATE', ctx.tenantId, feedId);
    return readFeed(db, ctx, feedId);
}

// ─── Connecting and reading back ──────────────────────────────────────────

export interface ErpBankFeedInput {
    provider: string;
    /** The bank's reference for the consent. */
    consentReference: string;
    /** The consent's last day, at most 180 days on. */
    consentExpiresOn: string;
}

/**
 * Connect a feed to a bank account under a consent. Takes the approver's key:
 * giving a provider access to the bank's data is not the bookkeeper's.
 */
export async function connectErpBankFeed(ctx: RequestContext, bankAccountId: string, input: ErpBankFeedInput) {
    await assertErpBankPerson(ctx, 'accounting_approve', 'ErpBankAccount', bankAccountId);
    if (!ERP_BANK_FEEDS_ACTIVE) feedsPaused();
    if (!(BANK_FEED_PROVIDERS as readonly string[]).includes(input.provider)) invalid('provider', 'That bank feed provider is not available.', 'ERP_BANK_FEED_PROVIDER');
    const provider = input.provider as BankFeedProviderName;
    const consentReference = typeof input.consentReference === 'string' ? sanitizePlainText(input.consentReference).trim() : '';
    if (consentReference.length < 1 || consentReference.length > 120) invalid('consentReference', 'Give the bank\'s reference for the consent, up to 120 characters.');
    if (!isCalendarDay(input.consentExpiresOn)) invalid('consentExpiresOn', 'A day is YYYY-MM-DD.');
    const days = daysBetween(today(), input.consentExpiresOn);
    if (days < 1 || days > BANK_CONSENT_MAX_DAYS) invalid('consentExpiresOn', 'A consent to read ends within 180 days.', 'ERP_BANK_CONSENT_DAYS');

    const precheck = async (db: PrismaTx) => {
        const account = await readBankAccount(db, ctx, bankAccountId);
        assertBankAccountActive(account);
        const live = await db.erpBankFeedConnection.findFirst({ where: { tenantId: ctx.tenantId, bankAccountId, revokedAt: null }, select: { id: true } });
        if (live) throw new ConflictError('This bank account already has a feed. Revoke it before connecting another.', { reason: 'ERP_BANK_FEED_EXISTS', feedId: live.id });
        return account;
    };
    const { account, identifier } = await runInTenantContext(ctx, async (db) => {
        const found = await precheck(db);
        const secret = await db.erpBankAccount.findFirst({ where: { id: bankAccountId, tenantId: ctx.tenantId }, select: { bankIdentifier: true } });
        return { account: found, identifier: secret?.bankIdentifier ?? '' };
    });
    const adapter = bankFeedAdapterFor(provider);
    const grant = await adapter.authorize({ identifier, currency: account.currency, scope: BANK_FEED_SCOPE, consentReference, validUntil: input.consentExpiresOn });
    if (!grant.ok) throw new ConflictError('The bank did not grant that access.', { reason: 'ERP_BANK_FEED_REFUSED', failure: grant.failure });
    if (grant.value.scope !== BANK_FEED_SCOPE) {
        await adapter.revoke(grant.value.token);
        throw new ConflictError('The bank did not grant that access.', { reason: 'ERP_BANK_FEED_REFUSED', failure: 'REFUSED' });
    }
    try {
        return await runInTenantContext(ctx, async (db) => {
            await lockBankAccount(db, bankAccountId);
            await precheck(db);
            const row = await db.erpBankFeedConnection.create({
                data: {
                    tenantId: ctx.tenantId, bookId: account.bookId, bankAccountId, feedProvider: provider, feedGrantToken: grant.value.token,
                    consentScope: BANK_FEED_SCOPE, consentReference, consentedByUserId: ctx.userId as string, consentExpiresOn: dayAsDate(input.consentExpiresOn),
                },
                select: { id: true },
            });
            await logEvent(db, ctx, {
                action: 'ERP_BANK_FEED_CONNECTED', entityType: 'ErpBankFeedConnection', entityId: row.id,
                detailsJson: audit('erp_bank_feed_connected', { bankAccountId, provider, scope: BANK_FEED_SCOPE, consentExpiresOn: input.consentExpiresOn }),
            });
            return fullView(db, ctx, row.id);
        });
    } catch (err) {
        // The consent was given for a feed that was not recorded: give it back.
        await adapter.revoke(grant.value.token);
        throw err;
    }
}

export async function listErpBankFeeds(ctx: RequestContext, bookId: string) {
    await assertErpBank(ctx, 'view', 'ErpBook', bookId);
    return runInTenantContext(ctx, async (db) => {
        await readBankBook(db, ctx, bookId);
        const rows = await db.erpBankFeedConnection.findMany({
            where: { tenantId: ctx.tenantId, bookId }, select: feedSelect, orderBy: [{ revokedAt: { sort: 'desc', nulls: 'first' } }, { createdAt: 'desc' }, { id: 'asc' }], take: 100,
        });
        return { bookId, active: ERP_BANK_FEEDS_ACTIVE, items: rows.map((r) => feedView(r)) };
    });
}

export async function getErpBankFeed(ctx: RequestContext, feedId: string) {
    await assertErpBank(ctx, 'view', 'ErpBankFeedConnection', feedId);
    return runInTenantContext(ctx, (db) => fullView(db, ctx, feedId));
}

function feedsPaused(): never {
    throw new ConflictError('Reading bank feeds is paused. Statement files still import.', { reason: 'ERP_BANK_FEEDS_PAUSED' });
}

// ─── Reading a feed ───────────────────────────────────────────────────────

export interface ErpBankFeedRead {
    outcome: ErpBankFeedOutcome;
    failure: BankFeedFailure | null;
    /** Statements recorded, and pages already held. */
    statements: number;
    replayed: number;
    counts: { new: number; same: number; review: number };
    /** The cursor had expired, so the read began again from the start. */
    restarted: boolean;
    feed: ErpBankFeedView;
}

/** What one page did to the feed. */
type PageCommit = { state: 'KEPT'; replayed: boolean; verified: boolean; counts: ErpBankFeedRead['counts'] } | { state: 'MOVED' } | { state: 'REVOKED' };

async function commitPage(ctx: RequestContext, read: FeedRow, from: string | null, page: BankFeedPage, answer: BankFeedAnswer): Promise<PageCommit> {
    return runInTenantContext(ctx, async (db) => {
        const now = await lockFeed(db, ctx, read.id);
        if (now.revokedAt) return { state: 'REVOKED' as const };
        if (now.pausedAt || now.gapCheckpointId || now.syncEpoch !== read.syncEpoch || now.syncCursor !== read.syncCursor) return { state: 'MOVED' as const };
        const account = await readBankAccount(db, ctx, now.bankAccountId);
        if (account.accountStatus !== 'ACTIVE') return { state: 'MOVED' as const };
        const checkpoints = await readCheckpoints(db, ctx, now.id);
        const last = checkpoints.find(standable) ?? null;
        const sequence = (checkpoints[0]?.sequence ?? 0) + 1;
        const recorded = await recordStatementInTx(db, ctx, account, {
            source: 'FEED', periodFrom: page.fromDay, periodTo: page.toDay, openingMinor: page.openingMinor, closingMinor: page.closingMinor, entries: page.entries,
        }, {
            statementKey: `feed:${now.id}:${sequence}`, commandHash: erpFingerprint({ feed: now.id, sequence, after: from }), feedConnectionId: now.id,
        });
        // Balances are the evidence, also for a page read before: a gap that
        // was rolled back is still a gap when the bank answers the same again.
        // Only a read from the start goes over days already read, and it is
        // settled line by line.
        const follows = last === null || page.openingMinor === last.closingMinor || (from === null && page.fromDay <= dateAsDay(last.throughDay));
        const checkpoint = await db.erpBankFeedCheckpoint.create({
            data: {
                tenantId: ctx.tenantId, connectionId: now.id, sequence, cursorAfter: answer.nextCursor, statementId: recorded.statement.id,
                throughDay: dayAsDate(page.toDay), closingMinor: page.closingMinor, verified: follows,
                gapMinor: follows ? null : page.openingMinor - (last?.closingMinor ?? 0),
            },
            select: { id: true },
        });
        const moved = await db.erpBankFeedConnection.updateMany({
            where: { id: now.id, tenantId: ctx.tenantId, revokedAt: null, syncEpoch: read.syncEpoch, syncCursor: read.syncCursor },
            data: { syncCursor: answer.nextCursor, ...(follows ? {} : { gapCheckpointId: checkpoint.id, version: { increment: 1 } }) },
        });
        if (moved.count !== 1) throw new ConflictError('The feed moved while it was read.', { reason: 'ERP_BANK_FEED_MOVED' });
        if (!follows) {
            await logEvent(db, ctx, {
                action: 'ERP_BANK_FEED_GAP_FOUND', entityType: 'ErpBankFeedConnection', entityId: now.id,
                detailsJson: audit('erp_bank_feed_gap_found', { bankAccountId: now.bankAccountId, checkpointId: checkpoint.id, statementId: recorded.statement.id, gap: minorAsText(page.openingMinor - (last?.closingMinor ?? 0)) }),
            });
        }
        return { state: 'KEPT' as const, replayed: recorded.replayed, verified: follows, counts: recorded.counts };
    }, { timeout: ERP_BANK_STATEMENT_TX_TIMEOUT_MS });
}

/** Record how a read ended. Only a read with every page verified moves the last successful refresh. */
async function finish(ctx: RequestContext, feedId: string, outcome: Exclude<ErpBankFeedOutcome, 'INTERRUPTED'>, at: Date): Promise<void> {
    await runInTenantContext(ctx, async (db) => {
        const revokedByProvider = outcome === 'REVOKED';
        const moved = await db.erpBankFeedConnection.updateMany({
            where: { id: feedId, tenantId: ctx.tenantId, revokedAt: null },
            data: {
                lastSyncAt: at, lastSyncOutcome: outcome, ...(outcome === 'CAUGHT_UP' || outcome === 'MORE_TO_READ' ? { lastSuccessAt: at } : {}),
                ...(revokedByProvider ? { revokedAt: at, revocationCode: 'BY_PROVIDER', feedGrantToken: null, version: { increment: 1 } } : {}),
            },
        });
        if (moved.count === 0) return;
        await logEvent(db, ctx, {
            action: revokedByProvider ? 'ERP_BANK_FEED_REVOKED' : 'ERP_BANK_FEED_READ', entityType: 'ErpBankFeedConnection', entityId: feedId,
            detailsJson: audit(revokedByProvider ? 'erp_bank_feed_revoked' : 'erp_bank_feed_read', { outcome }),
        });
    });
}

/** Read what the bank has since the cursor, page by page. */
export async function readErpBankFeed(ctx: RequestContext, feedId: string): Promise<ErpBankFeedRead> {
    await assertErpBankPerson(ctx, 'accounting_manage', 'ErpBankFeedConnection', feedId);
    if (!ERP_BANK_FEEDS_ACTIVE) feedsPaused();
    const at = new Date();
    const start = await runInTenantContext(ctx, async (db) => {
        const feed = await readFeed(db, ctx, feedId);
        assertLive(feed);
        if (feed.pausedAt) throw new ConflictError('This bank feed is paused.', { reason: 'ERP_BANK_FEED_PAUSED' });
        if (feed.gapCheckpointId) throw new ConflictError('This feed has a gap. Roll it back to a verified checkpoint, or accept the gap.', { reason: 'ERP_BANK_FEED_GAP_OPEN', checkpointId: feed.gapCheckpointId });
        const secret = await db.erpBankFeedConnection.findFirst({ where: { id: feedId, tenantId: ctx.tenantId }, select: { feedGrantToken: true } });
        const account = await db.erpBankAccount.findFirst({ where: { id: feed.bankAccountId, tenantId: ctx.tenantId }, select: { bankIdentifierHash: true, currency: true, accountStatus: true } });
        if (!account) throw notFound('Bank account not found.');
        assertBankAccountActive(account);
        return { feed, token: secret?.feedGrantToken ?? '', account };
    });
    const result = { statements: 0, replayed: 0, counts: { new: 0, same: 0, review: 0 }, restarted: false };
    const end = async (outcome: ErpBankFeedOutcome, failure: BankFeedFailure | null = null): Promise<ErpBankFeedRead> => {
        if (outcome !== 'INTERRUPTED') await finish(ctx, feedId, outcome, at);
        return { outcome, failure, ...result, feed: await runInTenantContext(ctx, (db) => fullView(db, ctx, feedId)) };
    };
    // A consent that has ended is not used, not even to ask.
    if (dateAsDay(start.feed.consentExpiresOn) < today()) return end('CONSENT_EXPIRED');

    const adapter = bankFeedAdapterFor(start.feed.feedProvider as BankFeedProviderName);
    let feed = start.feed;
    let from = feed.syncCursor;
    for (let pages = 0; pages < ERP_BANK_FEED_PAGES_MAX;) {
        let answer: BankFeedResult<BankFeedAnswer>;
        try {
            answer = await adapter.readPage(start.token, from);
        } catch {
            answer = { ok: false, failure: 'UNAVAILABLE' };
        }
        if (!answer.ok) {
            if (answer.failure === 'CURSOR_EXPIRED' && from !== null && !result.restarted) {
                result.restarted = true;
                from = null;
                continue;
            }
            return end(answer.failure === 'GRANT_REVOKED' ? 'REVOKED' : 'FAILED', answer.failure);
        }
        if (answer.value.page === null) return end('CAUGHT_UP');
        const page = readFeedPage(answer.value.page);
        if (!page) return end('UNREADABLE');
        if (bankIdentifierHash(page.accountIdentifier) !== start.account.bankIdentifierHash || page.currency !== start.account.currency) return end('ACCOUNT_MISMATCH');
        let committed: PageCommit;
        try {
            committed = await commitPage(ctx, feed, from, page, answer.value);
        } catch (err) {
            // A page that does not add up, or names one transaction twice, is
            // the bank's to mend: nothing of it is kept and the cursor stays.
            const reason = (err as { details?: { reason?: string } }).details?.reason;
            if (reason === 'ERP_BANK_STATEMENT_UNBALANCED' || reason === 'ERP_BANK_ID_REPEATED' || reason === 'ERP_BANK_LINE_OUTSIDE' || reason === 'ERP_FIELD_INVALID') return end('UNREADABLE');
            if (reason === 'ERP_BANK_FEED_MOVED') return end('INTERRUPTED');
            throw err;
        }
        if (committed.state !== 'KEPT') return end('INTERRUPTED');
        if (committed.replayed) result.replayed++;
        else {
            result.statements++;
            for (const k of ['new', 'same', 'review'] as const) result.counts[k] += committed.counts[k];
        }
        if (!committed.verified) return end('GAP');
        feed = { ...feed, syncCursor: answer.value.nextCursor };
        from = answer.value.nextCursor;
        pages++;
        if (!answer.value.more) return end('CAUGHT_UP');
    }
    return end('MORE_TO_READ');
}

// ─── Pausing, revoking and settling a gap ─────────────────────────────────

/** Change a live feed under its locks, naming the version read. */
async function changeFeed(
    ctx: RequestContext,
    feedId: string,
    expectedVersion: number,
    change: (db: PrismaTx, feed: FeedRow) => Promise<{ data: Prisma.ErpBankFeedConnectionUpdateManyMutationInput; action: string; event: string; details: Record<string, unknown> }>,
) {
    return runInTenantContext(ctx, async (db) => {
        const feed = await lockFeed(db, ctx, feedId);
        assertLive(feed);
        if (feed.version !== expectedVersion) throw erpStaleVersion('bank feed', await fullView(db, ctx, feedId));
        const { data, action, event, details } = await change(db, feed);
        await db.erpBankFeedConnection.updateMany({
            where: { id: feedId, tenantId: ctx.tenantId, version: feed.version, revokedAt: null }, data: { ...data, version: { increment: 1 } },
        });
        await logEvent(db, ctx, { action, entityType: 'ErpBankFeedConnection', entityId: feedId, detailsJson: audit(event, { bankAccountId: feed.bankAccountId, ...details }) });
        return fullView(db, ctx, feedId);
    });
}

export async function pauseErpBankFeed(ctx: RequestContext, feedId: string, input: { expectedVersion: number; paused: boolean }) {
    await assertErpBankPerson(ctx, 'accounting_manage', 'ErpBankFeedConnection', feedId);
    return changeFeed(ctx, feedId, input.expectedVersion, async () => ({
        data: { pausedAt: input.paused ? new Date() : null, pausedByUserId: input.paused ? (ctx.userId as string) : null, syncEpoch: { increment: 1 } },
        action: input.paused ? 'ERP_BANK_FEED_PAUSED' : 'ERP_BANK_FEED_RESUMED', event: input.paused ? 'erp_bank_feed_paused' : 'erp_bank_feed_resumed', details: {},
    }));
}

/**
 * Revoke a feed: here first, with its token cleared, so nothing reads through
 * it from that moment; then at the provider, whose answer is reported. Final:
 * reading the account again is a new consent. Statements stay.
 */
export async function revokeErpBankFeed(ctx: RequestContext, feedId: string, input: { expectedVersion: number }) {
    await assertErpBankPerson(ctx, 'accounting_manage', 'ErpBankFeedConnection', feedId);
    const secret = await runInTenantContext(ctx, async (db) => {
        await readFeed(db, ctx, feedId);
        return db.erpBankFeedConnection.findFirst({ where: { id: feedId, tenantId: ctx.tenantId }, select: { feedGrantToken: true, feedProvider: true } });
    });
    const feed = await changeFeed(ctx, feedId, input.expectedVersion, async () => ({
        data: { revokedAt: new Date(), revokedByUserId: ctx.userId as string, revocationCode: 'BY_PERSON', feedGrantToken: null },
        action: 'ERP_BANK_FEED_REVOKED', event: 'erp_bank_feed_revoked', details: {},
    }));
    let providerReleased = false;
    if (secret?.feedGrantToken) {
        try {
            const answer = await bankFeedAdapterFor(secret.feedProvider as BankFeedProviderName).revoke(secret.feedGrantToken);
            providerReleased = answer.ok || answer.failure === 'GRANT_REVOKED';
        } catch {
            providerReleased = false;
        }
    }
    return { feed, providerReleased };
}

/**
 * Settle a feed's cursor. `ROLL_BACK` returns it to a verified (or accepted)
 * checkpoint, or to the start when none is named: the days after it are read
 * again, and what is already held is recognised, not repeated. `ACCEPT_GAP`
 * keeps the page that did not follow and reads on; it takes the approver's
 * key, because the money between the two balances stays unexplained.
 */
export async function settleErpBankFeed(
    ctx: RequestContext,
    feedId: string,
    input: { expectedVersion: number; action: 'ROLL_BACK' | 'ACCEPT_GAP'; checkpointId?: string | null },
) {
    await assertErpBankPerson(ctx, input.action === 'ACCEPT_GAP' ? 'accounting_approve' : 'accounting_manage', 'ErpBankFeedConnection', feedId);
    return changeFeed(ctx, feedId, input.expectedVersion, async (db, feed) => {
        const checkpoints = await readCheckpoints(db, ctx, feedId);
        if (input.action === 'ACCEPT_GAP') {
            const gap = checkpoints.find((c) => c.id === feed.gapCheckpointId);
            if (!gap) throw new ConflictError('This feed has no gap to accept.', { reason: 'ERP_BANK_FEED_NO_GAP' });
            await db.erpBankFeedCheckpoint.updateMany({
                where: { id: gap.id, tenantId: ctx.tenantId, acceptedAt: null }, data: { acceptedAt: new Date(), acceptedByUserId: ctx.userId as string },
            });
            return { data: { gapCheckpointId: null, syncEpoch: { increment: 1 } }, action: 'ERP_BANK_FEED_GAP_ACCEPTED', event: 'erp_bank_feed_gap_accepted', details: { checkpointId: gap.id, gap: minorAsText(gap.gapMinor ?? 0) } };
        }
        const target = input.checkpointId ? checkpoints.find((c) => c.id === input.checkpointId) : null;
        if (input.checkpointId && (!target || !standable(target))) {
            throw new ConflictError('The cursor goes back only to a verified checkpoint of this feed.', { reason: 'ERP_BANK_CHECKPOINT_UNVERIFIED' });
        }
        await db.erpBankFeedCheckpoint.updateMany({
            where: { tenantId: ctx.tenantId, connectionId: feedId, rolledBackAt: null, sequence: { gt: target?.sequence ?? 0 } }, data: { rolledBackAt: new Date() },
        });
        return {
            data: { syncCursor: target?.cursorAfter ?? null, gapCheckpointId: null, syncEpoch: { increment: 1 } },
            action: 'ERP_BANK_FEED_ROLLED_BACK', event: 'erp_bank_feed_rolled_back', details: { checkpointId: target?.id ?? null, sequence: target?.sequence ?? 0 },
        };
    });
}
