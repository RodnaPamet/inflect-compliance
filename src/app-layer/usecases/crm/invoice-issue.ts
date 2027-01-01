/**
 * Issuing an accepted quote's invoice through an accounting connection, and
 * reconciling an attempt whose outcome is unknown (Inflect Business P07.3a).
 * Everything here is a finance reviewer's: a person holding
 * `crm.finance_review`, never a key.
 *
 * ISSUING (`issueCrmInvoiceIntent`) writes the ATTEMPT before anything is
 * sent: its number, the request's hash, the tag sent with it
 * (`inflect:<id>`), who and when, in state DISPATCHING. The first attempt
 * fixes the intent's issuer to that connection (QUEUED -> ISSUING) in the
 * same transaction, so a handoff, a typed reference or another connection
 * can no longer reach it. Only then is the request sent, outside any
 * transaction. What came back settles the attempt (`src/lib/crm/accounting/
 * issue.ts`): ACCEPTED only when the book named an invoice and CRM read it
 * back with the intent's currency and gross (the invoice link is written and
 * the intent LINKED in the same transaction); REFUSED when the book refused
 * plainly; NOT_SENT when the request never left; UNKNOWN otherwise. An
 * attempt still DISPATCHING after the grace period (its caller stopped) reads
 * UNKNOWN. While an attempt is DISPATCHING or UNKNOWN no new attempt starts
 * (a partial unique index holds one open attempt per intent), and an
 * attempt that made an invoice ends issuing for good. A refused or unsent
 * attempt lets finance try again on the same connection. No attempt starts
 * while an invoice ERP issued for the entry is unsettled
 * (`invoice-erp-notices.ts`).
 *
 * RECONCILING (`reconcileCrmInvoiceAttempt`) settles an UNKNOWN attempt from
 * what the book holds, never from a status code: LINK names the book's
 * invoice id, which CRM reads back (currency and gross must be the intent's)
 * and searches for the attempt's tag (TAGGED_IN_BOOK; an invoice without it
 * is MATCHED_IN_BOOK and needs finance's note); NOT_ISSUED is NOT_IN_BOOK
 * only when a complete search of the book since the attempt found neither
 * its tag nor an invoice with its figures, or OTHER with finance's written
 * reason (never when the tag is found). An invoice already linked to
 * another intent, or other figures, leaves the attempt UNRESOLVED for
 * finance. `listCrmInvoiceAttemptCandidates` shows what the search finds;
 * nothing is linked by itself.
 *
 * The synthetic test company keeps its invoices in `CrmAccountingFixtureInvoice`
 * (the book behind the fixture transport), each written in a transaction of
 * its own, as a provider would: a crash after it leaves the invoice in the
 * book and the attempt DISPATCHING. The brake `CRM_ACCOUNTING_WRITES_ACTIVE`
 * stops new attempts; reading and reconciling continue.
 */
import { randomBytes } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { assertModuleDispatchOpen } from '@/app-layer/automation/module-dispatch-hold';
import { badRequest, ConflictError, internal, notFound } from '@/lib/errors/types';
import { CRM_ACCOUNTING_ISSUING_PROVIDERS, writesRefusal } from '@/lib/crm/accounting/capabilities';
import type { AccountingAdapter, AccountingInvoiceDraft, AccountingInvoiceRecord } from '@/lib/crm/accounting/contract';
import { FIXTURE_BOOK_READ_MAX, fixtureInvoiceId, type FixtureBook, type FixtureBookInvoice } from '@/lib/crm/accounting/fixture';
import {
    CRM_INVOICE_ATTEMPT_TAG_PREFIX,
    CRM_INVOICE_ISSUE_CONTRACT,
    CRM_INVOICE_RESOLVE_NOT_ISSUED_REASONS,
    attemptReferenceOf,
    classifyIssueAnswer,
    confirmReadBack,
    effectiveAttemptState,
    issueDraft,
    type CrmInvoiceAttemptOutcome,
    type CrmInvoiceResolveNotIssuedReason,
} from '@/lib/crm/accounting/issue';
import { CRM_ACCOUNTING_WRITES_ACTIVE, CRM_INVOICE_DISPATCH_GRACE_MS } from '@/lib/crm/accounting/issue-policy';
import { accountingAdapterFor } from '@/lib/crm/accounting/resolve';
import { assertCrmFinanceReviewer, isRecordId } from './policy';
import { CRM_COMMAND_KEY } from './deals';
import { dayText, quoteText, utcToday } from './quote-values';
import { revisionWithQuoteSelect } from './quote-decisions';
import { assertConnectionInUse, connectionSelect, readConnection, type ConnectionRow } from './accounting-connections';
import { assertNoOpenErpInvoice } from './invoice-erp-notice-view';
import { parseSourceTimestamp } from './invoice-links';
import {
    CRM_INVOICE_INTENT_NOTE_MAX,
    attemptSelect,
    intentSelect,
    linkSelect,
    readVisibleIntent,
    reconcileWith,
    sha256Of,
    storedDocumentSelect,
    toAttemptView,
    toLinkView,
    toView,
    type AttemptRow,
    type CrmInvoiceAttemptView,
    type CrmInvoiceIntentView,
    type CrmInvoiceLinkView,
    type IntentRow,
} from './invoice-intents';

/** How far before an attempt the book is searched for it: the overlap with the update window. */
export const CRM_INVOICE_SEARCH_OVERLAP_MS = 10 * 60 * 1000;
/** The most pages of the book's invoices one search reads; more is an incomplete search. */
export const CRM_INVOICE_SEARCH_PAGES_MAX = 20;
/** The most candidates a search returns. */
export const CRM_INVOICE_CANDIDATES_MAX = 50;
/** The reconciliations finance may record. */
export const CRM_INVOICE_RECONCILE_RESOLUTIONS = ['LINK', 'NOT_ISSUED'] as const;
export type CrmInvoiceReconcileResolution = (typeof CRM_INVOICE_RECONCILE_RESOLUTIONS)[number];

/** Why a reconciliation was not recorded: the attempt stays UNKNOWN for finance. */
export type CrmInvoiceUnresolvedReason =
    | 'BOOK_UNREADABLE'
    | 'NOT_IN_BOOK'
    | 'AMOUNT_MISMATCH'
    | 'INVOICE_ON_ANOTHER_INTENT'
    | 'DIFFERS_FROM_NAMED_INVOICE'
    | 'TAGGED_INVOICE_FOUND'
    | 'CANDIDATES_FOUND'
    | 'SEARCH_INCOMPLETE'
    | 'NAMED_INVOICE_EXISTS';

export interface IssueCrmInvoiceIntentInput {
    connectionId: string;
    expectedVersion: number;
    commandId: string;
}

export interface CrmInvoiceIssueResult {
    intent: CrmInvoiceIntentView;
    attempt: CrmInvoiceAttemptView;
    /** The invoice link the attempt made (ACCEPTED), or null. */
    link: CrmInvoiceLinkView | null;
    replayed: boolean;
}

export interface ReconcileCrmInvoiceAttemptInput {
    attemptId: string;
    /** The attempt's version as read. */
    expectedVersion: number;
    resolution: string;
    /** LINK: the book's invoice id (digits). */
    externalReference?: string | null;
    /** LINK: the time the book's record carries. */
    sourceTimestamp?: string | null;
    /** NOT_ISSUED: `NOT_IN_BOOK` or `OTHER`. */
    reasonCode?: string | null;
    note?: string | null;
    commandId: string;
}

