/**
 * Recording a lost book invoice's attempt again after a database restore
 * (Inflect Business, P13 follow-up). A finance reviewer's act: a person
 * holding `crm.finance_review`, never a key.
 *
 * A restore keeps CRM held (`ModuleDispatchHold`) until its checks pass. When
 * the lost timeline issued an invoice through an accounting connection, the
 * book still holds it under the attempt's tag (`inflect:<id>`), no attempt in
 * the restored database does, and PROVIDER_RECORDS fails with
 * `BOOK_TAG_UNRECORDED`: issuing the entry again would bill the customer twice.
 *
 * `listCrmLostBookInvoices` shows those invoices while CRM is held, each with
 * the finance entries whose currency and gross are its own. It proposes and
 * never links: which entry an invoice belongs to is finance's to say.
 *
 * `recoverCrmLostBookInvoice` takes the connection, the invoice (its id in the
 * book, or its tag) and the entry. CRM reads the book OUTSIDE any transaction:
 * the whole search the check makes, and the invoice itself. It refuses, by
 * name, a book it could not read in full, an invoice that is not there, one
 * that does not carry exactly one attempt tag or shares it with another
 * invoice, a tag an attempt of this workspace already records, other figures
 * than the entry's, and an invoice linked to another entry. Then, in ONE
 * transaction, it writes the attempt with that tag (a new id: the tag is
 * random and never named the lost row), takes a queued entry to ISSUING on the
 * connection, and settles the attempt ACCEPTED / RECOVERED_FROM_BOOK with the
 * effective invoice link and the entry LINKED, exactly as an issue would.
 *
 * It sends nothing, so it works while the hold is open (the only time it
 * does), with the connection's writes off, on a stopped connection, and
 * whatever the brake on new attempts says. The request that made the invoice
 * was lost with the database, so `requestHash` is the hash of what the book
 * showed instead (`recoveredFromBookAt` says so). An entry that is held, handed
 * off, in review or linked is refused with its status, one issued through
 * another connection with that connection, and one with an attempt still
 * unsettled is reconciled first.
 */
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { readOpenModuleDispatchHold } from '@/app-layer/automation/module-dispatch-hold';
import { badRequest, ConflictError, internal, notFound } from '@/lib/errors/types';
import { CRM_INVOICE_ATTEMPT_TAG, CRM_INVOICE_ISSUE_CONTRACT, confirmReadBack } from '@/lib/crm/accounting/issue';
import type { AccountingInvoiceRecord } from '@/lib/crm/accounting/contract';
import { assertCrmFinanceReviewer, isRecordId } from './policy';
import { readConnection, type ConnectionRow } from './accounting-connections';
import { attemptSelect, intentSelect, readVisibleIntent, sha256Of, toView, type AttemptRow, type IntentRow } from './invoice-intents';
import {
    adapterFor,
    attemptTagsOf,
    boundedInvoiceNumber,
    issueResult,
    linkAttemptInTx,
    linkedElsewhere,
    lockIntent,
    matchesFigures,
    parseCommand,
    readIntentRow,
    searchBookForUnrecorded,
    searchUnrecordedBooks,
    staleIntent,
    type BookSearch,
    type CrmInvoiceIssueResult,
} from './invoice-issue';

/** The most lost invoices one list shows; more is said, never hidden. */
export const CRM_LOST_BOOK_INVOICES_MAX = 50;
/** The most finance entries one list reads as candidates. */
export const CRM_LOST_BOOK_CANDIDATES_MAX = 500;

/** Why an entry with the invoice's figures cannot take it as it stands. */
export type CrmLostInvoiceCandidateBlock = 'HELD' | 'ATTEMPT_OPEN';

export interface CrmLostInvoiceCandidate {
    intentId: string;
    /** The version to name in the recovery. */
    version: number;
    /** `Q-0001`. */
    quoteReference: string;
    revisionNumber: number;
    buyerName: string;
    status: IntentRow['status'];
    /** The invoice names the customer the entry's account is linked to on the connection now. */
    sameCustomer: boolean;
    /** Null when the entry can take the invoice now. */
    blocked: CrmLostInvoiceCandidateBlock | null;
}

