/**
 * An issued invoice's balance and standing (Inflect Business P07.3b), each a
 * fact of its own: what is unpaid on it as one source stated it at one time,
 * and whether it was delivered, voided or disputed. Everything written here is
 * a finance reviewer's: a person holding `crm.finance_review`, never a key. A
 * seller reads the dimensions with the intent (`invoice-status-view.ts`) and
 * changes none of them.
 *
 * REFRESHING (`refreshCrmInvoiceBalance`) reads the closing operations of the
 * book's invoice that a LINKED intent's effective reference names, through the
 * reference's own connection (a PROVIDER link). The answer is recorded as a
 * CONNECTION_READ, with the time CRM read it and how many closing operations
 * the book listed, only when it names the intent's currency and gross. A book
 * that cannot be read (UNREADABLE) or answers another amount (MISMATCH) writes
 * nothing but an audit row: the last observation stays, with its time, and
 * nothing reads as zero.
 *
 * A CHECK (`recordCrmInvoiceBalanceCheck`) records what finance's own books
 * show is unpaid, as decimal text, with the time they show it at: the one way
 * to keep a balance for an invoice recorded by hand, and a way to state one
 * the book cannot be read for. A check is CORRECTED by a new check naming it,
 * with a closed reason (OTHER needs the note); the corrected one stays in the
 * history and stops counting, and `ENTERED_IN_ERROR` withdraws it without
 * figures. A connection read is never corrected: the next read supersedes it.
 *
 * A FACT (`recordCrmInvoiceFact`) records that the invoice was DELIVERED, was
 * VOIDED (one standing void), or that a dispute was OPENED or CLOSED (one open
 * at a time), with when it happened and a closed code; a fact recorded in
 * error is RETRACTED by a new fact naming it (for a dispute fact, the last
 * one). Under the intent's row lock, so two at once cannot both pass the
 * sequence check.
 *
 * Every step takes a workspace-unique command id: the same command again
 * answers the first result, another step under it is refused. Nothing here
 * issues, reissues or voids an invoice in a book, sends a message, or touches
 * a payment.
 */
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { parseAmountToMinor } from '@/lib/crm/money';
import { singleLineText } from '@/lib/crm/invoice-reference';
import { accountingAdapterFor } from '@/lib/crm/accounting/resolve';
import {
    CRM_INVOICE_BALANCE_CORRECTIONS,
    CRM_INVOICE_FACT_KINDS,
    factRefusal,
    isFactCodeOf,
    liveObservations,
    type CrmInvoiceBalanceCorrection,
    type CrmInvoiceFactKind,
} from '@/lib/crm/invoice-status';
import { assertCrmFinanceReviewer, isRecordId } from './policy';
import { CRM_COMMAND_KEY } from './deals';
import { quoteText } from './quote-values';
import { assertConnectionInUse, readConnection } from './accounting-connections';
import { fixtureBookFor } from './invoice-issue';
import { CRM_INVOICE_INTENT_NOTE_MAX, linkSelect, readVisibleIntent, sha256Of, type IntentRow, type LinkRow } from './invoice-intents';
import {
    CRM_INVOICE_STATUS_ROWS_MAX,
    factSelect,
    invoiceStatusInTx,
    observationSelect,
    toFactFacts,
    toFactView,
    toObservationFacts,
    toObservationView,
    type CrmInvoiceBalanceObservationView,
    type CrmInvoiceStatusFactView,
    type CrmInvoiceStatusView,
    type ObservationRow,
    type FactRow,
} from './invoice-status-view';

/** How far ahead of the server's clock a stated time may be. */
const SOURCE_TIME_SKEW_MS = 5 * 60 * 1000;
/** The longest credit note number a void keeps. */
export const CRM_INVOICE_FACT_REFERENCE_MAX = 100;

export interface RefreshCrmInvoiceBalanceInput {
    commandId: string;
}