export type CrmInvoiceReconcileResult =
    | {
          outcome: 'LINKED' | 'NOT_ISSUED';
          intent: CrmInvoiceIntentView;
          attempt: CrmInvoiceAttemptView;
          link: CrmInvoiceLinkView | null;
          reason: null;
          conflictingIntentId: null;
          replayed: boolean;
      }
    | {
          outcome: 'UNRESOLVED';
          intent: CrmInvoiceIntentView;
          attempt: CrmInvoiceAttemptView;
          link: null;
          reason: CrmInvoiceUnresolvedReason;
          /** INVOICE_ON_ANOTHER_INTENT: the intent the invoice is already linked to. */
          conflictingIntentId: string | null;
          replayed: false;
      };

export interface CrmInvoiceAttemptCandidate {
    externalId: string;
    invoiceNumber: string | null;
    currency: string | null;
    grossMinor: number | null;
    /** The invoice carries the attempt's tag: the attempt made it. */
    tagged: boolean;
    /** Its currency and gross are the intent's. */
    matchesFigures: boolean;
    /** It names the customer the account is linked to on the connection now. */
    sameCustomer: boolean;
    /** The intent it is already linked to, if any. */
    linkedIntentId: string | null;
}

export interface CrmInvoiceAttemptCandidates {
    attempt: CrmInvoiceAttemptView;
    /** The search: from when, whether every page was read, and why not. */
    search: { from: Date; checkedAt: Date; complete: boolean; incompleteReason: 'BOOK_UNREADABLE' | 'ANSWERED_IN_TEXT' | 'TRUNCATED' | null };
    candidates: CrmInvoiceAttemptCandidate[];
}

// ─── The synthetic test company's book ──────────────────────────────────────

const fixtureInvoiceSelect = {
    bookInvoiceId: true,
    bookNumber: true,
    bookCustomerId: true,
    currencyCode: true,
    netMinor: true,
    vatMinor: true,
    grossMinor: true,
    itemCount: true,
    tagsJson: true,
    invoicedOn: true,
    createdAt: true,
} as const;

type FixtureInvoiceRow = Prisma.CrmAccountingFixtureInvoiceGetPayload<{ select: typeof fixtureInvoiceSelect }>;

function toBookInvoice(row: FixtureInvoiceRow): FixtureBookInvoice {
    return {
        bookInvoiceId: row.bookInvoiceId,
        bookNumber: row.bookNumber,
        bookCustomerId: row.bookCustomerId,
        currencyCode: row.currencyCode,
        netMinor: row.netMinor,
        vatMinor: row.vatMinor,
        grossMinor: row.grossMinor,
        itemCount: row.itemCount,
        tags: Array.isArray(row.tagsJson) ? row.tagsJson.filter((t): t is string => typeof t === 'string') : [],
        invoicedOn: row.invoicedOn,
        createdAt: row.createdAt,
    };
}

/**
 * The book the synthetic test company keeps for one connection. Each write is
 * a transaction of its own, numbered after the last under a lock: what the
 * "provider" stored stays stored whatever CRM does next.
 */
export function fixtureBookFor(ctx: RequestContext, connectionId: string): FixtureBook {
    return {
        issue: (entry) =>
            runInTenantContext(ctx, async (db) => {
                await db.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', `crm-fixture-book:${ctx.tenantId}:${connectionId}`);
                const last = await db.crmAccountingFixtureInvoice.findFirst({
                    where: { tenantId: ctx.tenantId, connectionId },
                    orderBy: { bookNumber: 'desc' },
                    select: { bookNumber: true },
                });
                const bookNumber = (last?.bookNumber ?? 0) + 1;
                const row = await db.crmAccountingFixtureInvoice.create({
                    data: {
                        tenantId: ctx.tenantId,
                        connectionId,
                        bookInvoiceId: fixtureInvoiceId(connectionId, bookNumber),
                        bookNumber,
                        bookCustomerId: entry.bookCustomerId,
                        currencyCode: entry.currencyCode,
                        netMinor: entry.netMinor,
                        vatMinor: entry.vatMinor,
                        grossMinor: entry.grossMinor,
                        itemCount: entry.itemCount,
                        tagsJson: entry.tags,
                        invoicedOn: entry.invoicedOn,
                    },
                    select: fixtureInvoiceSelect,
                });
                return toBookInvoice(row);
            }),
        find: (bookInvoiceId) =>
            runInTenantContext(ctx, async (db) => {
                const row = await db.crmAccountingFixtureInvoice.findFirst({
                    where: { tenantId: ctx.tenantId, connectionId, bookInvoiceId },
                    select: fixtureInvoiceSelect,
                });
                return row ? toBookInvoice(row) : null;
            }),
        list: (from) =>
            runInTenantContext(ctx, async (db) => {
                const rows = await db.crmAccountingFixtureInvoice.findMany({
                    where: { tenantId: ctx.tenantId, connectionId, ...(from ? { createdAt: { gte: from } } : {}) },
                    orderBy: [{ createdAt: 'asc' }, { bookNumber: 'asc' }],
                    take: FIXTURE_BOOK_READ_MAX,
                    select: fixtureInvoiceSelect,
                });
                return rows.map(toBookInvoice);
            }),
    };
}

export function adapterFor(ctx: RequestContext, connection: ConnectionRow): AccountingAdapter {
    return accountingAdapterFor(connection, { book: fixtureBookFor(ctx, connection.id) });
}

// ─── Shared steps ───────────────────────────────────────────────────────────

/** The book's printed invoice number as CRM keeps it: one line of at most 64 characters, else not kept. */
export function boundedInvoiceNumber(value: string | null): string | null {
    if (value === null || value.length === 0 || value.length > 64 || /[\u0000-\u001f\u007f-\u009f]/.test(value)) return null;
    return value;
}

export async function lockIntent(db: PrismaTx, ctx: RequestContext, intentId: string): Promise<void> {
    await db.$queryRawUnsafe('SELECT "id" FROM "CrmInvoiceIntent" WHERE "tenantId" = $1 AND "id" = $2 FOR UPDATE', ctx.tenantId, intentId);
}

export function parseCommand(input: { expectedVersion: number; commandId: string }): void {
    if (!CRM_COMMAND_KEY.test(input.commandId ?? '')) {
        throw badRequest('A command key is 8 to 200 letters, digits or . _ : -', { reason: 'CRM_COMMAND_ID_INVALID', field: 'commandId' });
    }
    if (!Number.isInteger(input.expectedVersion) || input.expectedVersion < 1) {
        throw badRequest('Name the version you read.', { reason: 'CRM_VERSION_INVALID', field: 'expectedVersion' });
    }
}

export function staleIntent(latest: IntentRow): ConflictError {
    return new ConflictError('The finance queue entry changed since you read it.', { reason: 'CRM_STALE_VERSION', latest: toView(latest) });
}

function staleAttempt(latest: AttemptRow): ConflictError {
    return new ConflictError('The issue attempt changed since you read it.', { reason: 'CRM_STALE_VERSION', latest: toAttemptView(latest) });
}