export interface CrmLostBookInvoice {
    connectionId: string;
    connectionLabel: string;
    /** The invoice's id in the book. */
    externalId: string;
    invoiceNumber: string | null;
    attemptReference: string;
    currency: string | null;
    grossMinor: number | null;
    candidates: CrmLostInvoiceCandidate[];
}

export interface CrmLostBookInvoices {
    /** CRM is held after a restore. While it is not, no book is read and the list is empty. */
    held: boolean;
    invoices: CrmLostBookInvoice[];
    /** More lost invoices, or more entries with their figures, than one list shows. */
    truncated: boolean;
    /** Books that could not be read in full: an invoice in one may be missing here. */
    unreadBooks: Array<{ connectionId: string; connectionLabel: string | null; reason: NonNullable<BookSearch['incompleteReason']> }>;
}

export interface RecoverCrmLostBookInvoiceInput {
    connectionId: string;
    intentId: string;
    /** The entry's version as read. */
    expectedVersion: number;
    /** The invoice's id in the book, in digits; or name its tag. */
    externalReference?: string | null;
    /** The tag the invoice carries (`inflect:…`); or name its id. */
    attemptReference?: string | null;
    commandId: string;
}

const OPEN_STATES = ['DISPATCHING', 'UNKNOWN'] as const;

const notHeld = () => new ConflictError('CRM is not held after a restore.', { reason: 'CRM_RESTORE_NOT_HELD' });

const bookUnreadable = (incompleteReason: BookSearch['incompleteReason']) =>
    new ConflictError('The book could not be read in full, so nothing was recorded. Try again later.', {
        reason: 'CRM_INVOICE_RECOVERY_BOOK_UNREADABLE',
        incompleteReason,
    });

const tagRecorded = (attempt: { id: string; intentId: string }) =>
    new ConflictError('An issue attempt already records this invoice’s tag.', {
        reason: 'CRM_INVOICE_RECOVERY_TAG_RECORDED',
        attemptId: attempt.id,
        intentId: attempt.intentId,
    });

// ─── What the book holds that the database lost ─────────────────────────────

/**
 * The book invoices CRM issued in the lost timeline, while CRM is held after a
 * restore: every one that keeps the hold's PROVIDER_RECORDS check from
 * passing, with the entries its figures match. Nothing is chosen or linked.
 */
export async function listCrmLostBookInvoices(ctx: RequestContext): Promise<CrmLostBookInvoices> {
    await assertCrmFinanceReviewer(ctx, 'CrmInvoiceIntent', 'book-recoveries');
    const hold = await runInTenantContext(ctx, (db) => readOpenModuleDispatchHold(db, ctx.tenantId, 'CRM'));
    if (!hold) return { held: false, invoices: [], truncated: false, unreadBooks: [] };

    const { books, unsearchedConnectionId } = await searchUnrecordedBooks(ctx, hold.restoredFromAt);
    const found = books.flatMap(({ connection, search, unrecordedTags }) => {
        const lost = new Set(unrecordedTags);
        return search.records.flatMap((record) => attemptTagsOf(record).filter((tag) => lost.has(tag)).map((tag) => ({ connection, record, tag })));
    });
    const shown = found.slice(0, CRM_LOST_BOOK_INVOICES_MAX);
    const { candidatesOf, cut } = await readCandidates(ctx, shown);
    return {
        held: true,
        invoices: shown.map(({ connection, record, tag }) => ({
            connectionId: connection.id,
            connectionLabel: connection.connectionLabel,
            externalId: record.externalId,
            invoiceNumber: boundedInvoiceNumber(record.invoiceNumber),
            attemptReference: tag,
            currency: record.currency,
            grossMinor: record.grossMinor,
            candidates: candidatesOf(connection, record),
        })),
        truncated: cut || found.length > shown.length,
        unreadBooks: [
            ...(unsearchedConnectionId ? [{ connectionId: unsearchedConnectionId, connectionLabel: null, reason: 'TRUNCATED' as const }] : []),
            ...books.flatMap((b) =>
                b.search.incompleteReason
                    ? [{ connectionId: b.connection.id, connectionLabel: b.connection.connectionLabel, reason: b.search.incompleteReason }]
                    : [],
            ),
        ],
    };
}