export interface RecordCrmInvoiceBalanceCheckInput {
    /** What is unpaid, as decimal text in the intent's currency. Absent on a withdrawal. */
    unpaid?: string | null;
    /** The time finance's books show it at (ISO). Absent on a withdrawal. */
    sourceTimestamp?: string | null;
    /** The finance check this one corrects. */
    correctsObservationId?: string | null;
    correctionCode?: string | null;
    note?: string | null;
    commandId: string;
}

export interface RecordCrmInvoiceFactInput {
    kind: string;
    code: string;
    /** When it happened (ISO); absent on a retraction. */
    occurredAt?: string | null;
    /** A void's credit note number. */
    externalReference?: string | null;
    /** The fact a retraction retracts. */
    retractsFactId?: string | null;
    note?: string | null;
    commandId: string;
}

export type CrmInvoiceBalanceRefreshOutcome = 'RECORDED' | 'UNREADABLE' | 'MISMATCH';

export interface CrmInvoiceBalanceResult {
    outcome: CrmInvoiceBalanceRefreshOutcome;
    /** UNREADABLE: the adapter's failure code; MISMATCH: `AMOUNT_MISMATCH` or `CURRENCY_MISMATCH`. */
    reason: string | null;
    /** The observation written (RECORDED), or null. */
    observation: CrmInvoiceBalanceObservationView | null;
    status: CrmInvoiceStatusView;
    replayed: boolean;
}

export interface CrmInvoiceFactResult {
    fact: CrmInvoiceStatusFactView;
    status: CrmInvoiceStatusView;
    replayed: boolean;
}

// ─── Shared steps ───────────────────────────────────────────────────────────

function parseCommandId(commandId: string): void {
    if (!CRM_COMMAND_KEY.test(commandId ?? '')) {
        throw badRequest('A command key is 8 to 200 letters, digits or . _ : -', { reason: 'CRM_COMMAND_ID_INVALID', field: 'commandId' });
    }
}

async function lockIntent(db: PrismaTx, ctx: RequestContext, intentId: string): Promise<void> {
    await db.$queryRawUnsafe('SELECT "id" FROM "CrmInvoiceIntent" WHERE "tenantId" = $1 AND "id" = $2 FOR UPDATE', ctx.tenantId, intentId);
}

/** A stated time: present, a time, and not in the future; or why it is not. */
function statedTime(value: unknown): Date | 'MISSING' | 'FUTURE' {
    const when = typeof value === 'string' && value.trim() ? new Date(value) : null;
    if (!when || Number.isNaN(when.getTime())) return 'MISSING';
    if (when.getTime() > Date.now() + SOURCE_TIME_SKEW_MS) return 'FUTURE';
    return when;
}

/** The intent, LINKED, and its effective invoice reference; refused otherwise. */
async function readLinkedInvoice(db: PrismaTx, ctx: RequestContext, intentId: string): Promise<{ intent: IntentRow; link: LinkRow }> {
    const intent = await readVisibleIntent(db, ctx, intentId);
    const link = intent.status === 'LINKED'
        ? await db.crmInvoiceLink.findFirst({ where: { tenantId: ctx.tenantId, intentId, state: 'EFFECTIVE' }, select: linkSelect })
        : null;
    if (!link) {
        throw new ConflictError('The entry has no issued invoice to record this for.', { reason: 'CRM_INVOICE_NOT_LINKED', status: intent.status });
    }
    return { intent, link };
}

/** Under the lock: the same intent still LINKED to the same invoice the caller decided on. */
async function assertSameInvoice(db: PrismaTx, ctx: RequestContext, intentId: string, linkId: string): Promise<IntentRow> {
    const now = await readLinkedInvoice(db, ctx, intentId);
    if (now.link.id !== linkId) {
        throw new ConflictError('The entry’s invoice changed since you read it.', { reason: 'CRM_INVOICE_LINK_CHANGED' });
    }
    return now.intent;
}