async function readAttempt(db: PrismaTx, ctx: RequestContext, intentId: string, attemptId: string): Promise<AttemptRow> {
    const row = isRecordId(attemptId)
        ? await db.crmInvoiceAttempt.findFirst({ where: { tenantId: ctx.tenantId, intentId, id: attemptId }, select: attemptSelect })
        : null;
    if (!row) throw notFound('Issue attempt not found.', { reason: 'CRM_INVOICE_ATTEMPT_NOT_FOUND' });
    return row;
}

export async function readIntentRow(db: PrismaTx, ctx: RequestContext, intentId: string): Promise<IntentRow> {
    const row = await db.crmInvoiceIntent.findFirst({ where: { tenantId: ctx.tenantId, id: intentId }, select: intentSelect });
    if (!row) throw internal('An intent read under its lock disappeared.');
    return row;
}

async function readLink(db: PrismaTx, ctx: RequestContext, linkId: string | null): Promise<CrmInvoiceLinkView | null> {
    if (!linkId) return null;
    const row = await db.crmInvoiceLink.findFirst({ where: { tenantId: ctx.tenantId, id: linkId }, select: linkSelect });
    return row ? toLinkView(row) : null;
}

/** The intent the book's invoice is already effectively linked to on this connection, other than `intentId`. */
export async function linkedElsewhere(db: PrismaTx, ctx: RequestContext, connectionId: string, invoiceId: string, intentId: string): Promise<string | null> {
    const row = await db.crmInvoiceLink.findFirst({
        where: {
            tenantId: ctx.tenantId,
            externalIssuerKey: `connection:${connectionId}`,
            externalReferenceKey: invoiceId,
            state: 'EFFECTIVE',
            intentId: { not: intentId },
        },
        select: { intentId: true },
    });
    return row?.intentId ?? null;
}

/**
 * Write the PROVIDER link an attempt made, settle the attempt with it and
 * move the intent ISSUING -> LINKED, under the intent's lock.
 */
export async function linkAttemptInTx(
    db: PrismaTx,
    ctx: RequestContext,
    args: {
        intent: IntentRow;
        attempt: AttemptRow;
        connection: { id: string; connectionLabel: string };
        invoiceId: string;
        invoiceNumber: string | null;
        sourceTimestamp: Date;
        commandId: string;
        attemptData: Prisma.CrmInvoiceAttemptUpdateManyMutationInput;
    },
): Promise<{ linkId: string }> {
    const { intent, attempt, connection, invoiceId, invoiceNumber } = args;
    const link = await db.crmInvoiceLink.create({
        data: {
            tenantId: ctx.tenantId,
            intentId: intent.id,
            linkSource: 'PROVIDER',
            connectionId: connection.id,
            attemptId: attempt.id,
            providerInvoiceId: invoiceId,
            externalIssuer: connection.connectionLabel,
            externalIssuerKey: `connection:${connection.id}`,
            externalReference: invoiceNumber ?? invoiceId,
            externalReferenceKey: invoiceId,
            sourceTimestamp: args.sourceTimestamp,
            state: 'EFFECTIVE',
            recordedByUserId: ctx.userId,
            commandId: args.commandId,
            commandFingerprint: sha256Of({ scope: 'attempt-link', attemptId: attempt.id, invoiceId }),
        },
        select: { id: true },
    });
    const settled = await db.crmInvoiceAttempt.updateMany({
        where: { tenantId: ctx.tenantId, id: attempt.id, version: attempt.version, state: attempt.state },
        data: { ...args.attemptData, linkId: link.id, version: { increment: 1 } },
    });
    if (settled.count !== 1) throw internal('An attempt read under its intent’s lock moved.');
    const moved = await db.crmInvoiceIntent.updateMany({
        where: { tenantId: ctx.tenantId, id: intent.id, version: intent.version, status: 'ISSUING' },
        data: { status: 'LINKED', version: { increment: 1 } },
    });
    if (moved.count !== 1) throw internal('An intent read under its lock moved.');
    await db.crmInvoiceIntentEvent.create({
        data: {
            tenantId: ctx.tenantId,
            intentId: intent.id,
            kind: 'LINKED',
            fromStatus: 'ISSUING',
            toStatus: 'LINKED',
            toVersion: intent.version + 1,
            linkId: link.id,
            attemptId: attempt.id,
            actorUserId: ctx.userId,
            // `/` is outside every caller's key alphabet: the attempt's own step.
            commandId: `attempt-linked/${attempt.id}`,
            commandFingerprint: sha256Of({ scope: 'attempt-linked', attemptId: attempt.id, linkId: link.id }),
        },
    });
    return { linkId: link.id };
}

// ─── Issue ──────────────────────────────────────────────────────────────────

interface Prepared {
    attempt: AttemptRow;
    intent: IntentRow;
    connection: ConnectionRow;
    draft: AccountingInvoiceDraft;
}

export async function issueResult(db: PrismaTx, ctx: RequestContext, intentId: string, attemptId: string, replayed: boolean): Promise<CrmInvoiceIssueResult> {
    const intent = await readVisibleIntent(db, ctx, intentId);
    const attempt = await readAttempt(db, ctx, intentId, attemptId);
    return { intent: toView(intent), attempt: toAttemptView(attempt), link: await readLink(db, ctx, attempt.linkId), replayed };
}