/** The entries that could be the ones the shown invoices were issued for: same currency and gross, and not taken by another route. */
async function readCandidates(
    ctx: RequestContext,
    shown: ReadonlyArray<{ connection: ConnectionRow; record: AccountingInvoiceRecord }>,
): Promise<{ candidatesOf: (connection: ConnectionRow, record: AccountingInvoiceRecord) => CrmLostInvoiceCandidate[]; cut: boolean }> {
    const figures = shown.flatMap(({ record }) =>
        record.currency !== null && record.grossMinor !== null ? [{ currency: record.currency, grossMinor: record.grossMinor }] : [],
    );
    if (figures.length === 0) return { candidatesOf: () => [], cut: false };
    return runInTenantContext(ctx, async (db) => {
        const rows = await db.crmInvoiceIntent.findMany({
            where: { tenantId: ctx.tenantId, status: { in: ['QUEUED', 'HELD', 'ISSUING'] }, OR: figures },
            orderBy: [{ offeredAt: 'desc' }, { id: 'desc' }],
            take: CRM_LOST_BOOK_CANDIDATES_MAX + 1,
            select: intentSelect,
        });
        const intents = rows.slice(0, CRM_LOST_BOOK_CANDIDATES_MAX);
        const [open, customers] = await Promise.all([
            db.crmInvoiceAttempt.findMany({
                where: { tenantId: ctx.tenantId, intentId: { in: intents.map((i) => i.id) }, state: { in: [...OPEN_STATES] } },
                select: { intentId: true },
                // One open attempt per intent (partial unique).
                take: CRM_LOST_BOOK_CANDIDATES_MAX,
            }),
            db.crmAccountingCustomerLink.findMany({
                where: {
                    tenantId: ctx.tenantId,
                    state: 'EFFECTIVE',
                    connectionId: { in: [...new Set(shown.map((s) => s.connection.id))] },
                    accountId: { in: [...new Set(intents.map((i) => i.accountId))] },
                },
                select: { connectionId: true, accountId: true, externalCustomerId: true },
                // One effective link per account and connection; both are bounded above.
                take: CRM_LOST_BOOK_CANDIDATES_MAX * CRM_LOST_BOOK_INVOICES_MAX,
            }),
        ]);
        const busy = new Set(open.map((a) => a.intentId));
        const customerOf = new Map(customers.map((c) => [`${c.connectionId}:${c.accountId}`, c.externalCustomerId]));
        return {
            cut: rows.length > intents.length,
            candidatesOf: (connection, record) =>
                intents
                    .filter((i) => matchesFigures(record, i) && (i.status !== 'ISSUING' || i.issuerConnectionId === connection.id))
                    .map((i): CrmLostInvoiceCandidate => {
                        const view = toView(i);
                        const customer = customerOf.get(`${connection.id}:${i.accountId}`);
                        return {
                            intentId: i.id,
                            version: i.version,
                            quoteReference: view.quoteReference,
                            revisionNumber: view.revisionNumber,
                            buyerName: view.buyerName,
                            status: i.status,
                            sameCustomer: customer !== undefined && customer === record.customerExternalId,
                            blocked: i.status === 'HELD' ? 'HELD' : busy.has(i.id) ? 'ATTEMPT_OPEN' : null,
                        };
                    }),
        };
    });
}

// ─── Recording it again ─────────────────────────────────────────────────────

type NamedInvoice = { externalReference: string; attemptReference: null } | { externalReference: null; attemptReference: string };