/** Under the lock: refused once the intent keeps as many rows of the kind as one read returns. */
async function assertRoomFor(db: PrismaTx, ctx: RequestContext, intentId: string, table: 'observations' | 'facts'): Promise<void> {
    const kept = table === 'observations'
        ? await db.crmInvoiceBalanceObservation.count({ where: { tenantId: ctx.tenantId, intentId } })
        : await db.crmInvoiceStatusFact.count({ where: { tenantId: ctx.tenantId, intentId } });
    if (kept >= CRM_INVOICE_STATUS_ROWS_MAX) {
        throw new ConflictError('This entry’s invoice history is full.', { reason: 'CRM_INVOICE_STATUS_HISTORY_FULL', max: CRM_INVOICE_STATUS_ROWS_MAX });
    }
}

async function statusOf(db: PrismaTx, ctx: RequestContext, intentId: string): Promise<CrmInvoiceStatusView> {
    const intent = await readVisibleIntent(db, ctx, intentId);
    const link = await db.crmInvoiceLink.findFirst({ where: { tenantId: ctx.tenantId, intentId, state: 'EFFECTIVE' }, select: { id: true } });
    return invoiceStatusInTx(db, ctx, intent, link?.id ?? null, true);
}

async function observationView(db: PrismaTx, ctx: RequestContext, row: ObservationRow): Promise<CrmInvoiceBalanceObservationView> {
    const corrector = await db.crmInvoiceBalanceObservation.findFirst({
        where: { tenantId: ctx.tenantId, correctsObservationId: row.id },
        select: { id: true },
    });
    return toObservationView(row, corrector?.id ?? null);
}

async function factView(db: PrismaTx, ctx: RequestContext, row: FactRow): Promise<CrmInvoiceStatusFactView> {
    const retractor = await db.crmInvoiceStatusFact.findFirst({ where: { tenantId: ctx.tenantId, retractsFactId: row.id }, select: { id: true } });
    return toFactView(row, retractor?.id ?? null);
}

async function observationReplay(
    db: PrismaTx,
    ctx: RequestContext,
    intentId: string,
    commandId: string,
    fingerprint: string,
): Promise<CrmInvoiceBalanceResult | null> {
    const row = await db.crmInvoiceBalanceObservation.findFirst({ where: { tenantId: ctx.tenantId, commandId }, select: observationSelect });
    if (!row) return null;
    if (row.intentId !== intentId || row.recordedByUserId !== ctx.userId || row.commandFingerprint !== fingerprint) {
        throw new ConflictError('That command id was already used for another step.', { reason: 'CRM_INVOICE_BALANCE_COMMAND_REUSED' });
    }
    return { outcome: 'RECORDED', reason: null, observation: await observationView(db, ctx, row), status: await statusOf(db, ctx, intentId), replayed: true };
}

async function factReplay(
    db: PrismaTx,
    ctx: RequestContext,
    intentId: string,
    commandId: string,
    fingerprint: string,
): Promise<CrmInvoiceFactResult | null> {
    const row = await db.crmInvoiceStatusFact.findFirst({ where: { tenantId: ctx.tenantId, commandId }, select: factSelect });
    if (!row) return null;
    if (row.intentId !== intentId || row.recordedByUserId !== ctx.userId || row.commandFingerprint !== fingerprint) {
        throw new ConflictError('That command id was already used for another step.', { reason: 'CRM_INVOICE_FACT_COMMAND_REUSED' });
    }
    return { fact: await factView(db, ctx, row), status: await statusOf(db, ctx, intentId), replayed: true };
}

// ─── Refreshing from the book ───────────────────────────────────────────────

/**
 * Read what the book shows is unpaid on the intent's invoice, and record it
 * when it is the intent's invoice in its currency for its gross. Anything
 * else writes nothing but an audit row: the last observation stands.
 */