async function prepareAttempt(
    ctx: RequestContext,
    intentId: string,
    input: IssueCrmInvoiceIntentInput,
    fingerprint: string,
): Promise<{ replay: CrmInvoiceIssueResult } | { prepared: Prepared }> {
    return runInTenantContext(ctx, async (db) => {
        const recorded = () =>
            db.crmInvoiceAttempt.findFirst({ where: { tenantId: ctx.tenantId, commandId: input.commandId }, select: attemptSelect });
        const replayOf = async (row: AttemptRow) => {
            if (row.intentId !== intentId || row.startedByUserId !== ctx.userId || row.commandFingerprint !== fingerprint) {
                throw new ConflictError('That command id was already used for another step.', { reason: 'CRM_INVOICE_ATTEMPT_COMMAND_REUSED' });
            }
            return { replay: await issueResult(db, ctx, intentId, row.id, true) };
        };
        const prior = await recorded();
        if (prior) return replayOf(prior);
        if (!CRM_ACCOUNTING_WRITES_ACTIVE) {
            throw new ConflictError('Issuing through accounting connections is paused.', { reason: 'CRM_ACCOUNTING_WRITES_PAUSED' });
        }
        // After a database restore nothing is sent to a book until CRM's
        // restore checks release the hold (P13.2a). A replay above answers
        // what was already recorded and sends nothing.
        await assertModuleDispatchOpen(db, ctx.tenantId, 'CRM');

        await readVisibleIntent(db, ctx, intentId);
        await lockIntent(db, ctx, intentId);
        const raced = await recorded();
        if (raced) return replayOf(raced);
        const intent = await readIntentRow(db, ctx, intentId);
        if (intent.status === 'ISSUING' && intent.issuerConnectionId !== input.connectionId) {
            throw new ConflictError('This entry is issued through another accounting connection.', {
                reason: 'CRM_INVOICE_ISSUER_LOCKED',
                issuerConnectionId: intent.issuerConnectionId,
            });
        }
        if (intent.version !== input.expectedVersion) throw staleIntent(intent);
        const queued = intent.status === 'QUEUED' && intent.issuer === null;
        const issuing = intent.status === 'ISSUING' && intent.issuer === 'CONNECTION';
        if (!queued && !issuing) {
            throw new ConflictError('Only a queued entry, or one issuing through this connection, is issued.', {
                reason: 'CRM_INVOICE_INTENT_STATE',
                status: intent.status,
                issuer: intent.issuer,
            });
        }

        await assertNoOpenErpInvoice(db, ctx, intentId);

        const now = new Date();
        const attempts = await db.crmInvoiceAttempt.findMany({
            where: { tenantId: ctx.tenantId, intentId },
            orderBy: { attemptNumber: 'desc' },
            take: 1000,
            select: attemptSelect,
        });
        const open = attempts.find((a) => {
            const state = effectiveAttemptState(a, now, CRM_INVOICE_DISPATCH_GRACE_MS);
            return state === 'DISPATCHING' || state === 'UNKNOWN';
        });
        if (open) {
            throw new ConflictError('An earlier attempt’s outcome is not known: reconcile it before trying again.', {
                reason: 'CRM_INVOICE_ATTEMPT_OPEN',
                attemptId: open.id,
                state: effectiveAttemptState(open, now, CRM_INVOICE_DISPATCH_GRACE_MS),
            });
        }
        if (attempts.some((a) => a.state === 'ACCEPTED' || a.state === 'RESOLVED_LINKED')) {
            throw internal('An issuing entry with an invoice is not linked.');
        }

        const connection = await readConnection(db, ctx, input.connectionId);
        assertConnectionInUse(connection);
        const refusal = writesRefusal(connection, now);
        if (!connection.writesEnabled || refusal !== null) {
            throw new ConflictError('Issuing is not turned on for this accounting connection.', {
                reason: 'CRM_ACCOUNTING_WRITES_OFF',
                refusal,
            });
        }

        const [revision, stored, lines, customerLink] = await Promise.all([
            db.crmQuoteRevision.findFirst({ where: { tenantId: ctx.tenantId, id: intent.revisionId }, select: revisionWithQuoteSelect }),
            db.crmQuoteDocument.findMany({ where: { tenantId: ctx.tenantId, revisionId: intent.revisionId }, take: 10, select: storedDocumentSelect }),
            db.crmQuoteLine.findMany({
                where: { tenantId: ctx.tenantId, revisionId: intent.revisionId },
                orderBy: { position: 'asc' },
                take: 500,
                select: { lineLabel: true, unitLabel: true, quantity: true, netMinor: true, taxMinor: true },
            }),
            db.crmAccountingCustomerLink.findFirst({
                where: { tenantId: ctx.tenantId, connectionId: connection.id, accountId: intent.accountId, state: 'EFFECTIVE' },
                select: { externalCustomerId: true },
            }),
        ]);
        if (!revision || reconcileWith(ctx, intent, revision, stored).state !== 'RECONCILED') {
            throw new ConflictError('It no longer matches its accepted quote or stored offer: check it before issuing.', {
                reason: 'CRM_INVOICE_INTENT_NEEDS_REVIEW',
            });
        }
        const net = lines.reduce((sum, l) => sum + l.netMinor, 0);
        const tax = lines.reduce((sum, l) => sum + l.taxMinor, 0);
        if (lines.length === 0 || net !== intent.netMinor || tax !== intent.taxMinor) {
            throw new ConflictError('It no longer matches its accepted quote or stored offer: check it before issuing.', {
                reason: 'CRM_INVOICE_INTENT_NEEDS_REVIEW',
            });
        }
        if (!customerLink) {
            throw new ConflictError('Link the account to a customer in this book before issuing.', { reason: 'CRM_INVOICE_CUSTOMER_UNLINKED' });
        }

        const attemptReference = attemptReferenceOf(randomBytes(12).toString('hex'));
        const draft = issueDraft({
            customerExternalId: customerLink.externalCustomerId,
            currency: intent.currency,
            taxMinor: intent.taxMinor,
            invoicedOn: dayText(utcToday()),
            attemptReference,
            lines,
        });
        const attemptNumber = (attempts[0]?.attemptNumber ?? 0) + 1;
        const attempt = await db.crmInvoiceAttempt.create({
            data: {
                tenantId: ctx.tenantId,
                intentId,
                connectionId: connection.id,
                attemptNumber,
                contractVersion: CRM_INVOICE_ISSUE_CONTRACT,
                requestHash: sha256Of(draft),
                attemptReference,
                startedByUserId: ctx.userId,
                commandId: input.commandId,
                commandFingerprint: fingerprint,
            },
            select: attemptSelect,
        });
        if (queued) {
            const moved = await db.crmInvoiceIntent.updateMany({
                where: { tenantId: ctx.tenantId, id: intentId, version: intent.version, status: 'QUEUED', issuer: null },
                data: {
                    status: 'ISSUING',
                    issuer: 'CONNECTION',
                    issuerConnectionId: connection.id,
                    issuerLockedAt: now,
                    version: { increment: 1 },
                },
            });
            if (moved.count !== 1) throw internal('An intent read under its lock moved.');
            await db.crmInvoiceIntentEvent.create({
                data: {
                    tenantId: ctx.tenantId,
                    intentId,
                    kind: 'ISSUE_STARTED',
                    fromStatus: 'QUEUED',
                    toStatus: 'ISSUING',
                    toVersion: intent.version + 1,
                    attemptId: attempt.id,
                    actorUserId: ctx.userId,
                    commandId: `issue/${attempt.id}`,
                    commandFingerprint: sha256Of({ scope: 'issue-started', attemptId: attempt.id, connectionId: connection.id }),
                },
            });
        }
        await logEvent(db, ctx, {
            action: 'CRM_INVOICE_ISSUE_STARTED',
            entityType: 'CrmInvoiceIntent',
            entityId: intentId,
            details: 'Invoice issue attempt started through an accounting connection',
            detailsJson: {
                category: 'custom',
                event: 'crm_invoice_issue_started',
                attemptId: attempt.id,
                attemptNumber,
                connectionId: connection.id,
                contractVersion: CRM_INVOICE_ISSUE_CONTRACT,
                requestHash: attempt.requestHash,
                currency: intent.currency,
                grossMinor: intent.grossMinor,
            },
        });
        return { prepared: { attempt, intent: await readIntentRow(db, ctx, intentId), connection, draft } };
    });
}

type Settlement =
    | { state: 'ACCEPTED'; answerStatus: number; invoiceId: string; invoiceNumber: string | null }
    | {
          state: 'REFUSED' | 'NOT_SENT' | 'UNKNOWN';
          outcomeCode: CrmInvoiceAttemptOutcome;
          answerStatus: number | null;
          invoiceId: string | null;
          invoiceNumber: string | null;
      };