function parseNamedInvoice(input: RecoverCrmLostBookInvoiceInput): NamedInvoice {
    const externalReference = typeof input.externalReference === 'string' ? input.externalReference.trim() : '';
    const attemptReference = typeof input.attemptReference === 'string' ? input.attemptReference.trim() : '';
    if (externalReference && !attemptReference && /^[0-9]{1,18}$/.test(externalReference)) return { externalReference, attemptReference: null };
    if (attemptReference && !externalReference && CRM_INVOICE_ATTEMPT_TAG.test(attemptReference)) return { externalReference: null, attemptReference };
    throw badRequest('Name the invoice by its id in the book, in digits, or by its tag, not both.', {
        reason: 'CRM_INVOICE_RECOVERY_REFERENCE',
        field: attemptReference ? 'attemptReference' : 'externalReference',
    });
}

/** Refuse an entry a lost invoice cannot belong to, or cannot be recorded on as it stands. */
async function assertRecoverable(db: PrismaTx, ctx: RequestContext, intent: IntentRow, input: RecoverCrmLostBookInvoiceInput): Promise<void> {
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
        throw new ConflictError('Only a queued entry, or one issuing through this connection, takes a lost invoice.', {
            reason: 'CRM_INVOICE_INTENT_STATE',
            status: intent.status,
            issuer: intent.issuer,
        });
    }
    const open = await db.crmInvoiceAttempt.findFirst({
        where: { tenantId: ctx.tenantId, intentId: intent.id, state: { in: [...OPEN_STATES] } },
        select: { id: true },
    });
    if (open) {
        throw new ConflictError('This entry has an attempt whose outcome is not known: reconcile it first.', { reason: 'CRM_INVOICE_ATTEMPT_OPEN', attemptId: open.id });
    }
}

interface ReadInvoice {
    invoiceId: string;
    invoiceNumber: string | null;
    attemptReference: string;
    currency: string;
    grossMinor: number;
    readAt: Date;
}

/** Read the named invoice in the book, outside any transaction, and refuse one that is not this entry's lost invoice. */
async function readLostInvoice(
    ctx: RequestContext,
    args: { connection: ConnectionRow; intent: IntentRow; named: NamedInvoice; restoredFromAt: Date },
): Promise<ReadInvoice> {
    const { connection, intent, named } = args;
    const { search } = await searchBookForUnrecorded(ctx, connection, args.restoredFromAt);
    if (!search.complete) {
        throw bookUnreadable(search.incompleteReason);
    }
    const notInBook = () => new ConflictError('The book holds no such invoice since the restore point.', { reason: 'CRM_INVOICE_RECOVERY_NOT_IN_BOOK' });
    const matching = search.records.filter((r) =>
        named.externalReference !== null ? r.externalId === named.externalReference : attemptTagsOf(r).includes(named.attemptReference),
    );
    if (matching.length === 0) throw notInBook();
    const record = matching[0];
    const tags = attemptTagsOf(record);
    if (tags.length !== 1 || !CRM_INVOICE_ATTEMPT_TAG.test(tags[0])) {
        throw new ConflictError('The invoice does not carry one issue attempt’s tag, so it is not a lost attempt’s.', { reason: 'CRM_INVOICE_RECOVERY_TAG' });
    }
    const [attemptReference] = tags;
    if (search.records.filter((r) => attemptTagsOf(r).includes(attemptReference)).length > 1) {
        throw new ConflictError('More than one invoice in the book carries this tag: settle them in the book first.', { reason: 'CRM_INVOICE_RECOVERY_TAG_REPEATED' });
    }
    const readBack = await adapterFor(ctx, connection).getInvoiceClosing(record.externalId);
    const readAt = new Date();
    if (!readBack.ok) {
        if (readBack.code === 'NOT_FOUND') throw notInBook();
        throw bookUnreadable('BOOK_UNREADABLE');
    }
    if (!matchesFigures(record, intent) || !confirmReadBack(intent, readBack).confirmed) {
        throw new ConflictError('The invoice’s currency or gross is not this entry’s.', { reason: 'CRM_INVOICE_RECOVERY_FIGURES' });
    }
    return {
        invoiceId: record.externalId,
        invoiceNumber: boundedInvoiceNumber(record.invoiceNumber),
        attemptReference,
        currency: intent.currency,
        grossMinor: intent.grossMinor,
        readAt,
    };
}