export async function refreshCrmInvoiceBalance(
    ctx: RequestContext,
    intentId: string,
    input: RefreshCrmInvoiceBalanceInput,
): Promise<CrmInvoiceBalanceResult> {
    await assertCrmFinanceReviewer(ctx, 'CrmInvoiceIntent', intentId);
    parseCommandId(input.commandId);
    const fingerprint = sha256Of({ scope: 'balance-refresh', userId: ctx.userId ?? null, intentId });

    const prior = await runInTenantContext(ctx, (db) => observationReplay(db, ctx, intentId, input.commandId, fingerprint));
    if (prior) return prior;

    const target = await runInTenantContext(ctx, async (db) => {
        const { intent, link } = await readLinkedInvoice(db, ctx, intentId);
        if (link.linkSource !== 'PROVIDER' || !link.connectionId || !link.providerInvoiceId) {
            throw new ConflictError('This invoice was recorded by hand, so CRM cannot read it from a book. Record a check from your books.', {
                reason: 'CRM_INVOICE_BALANCE_NOT_CONNECTED',
            });
        }
        const connection = await readConnection(db, ctx, link.connectionId);
        assertConnectionInUse(connection);
        return { intent, link, connection, providerInvoiceId: link.providerInvoiceId };
    });

    // The book is read outside any transaction: nothing waits on it.
    const adapter = accountingAdapterFor(target.connection, { book: fixtureBookFor(ctx, target.connection.id) });
    const closing = await adapter.getInvoiceClosing(target.providerInvoiceId);
    const readAt = new Date();
    const refused: { outcome: 'UNREADABLE' | 'MISMATCH'; reason: string } | null = !closing.ok
        ? { outcome: 'UNREADABLE', reason: closing.code }
        : closing.value.currency !== target.intent.currency
            ? { outcome: 'MISMATCH', reason: 'CURRENCY_MISMATCH' }
            : closing.value.amountMinor !== target.intent.grossMinor
                ? { outcome: 'MISMATCH', reason: 'AMOUNT_MISMATCH' }
                : null;
    if (refused || !closing.ok) {
        const outcome = refused ?? { outcome: 'UNREADABLE' as const, reason: 'UNREADABLE' };
        return runInTenantContext(ctx, async (db) => {
            await logEvent(db, ctx, {
                action: outcome.outcome === 'UNREADABLE' ? 'CRM_INVOICE_BALANCE_UNREADABLE' : 'CRM_INVOICE_BALANCE_MISMATCH',
                entityType: 'CrmInvoiceIntent',
                entityId: intentId,
                details: outcome.outcome === 'UNREADABLE'
                    ? 'Invoice balance could not be read from the accounting connection'
                    : 'Accounting connection answered another invoice amount or currency',
                detailsJson: {
                    category: 'custom',
                    event: outcome.outcome === 'UNREADABLE' ? 'crm_invoice_balance_unreadable' : 'crm_invoice_balance_mismatch',
                    linkId: target.link.id,
                    connectionId: target.connection.id,
                    reason: outcome.reason,
                    readAt: readAt.toISOString(),
                },
            });
            return { outcome: outcome.outcome, reason: outcome.reason, observation: null, status: await statusOf(db, ctx, intentId), replayed: false };
        });
    }

    return runInTenantContext(ctx, async (db) => {
        await lockIntent(db, ctx, intentId);
        const raced = await observationReplay(db, ctx, intentId, input.commandId, fingerprint);
        if (raced) return raced;
        const intent = await assertSameInvoice(db, ctx, intentId, target.link.id);
        await assertRoomFor(db, ctx, intentId, 'observations');
        const row = await db.crmInvoiceBalanceObservation.create({
            data: {
                tenantId: ctx.tenantId,
                intentId: intent.id,
                linkId: target.link.id,
                observationSource: 'CONNECTION_READ',
                connectionId: target.connection.id,
                currency: closing.value.currency,
                amountMinor: closing.value.amountMinor,
                unpaidMinor: closing.value.unpaidMinor,
                operationCount: closing.value.operationCount,
                sourceTimestamp: readAt,
                recordedByUserId: ctx.userId!,
                commandId: input.commandId,
                commandFingerprint: fingerprint,
            },
            select: observationSelect,
        });
        await logEvent(db, ctx, {
            action: 'CRM_INVOICE_BALANCE_RECORDED',
            entityType: 'CrmInvoiceIntent',
            entityId: intent.id,
            details: 'Invoice balance read from the accounting connection',
            detailsJson: {
                category: 'custom',
                event: 'crm_invoice_balance_recorded',
                observationId: row.id,
                linkId: row.linkId,
                source: 'CONNECTION_READ',
                connectionId: row.connectionId,
                amountMinor: row.amountMinor,
                unpaidMinor: row.unpaidMinor,
                sourceTimestamp: readAt.toISOString(),
            },
        });
        return { outcome: 'RECORDED', reason: null, observation: toObservationView(row, null), status: await statusOf(db, ctx, intentId), replayed: false };
    });
}