async function settleAttempt(ctx: RequestContext, prepared: Prepared, settlement: Settlement): Promise<CrmInvoiceIssueResult> {
    const { connection } = prepared;
    return runInTenantContext(ctx, async (db) => {
        await lockIntent(db, ctx, prepared.intent.id);
        const attempt = await readAttempt(db, ctx, prepared.intent.id, prepared.attempt.id);
        // Reconciled meanwhile (the answer came after the grace period): the
        // reconciliation decided from the book, so this late answer is dropped.
        if (attempt.state !== 'DISPATCHING') return issueResult(db, ctx, prepared.intent.id, attempt.id, false);
        const intent = await readIntentRow(db, ctx, prepared.intent.id);
        const answeredAt = new Date();

        let final: Settlement = settlement;
        if (final.state === 'ACCEPTED') {
            const elsewhere = await linkedElsewhere(db, ctx, connection.id, final.invoiceId, intent.id);
            if (elsewhere) {
                final = { ...final, state: 'UNKNOWN', outcomeCode: 'INVOICE_ALREADY_LINKED' };
            }
        }
        if (final.state === 'ACCEPTED') {
            await linkAttemptInTx(db, ctx, {
                intent,
                attempt,
                connection,
                invoiceId: final.invoiceId,
                invoiceNumber: final.invoiceNumber,
                sourceTimestamp: answeredAt,
                commandId: `issue/${attempt.id}`,
                attemptData: {
                    state: 'ACCEPTED',
                    answerStatus: final.answerStatus,
                    providerInvoiceId: final.invoiceId,
                    providerInvoiceNumber: final.invoiceNumber,
                    answeredAt,
                },
            });
        } else {
            const settled = await db.crmInvoiceAttempt.updateMany({
                where: { tenantId: ctx.tenantId, id: attempt.id, version: attempt.version, state: 'DISPATCHING' },
                data: {
                    state: final.state,
                    outcomeCode: final.outcomeCode,
                    answerStatus: final.state === 'NOT_SENT' ? null : final.answerStatus,
                    providerInvoiceId: final.state === 'UNKNOWN' ? final.invoiceId : null,
                    providerInvoiceNumber: final.state === 'UNKNOWN' ? final.invoiceNumber : null,
                    answeredAt,
                    version: { increment: 1 },
                },
            });
            if (settled.count !== 1) throw internal('An attempt read under its intent’s lock moved.');
        }
        await logEvent(db, ctx, {
            action: final.state === 'ACCEPTED' ? 'CRM_INVOICE_ISSUED' : 'CRM_INVOICE_ISSUE_ATTEMPT_SETTLED',
            entityType: 'CrmInvoiceIntent',
            entityId: intent.id,
            details: final.state === 'ACCEPTED' ? 'Invoice issued through an accounting connection' : 'Invoice issue attempt settled without an invoice',
            detailsJson: {
                category: 'custom',
                event: final.state === 'ACCEPTED' ? 'crm_invoice_issued' : 'crm_invoice_issue_attempt_settled',
                attemptId: attempt.id,
                connectionId: connection.id,
                state: final.state,
                outcomeCode: final.state === 'ACCEPTED' ? null : final.outcomeCode,
                answerStatus: final.answerStatus,
                providerInvoiceId: final.invoiceId,
            },
        });
        return issueResult(db, ctx, intent.id, attempt.id, false);
    });
}

/**
 * Issue a queued intent's invoice through an accounting connection (or try
 * again on the connection it is issuing through after an attempt that made
 * no invoice). The same command again answers the attempt it started.
 */
export async function issueCrmInvoiceIntent(ctx: RequestContext, intentId: string, input: IssueCrmInvoiceIntentInput): Promise<CrmInvoiceIssueResult> {
    await assertCrmFinanceReviewer(ctx, 'CrmInvoiceIntent', intentId);
    parseCommand(input);
    if (!isRecordId(input.connectionId)) {
        throw notFound('Accounting connection not found.', { reason: 'CRM_ACCOUNTING_CONNECTION_NOT_FOUND' });
    }
    const fingerprint = sha256Of({
        scope: 'issue',
        userId: ctx.userId ?? null,
        intentId,
        connectionId: input.connectionId,
        expectedVersion: input.expectedVersion,
    });
    const step = await prepareAttempt(ctx, intentId, input, fingerprint);
    if ('replay' in step) return step.replay;
    const { prepared } = step;

    const adapter = adapterFor(ctx, prepared.connection);
    // A throw here is not settled: CRM cannot tell how far the request got,
    // so the attempt stays as written and reads UNKNOWN after the grace period.
    const answer = await adapter.createInvoice(prepared.draft);
    const classified = classifyIssueAnswer(answer);
    let settlement: Settlement;
    if (classified.state === 'CLAIMED') {
        const confirmed = confirmReadBack(prepared.intent, await adapter.getInvoiceClosing(classified.invoiceId));
        settlement = confirmed.confirmed
            ? { state: 'ACCEPTED', answerStatus: classified.answerStatus, invoiceId: classified.invoiceId, invoiceNumber: classified.invoiceNumber }
            : {
                  state: 'UNKNOWN',
                  outcomeCode: confirmed.outcomeCode,
                  answerStatus: classified.answerStatus,
                  invoiceId: classified.invoiceId,
                  invoiceNumber: classified.invoiceNumber,
              };
    } else {
        settlement = classified;
    }
    return settleAttempt(ctx, prepared, { ...settlement, invoiceNumber: boundedInvoiceNumber(settlement.invoiceNumber) });
}

// ─── Searching the book ─────────────────────────────────────────────────────

export interface BookSearch {
    from: Date;
    checkedAt: Date;
    complete: boolean;
    incompleteReason: 'BOOK_UNREADABLE' | 'ANSWERED_IN_TEXT' | 'TRUNCATED' | null;
    /** Deduplicated by the book's id. */
    records: AccountingInvoiceRecord[];
}

export async function searchBook(adapter: AccountingAdapter, from: Date): Promise<BookSearch> {
    const byId = new Map<string, AccountingInvoiceRecord>();
    const done = (complete: boolean, incompleteReason: BookSearch['incompleteReason']): BookSearch => ({
        from,
        checkedAt: new Date(),
        complete,
        incompleteReason,
        records: [...byId.values()],
    });
    let page: number | null = 1;
    for (let read = 0; page !== null; read++) {
        if (read >= CRM_INVOICE_SEARCH_PAGES_MAX) return done(false, 'TRUNCATED');
        const result = await adapter.listInvoices(page, from.toISOString());
        if (!result.ok) return done(false, 'BOOK_UNREADABLE');
        if (result.value.answeredInText) return done(false, 'ANSWERED_IN_TEXT');
        for (const record of result.value.records) if (!byId.has(record.externalId)) byId.set(record.externalId, record);
        page = result.value.nextPage;
    }
    return done(true, null);
}

export interface CrmBookTagReconciliation {
    connectionId: string;
    complete: boolean;
    incompleteReason: BookSearch['incompleteReason'];
    /** Invoices in the book carrying an attempt tag no attempt in the database holds. */
    unrecordedTags: number;
}

/** Books one reconciliation searches. */
export const CRM_BOOK_TAG_SEARCH_MAX = 100;

/** A book searched after a restore, and what it holds that the database does not know. */
export interface UnrecordedBook {
    connection: ConnectionRow;
    search: BookSearch;
    /** Every `inflect:` tag in the book no attempt on the connection holds. Empty while the search is incomplete. */
    unrecordedTags: string[];
}

/** The tags of a book's record that attempts carry. */
export function attemptTagsOf(record: Pick<AccountingInvoiceRecord, 'tags'>): string[] {
    return [...new Set(record.tags.filter((t) => t.startsWith(CRM_INVOICE_ATTEMPT_TAG_PREFIX)))];
}