/**
 * Record the attempt a restore lost, from the invoice the book holds under its
 * tag, on the finance entry a reviewer names. The same command again answers
 * what it recorded, also after CRM is released.
 */
export async function recoverCrmLostBookInvoice(ctx: RequestContext, input: RecoverCrmLostBookInvoiceInput): Promise<CrmInvoiceIssueResult> {
    await assertCrmFinanceReviewer(ctx, 'CrmInvoiceIntent', input.intentId);
    parseCommand(input);
    const named = parseNamedInvoice(input);
    if (!isRecordId(input.connectionId)) {
        throw notFound('Accounting connection not found.', { reason: 'CRM_ACCOUNTING_CONNECTION_NOT_FOUND' });
    }
    const fingerprint = sha256Of({
        scope: 'recover-from-book',
        userId: ctx.userId ?? null,
        intentId: input.intentId,
        connectionId: input.connectionId,
        externalReference: named.externalReference,
        attemptReference: named.attemptReference,
        expectedVersion: input.expectedVersion,
    });
    const replayIn = async (db: PrismaTx): Promise<CrmInvoiceIssueResult | null> => {
        const row = await db.crmInvoiceAttempt.findFirst({ where: { tenantId: ctx.tenantId, commandId: input.commandId }, select: attemptSelect });
        if (!row) return null;
        if (row.intentId !== input.intentId || row.startedByUserId !== ctx.userId || row.commandFingerprint !== fingerprint) {
            throw new ConflictError('That command id was already used for another step.', { reason: 'CRM_INVOICE_ATTEMPT_COMMAND_REUSED' });
        }
        return issueResult(db, ctx, input.intentId, row.id, true);
    };

    const before = await runInTenantContext(ctx, async (db) => {
        const replay = await replayIn(db);
        if (replay) return { replay };
        const hold = await readOpenModuleDispatchHold(db, ctx.tenantId, 'CRM');
        if (!hold) throw notHeld();
        const intent = await readVisibleIntent(db, ctx, input.intentId);
        const connection = await readConnection(db, ctx, input.connectionId);
        await assertRecoverable(db, ctx, intent, input);
        return { replay: null, intent, connection, restoredFromAt: hold.restoredFromAt };
    });
    if (before.replay) return before.replay;
    const { connection } = before;
    const invoice = await readLostInvoice(ctx, { connection, intent: before.intent, named, restoredFromAt: before.restoredFromAt });

    return runInTenantContext(ctx, async (db) => {
        // Two recoveries of one invoice queue here, whichever entries they name.
        await db.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', `crm-book-recovery:${ctx.tenantId}:${invoice.attemptReference}`);
        await lockIntent(db, ctx, input.intentId);
        const raced = await replayIn(db);
        if (raced) return raced;
        if (!(await readOpenModuleDispatchHold(db, ctx.tenantId, 'CRM'))) throw notHeld();
        // Asked of the whole workspace, whatever connection recorded it.
        const recorded = await db.crmInvoiceAttempt.findFirst({
            where: { tenantId: ctx.tenantId, attemptReference: invoice.attemptReference },
            select: { id: true, intentId: true },
        });
        if (recorded) throw tagRecorded(recorded);
        const elsewhere = await linkedElsewhere(db, ctx, connection.id, invoice.invoiceId, input.intentId);
        if (elsewhere) {
            throw new ConflictError('That invoice is already linked to another entry.', { reason: 'CRM_INVOICE_RECOVERY_INVOICE_LINKED', conflictingIntentId: elsewhere });
        }
        const intent = await readIntentRow(db, ctx, input.intentId);
        await assertRecoverable(db, ctx, intent, input);

        const attempt = await writeRecoveredAttempt(db, ctx, { intent, connection, invoice, commandId: input.commandId, fingerprint });
        const { linkId } = await linkAttemptInTx(db, ctx, {
            intent: await readIntentRow(db, ctx, intent.id),
            attempt,
            connection,
            invoiceId: invoice.invoiceId,
            invoiceNumber: invoice.invoiceNumber,
            // The book's records carry no time CRM can read: when CRM read it.
            sourceTimestamp: invoice.readAt,
            commandId: `recover/${attempt.id}`,
            attemptData: {
                state: 'ACCEPTED',
                outcomeCode: 'RECOVERED_FROM_BOOK',
                providerInvoiceId: invoice.invoiceId,
                providerInvoiceNumber: invoice.invoiceNumber,
                answeredAt: invoice.readAt,
            },
        });
        await logEvent(db, ctx, {
            action: 'CRM_INVOICE_ATTEMPT_RECOVERED',
            entityType: 'CrmInvoiceIntent',
            entityId: intent.id,
            details: 'Issue attempt lost by a database restore recorded again from the accounting book',
            detailsJson: {
                category: 'custom',
                event: 'crm_invoice_attempt_recovered',
                attemptId: attempt.id,
                attemptReference: invoice.attemptReference,
                connectionId: connection.id,
                linkId,
                providerInvoiceId: invoice.invoiceId,
                fromStatus: intent.status,
                currency: invoice.currency,
                grossMinor: invoice.grossMinor,
            },
        });
        return issueResult(db, ctx, intent.id, attempt.id, false);
    });
}