// ─── Finance's checks ───────────────────────────────────────────────────────

interface ParsedCheck {
    unpaid: string | null;
    sourceTimestamp: Date | null;
    correctsObservationId: string | null;
    correctionCode: CrmInvoiceBalanceCorrection | null;
    note: string | null;
}

function parseCheck(input: RecordCrmInvoiceBalanceCheckInput): ParsedCheck {
    parseCommandId(input.commandId);
    const note = quoteText(input.note, CRM_INVOICE_INTENT_NOTE_MAX, 'note');
    const corrects = input.correctsObservationId ?? null;
    const code = input.correctionCode ?? null;
    if ((corrects === null) !== (code === null)) {
        throw badRequest('A correction names the check it corrects and why.', { reason: 'CRM_INVOICE_BALANCE_CORRECTION', field: corrects === null ? 'correctsObservationId' : 'correctionCode' });
    }
    const correctionCode = code === null
        ? null
        : (CRM_INVOICE_BALANCE_CORRECTIONS as readonly string[]).includes(code) ? (code as CrmInvoiceBalanceCorrection) : null;
    if (code !== null && !correctionCode) {
        throw badRequest('A correction names the check it corrects and why.', { reason: 'CRM_INVOICE_BALANCE_CORRECTION', field: 'correctionCode' });
    }
    if (correctionCode === 'OTHER' && !note) {
        throw badRequest('Say why, in the note.', { reason: 'CRM_INVOICE_NOTE_REQUIRED', field: 'note' });
    }
    if (correctionCode === 'ENTERED_IN_ERROR') {
        if ((input.unpaid ?? null) !== null || (input.sourceTimestamp ?? null) !== null) {
            throw badRequest('A withdrawal states no figures.', { reason: 'CRM_INVOICE_BALANCE_WITHDRAWAL_FIGURES', field: 'unpaid' });
        }
        return { unpaid: null, sourceTimestamp: null, correctsObservationId: corrects, correctionCode, note };
    }
    const unpaid = typeof input.unpaid === 'string' ? input.unpaid.trim() : '';
    if (!unpaid) {
        throw badRequest('Give what is unpaid, from nothing up to the invoice’s amount.', { reason: 'CRM_INVOICE_BALANCE_UNPAID', field: 'unpaid' });
    }
    const sourceTimestamp = statedTime(input.sourceTimestamp);
    if (sourceTimestamp === 'MISSING') {
        throw badRequest('Give the time your books show this balance at.', { reason: 'CRM_INVOICE_BALANCE_TIME', field: 'sourceTimestamp' });
    }
    if (sourceTimestamp === 'FUTURE') {
        throw badRequest('That time is in the future.', { reason: 'CRM_INVOICE_BALANCE_TIME_FUTURE', field: 'sourceTimestamp' });
    }
    return { unpaid, sourceTimestamp, correctsObservationId: corrects, correctionCode, note };
}

/**
 * Record what finance's own books show is unpaid on the intent's invoice, or
 * correct an earlier check: the corrected one stays and stops counting.
 */