/** One book searched from shortly before `since`, and the attempt tags in it the database holds no attempt for. */
export async function searchBookForUnrecorded(ctx: RequestContext, connection: ConnectionRow, since: Date): Promise<UnrecordedBook> {
    const search = await searchBook(adapterFor(ctx, connection), new Date(since.getTime() - CRM_INVOICE_SEARCH_OVERLAP_MS));
    if (!search.complete) return { connection, search, unrecordedTags: [] };
    const tags = [...new Set(search.records.flatMap(attemptTagsOf))];
    const known = tags.length === 0
        ? []
        : await runInTenantContext(ctx, (db) =>
              db.crmInvoiceAttempt.findMany({
                  where: { tenantId: ctx.tenantId, connectionId: connection.id, attemptReference: { in: tags } },
                  select: { attemptReference: true },
                  take: tags.length,
              }),
          );
    const knownTags = new Set(known.map((k) => k.attemptReference));
    return { connection, search, unrecordedTags: tags.filter((t) => !knownTags.has(t)) };
}

/**
 * After a database restore (P13.2b): every book that may hold an invoice CRM
 * issued (a provider that may issue, writes on, or named by an attempt; a
 * stopped connection included) searched from `since`, and the invoices that
 * carry an `inflect:` tag the restored database holds no attempt for. Such an
 * invoice was made in the lost timeline; issuing its intent again would bill
 * the customer twice. A book that cannot be read in full is reported, never
 * read as empty. The restore checks and finance's recovery (`invoice-recovery.ts`)
 * both read it, and each gates its own caller.
 */
export async function searchUnrecordedBooks(ctx: RequestContext, since: Date): Promise<{ books: UnrecordedBook[]; unsearchedConnectionId: string | null }> {
    const connections = await runInTenantContext(ctx, async (db) => {
        const used = await db.crmInvoiceAttempt.findMany({
            where: { tenantId: ctx.tenantId },
            distinct: ['connectionId'],
            select: { connectionId: true },
            take: 100,
        });
        // Every book that may ever have issued, whatever its writes switch or
        // its use says now: after a restore neither is evidence, because a
        // manager can switch writes off during the hold and the restore took
        // the lost timeline's attempts away (P13.H).
        return db.crmAccountingConnection.findMany({
            where: {
                tenantId: ctx.tenantId,
                OR: [
                    { provider: { in: [...CRM_ACCOUNTING_ISSUING_PROVIDERS] } },
                    { writesEnabled: true },
                    { id: { in: used.map((u) => u.connectionId) } },
                ],
            },
            select: connectionSelect,
            orderBy: { id: 'asc' },
            take: CRM_BOOK_TAG_SEARCH_MAX + 1,
        });
    });
    // A book past the cap is not searched, and is reported unread, never as clean.
    const unsearchedConnectionId = connections.length > CRM_BOOK_TAG_SEARCH_MAX ? connections.pop()!.id : null;
    const books: UnrecordedBook[] = [];
    // One attempt read per book, after that book's own network search; at most 100 books.
    for (const connection of connections) books.push(await searchBookForUnrecorded(ctx, connection, since));
    return { books, unsearchedConnectionId };
}

/** What the restore checks report of the search above: counts, per book. */
export async function findUnrecordedBookTags(ctx: RequestContext, since: Date): Promise<CrmBookTagReconciliation[]> {
    const { books, unsearchedConnectionId } = await searchUnrecordedBooks(ctx, since);
    return [
        ...(unsearchedConnectionId
            ? [{ connectionId: unsearchedConnectionId, complete: false, incompleteReason: 'TRUNCATED' as const, unrecordedTags: 0 }]
            : []),
        ...books.map((b) => ({
            connectionId: b.connection.id,
            complete: b.search.complete,
            incompleteReason: b.search.incompleteReason,
            unrecordedTags: b.unrecordedTags.length,
        })),
    ];
}

function searchFrom(attempt: AttemptRow): Date {
    return new Date(attempt.dispatchedAt.getTime() - CRM_INVOICE_SEARCH_OVERLAP_MS);
}

function isTagged(record: AccountingInvoiceRecord, attempt: AttemptRow): boolean {
    return record.tags.includes(attempt.attemptReference);
}

export function matchesFigures(record: AccountingInvoiceRecord, intent: { currency: string; grossMinor: number }): boolean {
    return record.currency === intent.currency && record.grossMinor === intent.grossMinor;
}

interface AttemptContext {
    intent: IntentRow;
    attempt: AttemptRow;
    connection: ConnectionRow;
    customerExternalId: string | null;
}

async function readAttemptContext(ctx: RequestContext, intentId: string, attemptId: string): Promise<AttemptContext> {
    return runInTenantContext(ctx, async (db) => {
        const intent = await readVisibleIntent(db, ctx, intentId);
        const attempt = await readAttempt(db, ctx, intent.id, attemptId);
        const connection = await readConnection(db, ctx, attempt.connectionId);
        const customerLink = await db.crmAccountingCustomerLink.findFirst({
            where: { tenantId: ctx.tenantId, connectionId: connection.id, accountId: intent.accountId, state: 'EFFECTIVE' },
            select: { externalCustomerId: true },
        });
        return { intent, attempt, connection, customerExternalId: customerLink?.externalCustomerId ?? null };
    });
}

/**
 * What the book holds that could be the invoice an attempt made: invoices
 * since shortly before it that carry its tag or the intent's currency and
 * gross. Never linked by itself.
 */
export async function listCrmInvoiceAttemptCandidates(ctx: RequestContext, intentId: string, attemptId: string): Promise<CrmInvoiceAttemptCandidates> {
    await assertCrmFinanceReviewer(ctx, 'CrmInvoiceIntent', intentId);
    const { intent, attempt, connection, customerExternalId } = await readAttemptContext(ctx, intentId, attemptId);
    const search = await searchBook(adapterFor(ctx, connection), searchFrom(attempt));
    const found = search.records.filter((r) => isTagged(r, attempt) || matchesFigures(r, intent)).slice(0, CRM_INVOICE_CANDIDATES_MAX);
    const linked = await runInTenantContext(ctx, (db) =>
        db.crmInvoiceLink.findMany({
            where: {
                tenantId: ctx.tenantId,
                externalIssuerKey: `connection:${connection.id}`,
                externalReferenceKey: { in: found.map((r) => r.externalId) },
                state: 'EFFECTIVE',
            },
            take: CRM_INVOICE_CANDIDATES_MAX,
            select: { externalReferenceKey: true, intentId: true },
        }),
    );
    const linkedBy = new Map(linked.map((l) => [l.externalReferenceKey, l.intentId]));
    return {
        attempt: toAttemptView(attempt),
        search: { from: search.from, checkedAt: search.checkedAt, complete: search.complete, incompleteReason: search.incompleteReason },
        candidates: found.map((r) => ({
            externalId: r.externalId,
            invoiceNumber: r.invoiceNumber,
            currency: r.currency,
            grossMinor: r.grossMinor,
            tagged: isTagged(r, attempt),
            matchesFigures: matchesFigures(r, intent),
            sameCustomer: customerExternalId !== null && r.customerExternalId === customerExternalId,
            linkedIntentId: linkedBy.get(r.externalId) ?? null,
        })),
    };
}

// ─── Reconcile ──────────────────────────────────────────────────────────────

interface ParsedReconcile {
    resolution: CrmInvoiceReconcileResolution;
    externalReference: string | null;
    sourceTimestamp: Date | null;
    reasonCode: CrmInvoiceResolveNotIssuedReason | null;
    note: string | null;
}