/** The attempt under the lost one's tag, and a queued entry taken to ISSUING on the connection with it. */
async function writeRecoveredAttempt(
    db: PrismaTx,
    ctx: RequestContext,
    args: { intent: IntentRow; connection: ConnectionRow; invoice: ReadInvoice; commandId: string; fingerprint: string },
): Promise<AttemptRow> {
    const { intent, connection, invoice } = args;
    const last = await db.crmInvoiceAttempt.findFirst({
        where: { tenantId: ctx.tenantId, intentId: intent.id },
        orderBy: { attemptNumber: 'desc' },
        select: { attemptNumber: true },
    });
    const attempt = await db.crmInvoiceAttempt.create({
        data: {
            tenantId: ctx.tenantId,
            intentId: intent.id,
            connectionId: connection.id,
            attemptNumber: (last?.attemptNumber ?? 0) + 1,
            contractVersion: CRM_INVOICE_ISSUE_CONTRACT,
            // The lost request cannot be hashed again: this is what the book showed.
            requestHash: sha256Of({
                scope: 'recovered-from-book',
                connectionId: connection.id,
                invoiceId: invoice.invoiceId,
                invoiceNumber: invoice.invoiceNumber,
                attemptReference: invoice.attemptReference,
                currency: invoice.currency,
                grossMinor: invoice.grossMinor,
            }),
            attemptReference: invoice.attemptReference,
            recoveredFromBookAt: invoice.readAt,
            startedByUserId: ctx.userId as string,
            commandId: args.commandId,
            commandFingerprint: args.fingerprint,
        },
        select: attemptSelect,
    });
    if (intent.status !== 'QUEUED') return attempt;
    const moved = await db.crmInvoiceIntent.updateMany({
        where: { tenantId: ctx.tenantId, id: intent.id, version: intent.version, status: 'QUEUED', issuer: null },
        data: {
            status: 'ISSUING',
            issuer: 'CONNECTION',
            issuerConnectionId: connection.id,
            issuerLockedAt: invoice.readAt,
            version: { increment: 1 },
        },
    });
    if (moved.count !== 1) throw internal('An intent read under its lock moved.');
    await db.crmInvoiceIntentEvent.create({
        data: {
            tenantId: ctx.tenantId,
            intentId: intent.id,
            kind: 'ISSUE_STARTED',
            fromStatus: 'QUEUED',
            toStatus: 'ISSUING',
            toVersion: intent.version + 1,
            attemptId: attempt.id,
            actorUserId: ctx.userId as string,
            // `/` is outside every caller's key alphabet: the attempt's own step.
            commandId: `recover/${attempt.id}`,
            commandFingerprint: sha256Of({ scope: 'recovered-from-book', attemptId: attempt.id, connectionId: connection.id }),
        },
    });
    return attempt;
}