export async function recordCrmInvoiceBalanceCheck(
    ctx: RequestContext,
    intentId: string,
    input: RecordCrmInvoiceBalanceCheckInput,
): Promise<CrmInvoiceBalanceResult> {
    await assertCrmFinanceReviewer(ctx, 'CrmInvoiceIntent', intentId);
    const parsed = parseCheck(input);
    const fingerprint = sha256Of({
        scope: 'balance-check',
        userId: ctx.userId ?? null,
        intentId,
        unpaid: parsed.unpaid,
        sourceTimestamp: parsed.sourceTimestamp ? parsed.sourceTimestamp.toISOString() : null,
        correctsObservationId: parsed.correctsObservationId,
        correctionCode: parsed.correctionCode,
        note: parsed.note,
    });

    return runInTenantContext(ctx, async (db) => {
        const prior = await observationReplay(db, ctx, intentId, input.commandId, fingerprint);
        if (prior) return prior;
        await lockIntent(db, ctx, intentId);
        const raced = await observationReplay(db, ctx, intentId, input.commandId, fingerprint);
        if (raced) return raced;
        const { intent, link } = await readLinkedInvoice(db, ctx, intentId);
        await assertRoomFor(db, ctx, intentId, 'observations');

        let unpaidMinor: number | null = null;
        if (parsed.unpaid !== null) {
            const amount = parseAmountToMinor(parsed.unpaid, intent.currency);
            if (!amount.ok || amount.minor < 0 || amount.minor > intent.grossMinor) {
                throw badRequest('Give what is unpaid, from nothing up to the invoice’s amount.', { reason: 'CRM_INVOICE_BALANCE_UNPAID', field: 'unpaid' });
            }
            unpaidMinor = amount.minor;
        }

        if (parsed.correctsObservationId !== null) {
            const target = isRecordId(parsed.correctsObservationId)
                ? await db.crmInvoiceBalanceObservation.findFirst({
                    where: { tenantId: ctx.tenantId, intentId, id: parsed.correctsObservationId },
                    select: observationSelect,
                })
                : null;
            if (!target) throw notFound('Balance check not found.', { reason: 'CRM_INVOICE_BALANCE_NOT_FOUND' });
            const siblings = await db.crmInvoiceBalanceObservation.findMany({
                where: { tenantId: ctx.tenantId, intentId, linkId: link.id },
                orderBy: [{ observedAt: 'desc' }, { id: 'desc' }],
                take: CRM_INVOICE_STATUS_ROWS_MAX,
                select: observationSelect,
            });
            const live = liveObservations(siblings.map(toObservationFacts), link.id);
            if (target.observationSource !== 'FINANCE_CHECK' || !live.some((o) => o.id === target.id)) {
                throw new ConflictError('Only a check finance recorded, on the entry’s invoice and still counting, can be corrected.', {
                    reason: 'CRM_INVOICE_BALANCE_NOT_CORRECTABLE',
                });
            }
        }

        const row = await db.crmInvoiceBalanceObservation.create({
            data: {
                tenantId: ctx.tenantId,
                intentId: intent.id,
                linkId: link.id,
                observationSource: 'FINANCE_CHECK',
                currency: intent.currency,
                amountMinor: unpaidMinor === null ? null : intent.grossMinor,
                unpaidMinor,
                sourceTimestamp: parsed.sourceTimestamp,
                recordedByUserId: ctx.userId!,
                correctsObservationId: parsed.correctsObservationId,
                correctionCode: parsed.correctionCode,
                observationNote: parsed.note,
                commandId: input.commandId,
                commandFingerprint: fingerprint,
            },
            select: observationSelect,
        });
        await logEvent(db, ctx, {
            action: parsed.correctsObservationId ? 'CRM_INVOICE_BALANCE_CORRECTED' : 'CRM_INVOICE_BALANCE_RECORDED',
            entityType: 'CrmInvoiceIntent',
            entityId: intent.id,
            details: parsed.correctsObservationId ? 'Invoice balance check corrected by finance' : 'Invoice balance check recorded by finance',
            detailsJson: {
                category: 'custom',
                event: parsed.correctsObservationId ? 'crm_invoice_balance_corrected' : 'crm_invoice_balance_recorded',
                observationId: row.id,
                linkId: row.linkId,
                source: 'FINANCE_CHECK',
                amountMinor: row.amountMinor,
                unpaidMinor: row.unpaidMinor,
                sourceTimestamp: row.sourceTimestamp ? row.sourceTimestamp.toISOString() : null,
                correctsObservationId: row.correctsObservationId,
                correctionCode: row.correctionCode,
            },
        });
        return { outcome: 'RECORDED', reason: null, observation: toObservationView(row, null), status: await statusOf(db, ctx, intentId), replayed: false };
    });
}