function parseReconcile(input: ReconcileCrmInvoiceAttemptInput): ParsedReconcile {
    parseCommand(input);
    const resolution = (CRM_INVOICE_RECONCILE_RESOLUTIONS as readonly string[]).includes(input.resolution)
        ? (input.resolution as CrmInvoiceReconcileResolution)
        : null;
    if (!resolution) {
        throw badRequest('Choose whether the attempt made an invoice.', { reason: 'CRM_INVOICE_RECONCILE_RESOLUTION', field: 'resolution' });
    }
    const note = quoteText(input.note, CRM_INVOICE_INTENT_NOTE_MAX, 'note');
    if (resolution === 'LINK') {
        const externalReference = typeof input.externalReference === 'string' ? input.externalReference.trim() : '';
        if (!/^[0-9]{1,18}$/.test(externalReference)) {
            throw badRequest('Give the book’s invoice id, in digits.', { reason: 'CRM_INVOICE_RECONCILE_REFERENCE', field: 'externalReference' });
        }
        if (input.reasonCode !== undefined && input.reasonCode !== null) {
            throw badRequest('A link takes no reason: the book decides it.', { reason: 'CRM_INVOICE_RECONCILE_REASON', field: 'reasonCode' });
        }
        return { resolution, externalReference, sourceTimestamp: parseSourceTimestamp(input.sourceTimestamp), reasonCode: null, note };
    }
    const reasonCode = (CRM_INVOICE_RESOLVE_NOT_ISSUED_REASONS as readonly string[]).includes(input.reasonCode ?? '')
        ? (input.reasonCode as CrmInvoiceResolveNotIssuedReason)
        : null;
    if (!reasonCode) {
        throw badRequest('Choose why no invoice was made.', { reason: 'CRM_INVOICE_RECONCILE_REASON', field: 'reasonCode' });
    }
    if (reasonCode === 'OTHER' && !note) {
        throw badRequest('Say why another attempt is safe.', { reason: 'CRM_INVOICE_RECONCILE_NOTE_REQUIRED', field: 'note' });
    }
    if (input.externalReference || input.sourceTimestamp) {
        throw badRequest('An attempt that made no invoice names none.', { reason: 'CRM_INVOICE_RECONCILE_REFERENCE', field: 'externalReference' });
    }
    return { resolution, externalReference: null, sourceTimestamp: null, reasonCode, note };
}

type BookDecision =
    | {
          kind: 'LINK';
          invoiceId: string;
          invoiceNumber: string | null;
          reasonCode: 'TAGGED_IN_BOOK' | 'MATCHED_IN_BOOK';
          bookCheckedAt: Date;
      }
    | { kind: 'NOT_ISSUED'; reasonCode: CrmInvoiceResolveNotIssuedReason; bookCheckedAt: Date }
    | { kind: 'UNRESOLVED'; reason: CrmInvoiceUnresolvedReason };

async function decideFromBook(ctx: RequestContext, ac: AttemptContext, parsed: ParsedReconcile): Promise<BookDecision> {
    const adapter = adapterFor(ctx, ac.connection);
    if (parsed.resolution === 'LINK') {
        const invoiceId = parsed.externalReference!;
        if (ac.attempt.providerInvoiceId !== null && ac.attempt.providerInvoiceId !== invoiceId) {
            return { kind: 'UNRESOLVED', reason: 'DIFFERS_FROM_NAMED_INVOICE' };
        }
        const readBack = await adapter.getInvoiceClosing(invoiceId);
        const bookCheckedAt = new Date();
        if (!readBack.ok) return { kind: 'UNRESOLVED', reason: readBack.code === 'NOT_FOUND' ? 'NOT_IN_BOOK' : 'BOOK_UNREADABLE' };
        if (!confirmReadBack(ac.intent, readBack).confirmed) return { kind: 'UNRESOLVED', reason: 'AMOUNT_MISMATCH' };
        const search = await searchBook(adapter, searchFrom(ac.attempt));
        const record = search.records.find((r) => r.externalId === invoiceId) ?? null;
        const tagged = record !== null && isTagged(record, ac.attempt);
        if (!tagged && !parsed.note) {
            throw badRequest('The invoice does not carry this attempt’s tag: say why it is the one.', {
                reason: 'CRM_INVOICE_RECONCILE_NOTE_REQUIRED',
                field: 'note',
            });
        }
        return {
            kind: 'LINK',
            invoiceId,
            invoiceNumber: ac.attempt.providerInvoiceNumber ?? boundedInvoiceNumber(record?.invoiceNumber ?? null),
            reasonCode: tagged ? 'TAGGED_IN_BOOK' : 'MATCHED_IN_BOOK',
            bookCheckedAt,
        };
    }

    const search = await searchBook(adapter, searchFrom(ac.attempt));
    if (search.records.some((r) => isTagged(r, ac.attempt))) return { kind: 'UNRESOLVED', reason: 'TAGGED_INVOICE_FOUND' };
    if (parsed.reasonCode === 'OTHER') return { kind: 'NOT_ISSUED', reasonCode: 'OTHER', bookCheckedAt: search.checkedAt };
    if (!search.complete) return { kind: 'UNRESOLVED', reason: 'SEARCH_INCOMPLETE' };
    if (search.records.some((r) => matchesFigures(r, ac.intent))) return { kind: 'UNRESOLVED', reason: 'CANDIDATES_FOUND' };
    if (ac.attempt.providerInvoiceId !== null) {
        // The book named an invoice CRM could not confirm: it must be gone.
        const named = await adapter.getInvoiceClosing(ac.attempt.providerInvoiceId);
        if (named.ok) return { kind: 'UNRESOLVED', reason: 'NAMED_INVOICE_EXISTS' };
        if (named.code !== 'NOT_FOUND') return { kind: 'UNRESOLVED', reason: 'SEARCH_INCOMPLETE' };
    }
    return { kind: 'NOT_ISSUED', reasonCode: 'NOT_IN_BOOK', bookCheckedAt: new Date() };
}

async function reconcileReplay(db: PrismaTx, ctx: RequestContext, intentId: string, row: AttemptRow, fingerprint: string): Promise<CrmInvoiceReconcileResult> {
    if (row.intentId !== intentId || row.resolvedByUserId !== ctx.userId || row.resolveCommandFingerprint !== fingerprint) {
        throw new ConflictError('That command id was already used for another step.', { reason: 'CRM_INVOICE_ATTEMPT_COMMAND_REUSED' });
    }
    const result = await issueResult(db, ctx, intentId, row.id, true);
    return {
        outcome: row.state === 'RESOLVED_LINKED' ? 'LINKED' : 'NOT_ISSUED',
        intent: result.intent,
        attempt: result.attempt,
        link: result.link,
        reason: null,
        conflictingIntentId: null,
        replayed: true,
    };
}