// ─── Facts ──────────────────────────────────────────────────────────────────

interface ParsedFact {
    kind: CrmInvoiceFactKind;
    code: string;
    occurredAt: Date | null;
    externalReference: string | null;
    retractsFactId: string | null;
    note: string | null;
}

function parseFact(input: RecordCrmInvoiceFactInput): ParsedFact {
    parseCommandId(input.commandId);
    const kind = (CRM_INVOICE_FACT_KINDS as readonly string[]).includes(input.kind) ? (input.kind as CrmInvoiceFactKind) : null;
    if (!kind) throw badRequest('Choose what happened to the invoice.', { reason: 'CRM_INVOICE_FACT_KIND', field: 'kind' });
    if (!isFactCodeOf(kind, input.code)) throw badRequest('Choose a reason from the list.', { reason: 'CRM_INVOICE_FACT_CODE', field: 'code' });
    const note = quoteText(input.note, CRM_INVOICE_INTENT_NOTE_MAX, 'note');
    if (input.code === 'OTHER' && !note) throw badRequest('Say why, in the note.', { reason: 'CRM_INVOICE_NOTE_REQUIRED', field: 'note' });

    const reference = input.externalReference ?? null;
    let externalReference: string | null = null;
    if (reference !== null && reference !== '') {
        externalReference = kind === 'VOIDED' ? singleLineText(reference) : null;
        if (!externalReference || externalReference.length > CRM_INVOICE_FACT_REFERENCE_MAX) {
            throw badRequest('Only a void names a credit note, on one line of at most 100 characters.', {
                reason: 'CRM_INVOICE_FACT_REFERENCE',
                field: 'externalReference',
            });
        }
    }

    if (kind === 'RETRACTED') {
        const retractsFactId = input.retractsFactId ?? null;
        if (!retractsFactId || !isRecordId(retractsFactId)) {
            throw badRequest('Name the fact to retract.', { reason: 'CRM_INVOICE_FACT_RETRACTS', field: 'retractsFactId' });
        }
        if ((input.occurredAt ?? null) !== null) {
            throw badRequest('A retraction takes no time of its own.', { reason: 'CRM_INVOICE_FACT_TIME', field: 'occurredAt' });
        }
        return { kind, code: input.code, occurredAt: null, externalReference: null, retractsFactId, note };
    }
    if ((input.retractsFactId ?? null) !== null) {
        throw badRequest('Only a retraction names another fact.', { reason: 'CRM_INVOICE_FACT_RETRACTS', field: 'retractsFactId' });
    }
    const occurredAt = statedTime(input.occurredAt);
    if (occurredAt === 'MISSING') throw badRequest('Give when it happened.', { reason: 'CRM_INVOICE_FACT_TIME', field: 'occurredAt' });
    if (occurredAt === 'FUTURE') throw badRequest('That time is in the future.', { reason: 'CRM_INVOICE_FACT_TIME_FUTURE', field: 'occurredAt' });
    return { kind, code: input.code, occurredAt, externalReference, retractsFactId: null, note };
}

/** The refusal a fact meets, each sentence written out so it is translated. */
function factRefusalError(refusal: NonNullable<ReturnType<typeof factRefusal>>): ConflictError {
    switch (refusal) {
        case 'ALREADY_VOID':
            return new ConflictError('The invoice is already recorded as void.', { reason: 'CRM_INVOICE_ALREADY_VOID' });
        case 'DISPUTE_OPEN':
            return new ConflictError('A dispute on the invoice is already open.', { reason: 'CRM_INVOICE_DISPUTE_OPEN' });
        case 'NO_OPEN_DISPUTE':
            return new ConflictError('No dispute on the invoice is open.', { reason: 'CRM_INVOICE_NO_OPEN_DISPUTE' });
        case 'NOT_RETRACTABLE':
            return new ConflictError('That fact cannot be retracted: it was retracted already, or a later one follows it.', {
                reason: 'CRM_INVOICE_FACT_NOT_RETRACTABLE',
            });
    }
}

/**
 * Record that the intent's invoice was delivered, voided, disputed or that a
 * dispute ended, or retract a fact recorded in error. Nothing is sent and no
 * book is touched: this records what happened.
 */
export async function recordCrmInvoiceFact(ctx: RequestContext, intentId: string, input: RecordCrmInvoiceFactInput): Promise<CrmInvoiceFactResult> {
    await assertCrmFinanceReviewer(ctx, 'CrmInvoiceIntent', intentId);
    const parsed = parseFact(input);
    const fingerprint = sha256Of({
        scope: 'invoice-fact',
        userId: ctx.userId ?? null,
        intentId,
        kind: parsed.kind,
        code: parsed.code,
        occurredAt: parsed.occurredAt ? parsed.occurredAt.toISOString() : null,
        externalReference: parsed.externalReference,
        retractsFactId: parsed.retractsFactId,
        note: parsed.note,
    });

    return runInTenantContext(ctx, async (db) => {
        const prior = await factReplay(db, ctx, intentId, input.commandId, fingerprint);
        if (prior) return prior;
        await lockIntent(db, ctx, intentId);
        const raced = await factReplay(db, ctx, intentId, input.commandId, fingerprint);
        if (raced) return raced;
        const { intent, link } = await readLinkedInvoice(db, ctx, intentId);
        await assertRoomFor(db, ctx, intentId, 'facts');
        // Under the cap just asserted, this is every fact of the invoice.
        const facts = await db.crmInvoiceStatusFact.findMany({
            where: { tenantId: ctx.tenantId, intentId, linkId: link.id },
            orderBy: [{ recordedAt: 'asc' }, { id: 'asc' }],
            take: CRM_INVOICE_STATUS_ROWS_MAX,
            select: factSelect,
        });
        const refusal = factRefusal(facts.map(toFactFacts), link.id, parsed.kind, parsed.retractsFactId);
        if (refusal) throw factRefusalError(refusal);
        const row = await db.crmInvoiceStatusFact.create({
            data: {
                tenantId: ctx.tenantId,
                intentId: intent.id,
                linkId: link.id,
                factKind: parsed.kind,
                factCode: parsed.code,
                occurredAt: parsed.occurredAt,
                externalReference: parsed.externalReference,
                retractsFactId: parsed.retractsFactId,
                factNote: parsed.note,
                recordedByUserId: ctx.userId!,
                commandId: input.commandId,
                commandFingerprint: fingerprint,
            },
            select: factSelect,
        });
        await logEvent(db, ctx, {
            action: parsed.kind === 'RETRACTED' ? 'CRM_INVOICE_FACT_RETRACTED' : 'CRM_INVOICE_FACT_RECORDED',
            entityType: 'CrmInvoiceIntent',
            entityId: intent.id,
            details: parsed.kind === 'RETRACTED' ? 'Invoice fact retracted by finance' : 'Invoice fact recorded by finance',
            detailsJson: {
                category: 'custom',
                event: parsed.kind === 'RETRACTED' ? 'crm_invoice_fact_retracted' : 'crm_invoice_fact_recorded',
                factId: row.id,
                linkId: row.linkId,
                kind: row.factKind,
                code: row.factCode,
                occurredAt: row.occurredAt ? row.occurredAt.toISOString() : null,
                retractsFactId: row.retractsFactId,
            },
        });
        return { fact: toFactView(row, null), status: await statusOf(db, ctx, intentId), replayed: false };
    });
}