async function unresolved(
    ctx: RequestContext,
    ac: AttemptContext,
    reason: CrmInvoiceUnresolvedReason,
    conflictingIntentId: string | null,
): Promise<CrmInvoiceReconcileResult> {
    return runInTenantContext(ctx, async (db) => {
        await logEvent(db, ctx, {
            action: 'CRM_INVOICE_ATTEMPT_UNRESOLVED',
            entityType: 'CrmInvoiceIntent',
            entityId: ac.intent.id,
            details: 'Invoice issue attempt left unresolved by reconciliation',
            detailsJson: {
                category: 'custom',
                event: 'crm_invoice_attempt_unresolved',
                attemptId: ac.attempt.id,
                connectionId: ac.connection.id,
                reason,
                conflictingIntentId,
            },
        });
        const intent = await readVisibleIntent(db, ctx, ac.intent.id);
        const attempt = await readAttempt(db, ctx, ac.intent.id, ac.attempt.id);
        return { outcome: 'UNRESOLVED', intent: toView(intent), attempt: toAttemptView(attempt), link: null, reason, conflictingIntentId, replayed: false };
    });
}

/**
 * Settle an attempt whose outcome is unknown from what the book holds: link
 * the invoice it made, or record that it made none. Anything the book does
 * not bear out leaves it UNRESOLVED, and nothing is written.
 */
export async function reconcileCrmInvoiceAttempt(
    ctx: RequestContext,
    intentId: string,
    input: ReconcileCrmInvoiceAttemptInput,
): Promise<CrmInvoiceReconcileResult> {
    await assertCrmFinanceReviewer(ctx, 'CrmInvoiceIntent', intentId);
    const parsed = parseReconcile(input);
    const fingerprint = sha256Of({
        scope: 'reconcile',
        userId: ctx.userId ?? null,
        intentId,
        attemptId: input.attemptId,
        resolution: parsed.resolution,
        externalReference: parsed.externalReference,
        sourceTimestamp: parsed.sourceTimestamp ? parsed.sourceTimestamp.toISOString() : null,
        reasonCode: parsed.reasonCode,
        note: parsed.note,
        expectedVersion: input.expectedVersion,
    });

    const prior = await runInTenantContext(ctx, async (db) => {
        const row = await db.crmInvoiceAttempt.findFirst({ where: { tenantId: ctx.tenantId, resolveCommandId: input.commandId }, select: attemptSelect });
        return row ? reconcileReplay(db, ctx, intentId, row, fingerprint) : null;
    });
    if (prior) return prior;

    const ac = await readAttemptContext(ctx, intentId, input.attemptId);
    if (ac.attempt.version !== input.expectedVersion) throw staleAttempt(ac.attempt);
    const effective = effectiveAttemptState(ac.attempt, new Date(), CRM_INVOICE_DISPATCH_GRACE_MS);
    if (effective !== 'UNKNOWN') {
        throw new ConflictError('Only an attempt whose outcome is unknown is reconciled.', { reason: 'CRM_INVOICE_ATTEMPT_STATE', state: effective });
    }

    const decision = await decideFromBook(ctx, ac, parsed);
    if (decision.kind === 'UNRESOLVED') return unresolved(ctx, ac, decision.reason, null);
    if (decision.kind === 'LINK') {
        const elsewhere = await runInTenantContext(ctx, (db) => linkedElsewhere(db, ctx, ac.connection.id, decision.invoiceId, ac.intent.id));
        if (elsewhere) return unresolved(ctx, ac, 'INVOICE_ON_ANOTHER_INTENT', elsewhere);
    }

    const written = await runInTenantContext(ctx, async (db): Promise<CrmInvoiceReconcileResult | { conflict: string }> => {
        await lockIntent(db, ctx, intentId);
        const raced = await db.crmInvoiceAttempt.findFirst({ where: { tenantId: ctx.tenantId, resolveCommandId: input.commandId }, select: attemptSelect });
        if (raced) return reconcileReplay(db, ctx, intentId, raced, fingerprint);
        let attempt = await readAttempt(db, ctx, intentId, ac.attempt.id);
        if (attempt.version !== ac.attempt.version || attempt.state !== ac.attempt.state) throw staleAttempt(attempt);
        const resolvedAt = new Date();
        if (attempt.state === 'DISPATCHING') {
            // Its caller stopped: record that no answer came, then reconcile.
            const settled = await db.crmInvoiceAttempt.updateMany({
                where: { tenantId: ctx.tenantId, id: attempt.id, version: attempt.version, state: 'DISPATCHING' },
                data: { state: 'UNKNOWN', outcomeCode: 'NO_ANSWER', answeredAt: resolvedAt, version: { increment: 1 } },
            });
            if (settled.count !== 1) throw internal('An attempt read under its intent’s lock moved.');
            attempt = await readAttempt(db, ctx, intentId, attempt.id);
        }
        const intent = await readIntentRow(db, ctx, intentId);
        if (intent.status !== 'ISSUING' || intent.issuerConnectionId !== attempt.connectionId) {
            throw internal('An unknown attempt’s intent is not issuing through its connection.');
        }
        const resolution = {
            resolvedByUserId: ctx.userId,
            resolvedAt,
            resolutionReasonCode: decision.reasonCode,
            attemptNote: parsed.note,
            bookCheckedAt: decision.bookCheckedAt,
            resolveCommandId: input.commandId,
            resolveCommandFingerprint: fingerprint,
        };
        if (decision.kind === 'LINK') {
            const elsewhere = await linkedElsewhere(db, ctx, attempt.connectionId, decision.invoiceId, intent.id);
            if (elsewhere) return { conflict: elsewhere };
            await linkAttemptInTx(db, ctx, {
                intent,
                attempt,
                connection: ac.connection,
                invoiceId: decision.invoiceId,
                invoiceNumber: decision.invoiceNumber,
                sourceTimestamp: parsed.sourceTimestamp!,
                commandId: `reconcile/${attempt.id}`,
                attemptData: {
                    state: 'RESOLVED_LINKED',
                    providerInvoiceId: decision.invoiceId,
                    providerInvoiceNumber: decision.invoiceNumber,
                    ...resolution,
                },
            });
        } else {
            const settled = await db.crmInvoiceAttempt.updateMany({
                where: { tenantId: ctx.tenantId, id: attempt.id, version: attempt.version, state: 'UNKNOWN' },
                data: { state: 'RESOLVED_NOT_ISSUED', ...resolution, version: { increment: 1 } },
            });
            if (settled.count !== 1) throw internal('An attempt read under its intent’s lock moved.');
        }
        await logEvent(db, ctx, {
            action: 'CRM_INVOICE_ATTEMPT_RECONCILED',
            entityType: 'CrmInvoiceIntent',
            entityId: intent.id,
            details: decision.kind === 'LINK' ? 'Unknown invoice issue attempt linked to the book’s invoice' : 'Unknown invoice issue attempt recorded as not issued',
            detailsJson: {
                category: 'custom',
                event: 'crm_invoice_attempt_reconciled',
                attemptId: attempt.id,
                connectionId: attempt.connectionId,
                resolution: decision.kind,
                reasonCode: decision.reasonCode,
                providerInvoiceId: decision.kind === 'LINK' ? decision.invoiceId : null,
                bookCheckedAt: decision.bookCheckedAt.toISOString(),
            },
        });
        const result = await issueResult(db, ctx, intentId, attempt.id, false);
        return {
            outcome: decision.kind === 'LINK' ? 'LINKED' : 'NOT_ISSUED',
            intent: result.intent,
            attempt: result.attempt,
            link: result.link,
            reason: null,
            conflictingIntentId: null,
            replayed: false,
        };
    });
    if ('conflict' in written) return unresolved(ctx, ac, 'INVOICE_ON_ANOTHER_INTENT', written.conflict);
    return written;
}
