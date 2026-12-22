/**
 * Bank statements and the movements they carry (Inflect Business P20.1a).
 *
 * A statement is recorded once, whole and unchanged: every line as the bank
 * wrote it, under the statement equation (opening plus credits less debits is
 * the closing balance). A file that does not add up is refused with the
 * difference; nothing of it is kept.
 *
 * What a line SAYS is kept apart from which real transaction it IS. The same
 * days can arrive twice, through a file and a feed: each statement keeps its
 * own lines, and `identifyLines` settles each line on stable evidence as a new
 * movement or one already held. A line that only looks like one waits in
 * review until a person says it is the same or a distinct transaction, so two
 * real receipts of one amount both survive and one receipt read twice is
 * never counted twice. Only movements are matched and posted (P20.2, P20.3).
 *
 * Imports, feed pages and decisions on one account take turns under its lock.
 * The same content again answers with the statement it made. Nothing here
 * posts, pays or contacts a bank.
 *
 * @module usecases/erp/bank-statements
 */
import { createHash, randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { sanitizePlainText } from '@/lib/security/sanitize';
import { dateAsDay, dayAsDate, isCalendarDay } from '@/lib/erp/books';
import { ibanTail } from '@/lib/erp/bills';
import { readBankFile, type BankStatementEntry } from '@/lib/erp/bank-file';
import { identifyLines, repeatedIds, statementGaps, type BankSource, type LineIdentity } from '@/lib/erp/bank-identity';
import { daysBetween } from '@/lib/erp/open-items';
import { ERP_MAX_MINOR, minorAsText, parseSignedMinor } from '@/lib/erp/ledger';
import {
    assertBankAccountActive,
    bankIdentifierHash,
    lockBankAccount,
    normaliseBankIdentifier,
    readBankAccount,
    readBankProfile,
    type ErpBankAccountRow,
} from './bank-accounts';
import {
    assertErpBank,
    assertErpBankPerson,
    assertErpCommandId,
    erpFingerprint,
    erpPageSize,
    isErpRecordId,
} from './policy';

/** The most days one statement covers. */
export const ERP_BANK_STATEMENT_MAX_DAYS = 366;
/** The most movements of the statement's days one import compares against. */
const KNOWN_MOVEMENTS_MAX = 20_000;

function audit(event: string, details: Record<string, unknown>): Record<string, unknown> {
    return { category: 'custom', event, ...details };
}

function invalid(field: string, message: string, reason = 'ERP_FIELD_INVALID', extra: Record<string, unknown> = {}): never {
    throw badRequest(message, { reason, field, ...extra });
}

function plain(raw: string | null, max: number): string | null {
    if (raw === null) return null;
    const text = sanitizePlainText(raw).replace(/\s+/g, ' ').trim();
    return text.length === 0 ? null : text.slice(0, max);
}

// ─── Views ────────────────────────────────────────────────────────────────

const statementSelect = {
    id: true, bookId: true, bankAccountId: true, statementSource: true, statementKey: true, commandHash: true, contentHash: true,
    profileId: true, mappingHash: true, fileSha256: true, feedConnectionId: true, periodFrom: true, periodTo: true, currency: true,
    openingMinor: true, closingMinor: true, creditMinor: true, debitMinor: true, lineCount: true, importedByUserId: true, createdAt: true,
} satisfies Prisma.ErpBankStatementSelect;
type StatementRow = Prisma.ErpBankStatementGetPayload<{ select: typeof statementSelect }>;

function statementView(s: StatementRow) {
    return {
        id: s.id, bookId: s.bookId, bankAccountId: s.bankAccountId, source: s.statementSource, profileId: s.profileId,
        feedConnectionId: s.feedConnectionId, periodFrom: dateAsDay(s.periodFrom), periodTo: dateAsDay(s.periodTo), currency: s.currency,
        opening: minorAsText(s.openingMinor), closing: minorAsText(s.closingMinor), credits: minorAsText(s.creditMinor),
        debits: minorAsText(s.debitMinor), closingMinor: s.closingMinor, lineCount: s.lineCount,
        importedByUserId: s.importedByUserId, createdAt: s.createdAt,
    };
}
export type ErpBankStatementView = ReturnType<typeof statementView>;

const lineSelect = {
    id: true, statementId: true, bankAccountId: true, lineNo: true, bookingDay: true, valueDay: true, signedMinor: true, currency: true,
    externalTransactionId: true, paymentReference: true, balanceAfterMinor: true, bankNarrative: true, payerText: true,
    payerIdentifierTail: true, lineState: true, reviewCode: true, candidateMovementId: true, movementId: true, identityDecision: true,
    decidedByUserId: true, decidedAt: true,
} satisfies Prisma.ErpBankStatementLineSelect;
type LineRow = Prisma.ErpBankStatementLineGetPayload<{ select: typeof lineSelect }>;

function lineView(l: LineRow) {
    return {
        id: l.id, statementId: l.statementId, bankAccountId: l.bankAccountId, lineNo: l.lineNo, bookingDay: dateAsDay(l.bookingDay),
        valueDay: dateAsDay(l.valueDay), amount: minorAsText(l.signedMinor), currency: l.currency, externalId: l.externalTransactionId,
        reference: l.paymentReference, narrative: l.bankNarrative, payer: l.payerText, payerAccountTail: l.payerIdentifierTail,
        balanceAfter: l.balanceAfterMinor === null ? null : minorAsText(l.balanceAfterMinor), state: l.lineState, reviewCode: l.reviewCode,
        candidateMovementId: l.candidateMovementId, movementId: l.movementId, decision: l.identityDecision,
        decidedByUserId: l.decidedByUserId, decidedAt: l.decidedAt,
    };
}
export type ErpBankLineView = ReturnType<typeof lineView>;

// ─── Recording a statement ────────────────────────────────────────────────

export interface StatementContent {
    source: BankSource;
    periodFrom: string;
    periodTo: string;
    openingMinor: number;
    closingMinor: number;
    entries: readonly BankStatementEntry[];
}

export interface StatementProvenance {
    statementKey: string;
    commandHash: string;
    profileId?: string;
    mappingHash?: string;
    fileSha256?: string;
    feedConnectionId?: string;
}

function sumsOf(entries: readonly { signedMinor: number }[]) {
    let creditMinor = 0;
    let debitMinor = 0;
    for (const e of entries) {
        if (e.signedMinor > 0) creditMinor += e.signedMinor;
        else debitMinor -= e.signedMinor;
    }
    return { creditMinor, debitMinor };
}

/** Everything a statement must hold before anything of it is kept. */
export function assertStatementContent(c: StatementContent): { creditMinor: number; debitMinor: number } {
    if (!isCalendarDay(c.periodFrom)) invalid('periodFrom', 'A day is YYYY-MM-DD.');
    if (!isCalendarDay(c.periodTo)) invalid('periodTo', 'A day is YYYY-MM-DD.');
    const days = daysBetween(c.periodFrom, c.periodTo);
    if (days < 0 || days > ERP_BANK_STATEMENT_MAX_DAYS) invalid('periodTo', 'A statement covers up to a year, first day first.');
    const outside = c.entries.find((e) => e.bookingDay < c.periodFrom || e.bookingDay > c.periodTo);
    if (outside) {
        invalid('periodFrom', 'A line is booked outside the statement\'s days.', 'ERP_BANK_LINE_OUTSIDE', { line: outside.lineNo, bookingDay: outside.bookingDay });
    }
    const twice = repeatedIds(c.entries);
    if (twice.length > 0) {
        throw new ConflictError('The bank\'s transaction id stands on two lines of this statement.', { reason: 'ERP_BANK_ID_REPEATED', count: twice.length });
    }
    const sums = sumsOf(c.entries);
    if (sums.creditMinor > ERP_MAX_MINOR || sums.debitMinor > ERP_MAX_MINOR || Math.abs(c.openingMinor) > ERP_MAX_MINOR || Math.abs(c.closingMinor) > ERP_MAX_MINOR) {
        invalid('closing', 'The amounts are out of range.', 'ERP_AMOUNT_PRECISION');
    }
    const expected = c.openingMinor + sums.creditMinor - sums.debitMinor;
    if (expected !== c.closingMinor) {
        throw new ConflictError('The statement does not add up: its lines do not take the opening balance to the closing one.', {
            reason: 'ERP_BANK_STATEMENT_UNBALANCED', expectedClosing: minorAsText(expected), statedClosing: minorAsText(c.closingMinor),
            difference: minorAsText(c.closingMinor - expected),
        });
    }
    return sums;
}

/** What each line is against the movements the account already holds. */
async function settleLines(db: PrismaTx, ctx: RequestContext, account: ErpBankAccountRow, c: StatementContent): Promise<LineIdentity[]> {
    if (c.entries.length === 0) return [];
    const ids = c.entries.map((e) => e.externalId).filter((v): v is string => v !== null);
    const around = (day: string, days: number) => new Date(dayAsDate(day).getTime() + days * 86_400_000);
    const rows = await db.erpBankMovement.findMany({
        where: {
            tenantId: ctx.tenantId, bankAccountId: account.id,
            OR: [
                // A file and a feed may book one transaction up to three days apart.
                { bookingDay: { gte: around(c.periodFrom, -3), lte: around(c.periodTo, 3) } },
                ...(ids.length > 0 ? [{ externalTransactionId: { in: ids } }] : []),
            ],
        },
        select: { id: true, bookingDay: true, signedMinor: true, externalTransactionId: true, paymentReference: true, firstSource: true },
        orderBy: [{ bookingDay: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
        take: KNOWN_MOVEMENTS_MAX + 1,
    });
    if (rows.length > KNOWN_MOVEMENTS_MAX) invalid('periodFrom', 'Too many movements in those days; import a shorter period.', 'ERP_REPORT_TOO_LARGE');
    return identifyLines(
        c.entries.map((e) => ({ bookingDay: e.bookingDay, signedMinor: e.signedMinor, externalId: e.externalId, reference: plain(e.reference, 200), source: c.source })),
        rows.map((m) => ({
            id: m.id, bookingDay: dateAsDay(m.bookingDay), signedMinor: m.signedMinor, externalId: m.externalTransactionId,
            reference: m.paymentReference, source: m.firstSource === 'FEED' ? 'FEED' : 'FILE',
        })),
    );
}

export interface RecordedStatement {
    statement: ErpBankStatementView;
    replayed: boolean;
    counts: { new: number; same: number; review: number };
}

async function countsOf(db: PrismaTx, ctx: RequestContext, statementId: string) {
    const groups = await db.erpBankStatementLine.groupBy({
        by: ['lineState'], where: { tenantId: ctx.tenantId, statementId }, _count: { _all: true }, orderBy: { lineState: 'asc' },
    });
    const of = (state: string) => groups.find((g) => g.lineState === state)?._count._all ?? 0;
    return { new: of('NEW'), same: of('SAME'), review: of('REVIEW') };
}

/**
 * Record a statement with its lines and movements. The caller holds the
 * account's lock and has accepted the content (`assertStatementContent`).
 */
export async function recordStatementInTx(
    db: PrismaTx,
    ctx: RequestContext,
    account: ErpBankAccountRow,
    content: StatementContent,
    from: StatementProvenance,
): Promise<RecordedStatement> {
    const sums = assertStatementContent(content);
    const contentHash = erpFingerprint({
        bankAccountId: account.id, source: content.source, periodFrom: content.periodFrom, periodTo: content.periodTo,
        openingMinor: content.openingMinor, closingMinor: content.closingMinor,
        lines: content.entries.map((e) => [e.bookingDay, e.valueDay, e.signedMinor, e.externalId, e.reference, e.narrative, e.payer, e.payerAccount]),
    });
    const existing = await db.erpBankStatement.findFirst({
        where: { tenantId: ctx.tenantId, bankAccountId: account.id, OR: [{ statementKey: from.statementKey }, { contentHash }] },
        select: statementSelect,
        orderBy: { createdAt: 'asc' },
    });
    if (existing) {
        if (existing.statementKey === from.statementKey && existing.commandHash !== from.commandHash) {
            throw new ConflictError('That import key was used for another statement.', { reason: 'ERP_BANK_STATEMENT_KEY_REUSED' });
        }
        return { statement: statementView(existing), replayed: true, counts: await countsOf(db, ctx, existing.id) };
    }
    const identities = await settleLines(db, ctx, account, content);
    const statement = await db.erpBankStatement.create({
        data: {
            tenantId: ctx.tenantId, bookId: account.bookId, bankAccountId: account.id, statementSource: content.source,
            statementKey: from.statementKey, commandHash: from.commandHash, contentHash, profileId: from.profileId ?? null,
            mappingHash: from.mappingHash ?? null, fileSha256: from.fileSha256 ?? null, feedConnectionId: from.feedConnectionId ?? null,
            periodFrom: dayAsDate(content.periodFrom), periodTo: dayAsDate(content.periodTo), currency: account.currency,
            openingMinor: content.openingMinor, closingMinor: content.closingMinor, ...sums, lineCount: content.entries.length,
            importedByUserId: ctx.userId as string,
        },
        select: statementSelect,
    });
    const movements: Prisma.ErpBankMovementCreateManyInput[] = [];
    const lines: Prisma.ErpBankStatementLineCreateManyInput[] = [];
    content.entries.forEach((e, i) => {
        const identity = identities[i];
        const lineId = randomUUID();
        const reference = plain(e.reference, 200);
        let movementId: string | null = null;
        if (identity.state === 'SAME') movementId = identity.movementId;
        if (identity.state === 'NEW') {
            movementId = randomUUID();
            movements.push({
                id: movementId, tenantId: ctx.tenantId, bookId: account.bookId, bankAccountId: account.id, firstLineId: lineId,
                firstSource: content.source, bookingDay: dayAsDate(e.bookingDay), valueDay: dayAsDate(e.valueDay), signedMinor: e.signedMinor,
                currency: account.currency, externalTransactionId: e.externalId, paymentReference: reference,
            });
        }
        const payerAccount = e.payerAccount ? normaliseBankIdentifier(e.payerAccount) : '';
        lines.push({
            id: lineId, tenantId: ctx.tenantId, statementId: statement.id, bankAccountId: account.id, lineNo: e.lineNo,
            bookingDay: dayAsDate(e.bookingDay), valueDay: dayAsDate(e.valueDay), signedMinor: e.signedMinor, currency: account.currency,
            externalTransactionId: e.externalId, paymentReference: reference, balanceAfterMinor: e.balanceAfterMinor,
            bankNarrative: plain(e.narrative, 1000), payerText: plain(e.payer, 300),
            payerIdentifier: payerAccount || null, payerIdentifierHash: payerAccount ? bankIdentifierHash(payerAccount) : null,
            payerIdentifierTail: payerAccount ? ibanTail(payerAccount) : null, originalLineText: sanitizePlainText(e.original) || '-',
            lineState: identity.state, reviewCode: identity.state === 'REVIEW' ? identity.code : null,
            candidateMovementId: identity.state === 'REVIEW' ? identity.candidateMovementId : null, movementId,
        });
    });
    if (movements.length > 0) await db.erpBankMovement.createMany({ data: movements });
    if (lines.length > 0) await db.erpBankStatementLine.createMany({ data: lines });
    const counts = {
        new: identities.filter((x) => x.state === 'NEW').length,
        same: identities.filter((x) => x.state === 'SAME').length,
        review: identities.filter((x) => x.state === 'REVIEW').length,
    };
    await logEvent(db, ctx, {
        action: 'ERP_BANK_STATEMENT_IMPORTED', entityType: 'ErpBankStatement', entityId: statement.id,
        detailsJson: audit('erp_bank_statement_imported', {
            bookId: account.bookId, bankAccountId: account.id, source: content.source, periodFrom: content.periodFrom, periodTo: content.periodTo,
            opening: minorAsText(content.openingMinor), closing: minorAsText(content.closingMinor), currency: account.currency,
            lineCount: content.entries.length, newMovements: counts.new, sameMovements: counts.same, inReview: counts.review,
        }),
    });
    return { statement: statementView(statement), replayed: false, counts };
}

// ─── Importing a file ─────────────────────────────────────────────────────

export interface ErpBankStatementImport {
    commandId: string;
    profileId: string;
    periodFrom: string;
    periodTo: string;
    /** Signed decimal text, as the statement prints them. */
    opening: string;
    closing: string;
    bytes: Uint8Array;
}

function readBalance(field: string, raw: unknown): number {
    const minor = parseSignedMinor(raw);
    if (minor === null) invalid(field, 'A balance is decimal text with at most two decimals.', 'ERP_AMOUNT_PRECISION');
    return minor;
}

async function readImport(db: PrismaTx, ctx: RequestContext, bankAccountId: string, input: ErpBankStatementImport) {
    const openingMinor = readBalance('opening', input.opening);
    const closingMinor = readBalance('closing', input.closing);
    const account = await readBankAccount(db, ctx, bankAccountId);
    assertBankAccountActive(account);
    const profile = await readBankProfile(db, ctx, input.profileId);
    if (profile.bookId !== account.bookId) throw notFound('Mapping profile not found.');
    if (profile.status !== 'ACTIVE') throw new ConflictError('This mapping profile is archived.', { reason: 'ERP_BANK_PROFILE_ARCHIVED' });
    const read = readBankFile(input.bytes, profile.mapping, account.currency);
    if (!read.ok) {
        throw badRequest('The statement file cannot be read with this mapping.', {
            reason: read.reason, field: 'file', ...(read.line !== undefined ? { line: read.line } : {}), ...(read.column ? { column: read.column } : {}),
        });
    }
    const content: StatementContent = {
        source: 'FILE', periodFrom: input.periodFrom, periodTo: input.periodTo, openingMinor, closingMinor, entries: read.entries,
    };
    return { account, profile, content };
}

/**
 * Import a bank's statement file with a mapping profile. The file must add up
 * to the balances given. The same command, or the same content under another
 * one, answers with the statement already recorded.
 */
export async function importErpBankStatement(ctx: RequestContext, bankAccountId: string, input: ErpBankStatementImport): Promise<RecordedStatement> {
    await assertErpBankPerson(ctx, 'accounting_manage', 'ErpBankAccount', bankAccountId);
    const statementKey = assertErpCommandId(input.commandId);
    const fileSha256 = createHash('sha256').update(input.bytes).digest('hex');
    return runInTenantContext(ctx, async (db) => {
        await readBankAccount(db, ctx, bankAccountId);
        await lockBankAccount(db, bankAccountId);
        const { account, profile, content } = await readImport(db, ctx, bankAccountId, input);
        const commandHash = erpFingerprint({
            by: ctx.userId ?? null, bankAccountId, fileSha256, profileId: profile.id, periodFrom: input.periodFrom, periodTo: input.periodTo,
            openingMinor: content.openingMinor, closingMinor: content.closingMinor,
        });
        return recordStatementInTx(db, ctx, account, content, { statementKey, commandHash, profileId: profile.id, mappingHash: profile.mappingHash, fileSha256 });
    });
}

/** What an import would record, writing nothing. */
export async function previewErpBankStatement(ctx: RequestContext, bankAccountId: string, input: ErpBankStatementImport) {
    await assertErpBankPerson(ctx, 'accounting_manage', 'ErpBankAccount', bankAccountId);
    return runInTenantContext(ctx, async (db) => {
        const { account, content } = await readImport(db, ctx, bankAccountId, input);
        const sums = assertStatementContent(content);
        const identities = await settleLines(db, ctx, account, content);
        return {
            bankAccountId, currency: account.currency, periodFrom: content.periodFrom, periodTo: content.periodTo,
            opening: minorAsText(content.openingMinor), closing: minorAsText(content.closingMinor),
            credits: minorAsText(sums.creditMinor), debits: minorAsText(sums.debitMinor), lineCount: content.entries.length,
            counts: {
                new: identities.filter((x) => x.state === 'NEW').length, same: identities.filter((x) => x.state === 'SAME').length,
                review: identities.filter((x) => x.state === 'REVIEW').length,
            },
            lines: content.entries.slice(0, 50).map((e, i) => ({
                lineNo: e.lineNo, bookingDay: e.bookingDay, amount: minorAsText(e.signedMinor), reference: e.reference, narrative: e.narrative,
                payer: e.payer, state: identities[i].state,
            })),
        };
    });
}

// ─── Lines in review ──────────────────────────────────────────────────────

/**
 * Say which transaction a line in review is: the SAME movement it looks like
 * (or another of its amount), or a DISTINCT one, which becomes a movement of
 * its own. Decided once.
 */
export async function decideErpBankLine(
    ctx: RequestContext,
    lineId: string,
    input: { decision: 'SAME' | 'DISTINCT'; movementId?: string },
) {
    await assertErpBankPerson(ctx, 'accounting_manage', 'ErpBankStatementLine', lineId);
    if (!isErpRecordId(lineId)) throw notFound('Statement line not found.');
    if (input.decision !== 'SAME' && input.decision !== 'DISTINCT') invalid('decision', 'Say SAME or DISTINCT.');
    return runInTenantContext(ctx, async (db) => {
        const read = () => db.erpBankStatementLine.findFirst({ where: { id: lineId, tenantId: ctx.tenantId }, select: lineSelect });
        const first = await read();
        if (!first) throw notFound('Statement line not found.');
        await lockBankAccount(db, first.bankAccountId);
        const line = (await read()) as LineRow;
        if (line.lineState !== 'REVIEW') throw new ConflictError('This line is not in review.', { reason: 'ERP_BANK_LINE_NOT_IN_REVIEW' });
        const wantedMovement = input.decision === 'SAME' ? (input.movementId ?? line.candidateMovementId) : null;
        if (line.identityDecision !== null) {
            if (line.identityDecision === input.decision && (input.decision === 'DISTINCT' || line.movementId === wantedMovement)) {
                return { line: lineView(line), replayed: true };
            }
            throw new ConflictError('This line was already decided.', { reason: 'ERP_BANK_LINE_DECIDED', decision: line.identityDecision });
        }
        let movementId: string;
        if (input.decision === 'SAME') {
            const movement = wantedMovement && isErpRecordId(wantedMovement) ? await db.erpBankMovement.findFirst({
                where: { id: wantedMovement, tenantId: ctx.tenantId, bankAccountId: line.bankAccountId },
                select: { id: true, signedMinor: true, lines: { where: { statementId: line.statementId }, select: { id: true }, take: 1 } },
            }) : null;
            if (!movement || movement.signedMinor !== line.signedMinor) {
                throw new ConflictError('That is not a transaction of this account and amount.', { reason: 'ERP_BANK_LINE_NOT_THE_SAME' });
            }
            if (movement.lines.length > 0) {
                throw new ConflictError('Another line of this statement is already that transaction.', { reason: 'ERP_BANK_LINE_TWICE_IN_STATEMENT' });
            }
            movementId = movement.id;
        } else {
            const statement = await db.erpBankStatement.findFirst({ where: { id: line.statementId, tenantId: ctx.tenantId }, select: { bookId: true, statementSource: true } });
            if (!statement) throw notFound('Statement line not found.');
            const idTaken = line.externalTransactionId === null ? null : await db.erpBankMovement.findFirst({
                where: { tenantId: ctx.tenantId, bankAccountId: line.bankAccountId, externalTransactionId: line.externalTransactionId }, select: { id: true },
            });
            movementId = randomUUID();
            await db.erpBankMovement.create({
                data: {
                    id: movementId, tenantId: ctx.tenantId, bookId: statement.bookId, bankAccountId: line.bankAccountId, firstLineId: line.id,
                    firstSource: statement.statementSource, bookingDay: line.bookingDay, valueDay: line.valueDay, signedMinor: line.signedMinor,
                    currency: line.currency, paymentReference: line.paymentReference,
                    // The bank gave the id to another transaction: the line keeps it, the movement does not claim it.
                    externalTransactionId: idTaken ? null : line.externalTransactionId,
                },
            });
        }
        const moved = await db.erpBankStatementLine.updateMany({
            where: { id: line.id, tenantId: ctx.tenantId, lineState: 'REVIEW', identityDecision: null },
            data: { identityDecision: input.decision, movementId, decidedByUserId: ctx.userId as string, decidedAt: new Date() },
        });
        if (moved.count !== 1) throw new ConflictError('This line was already decided.', { reason: 'ERP_BANK_LINE_DECIDED' });
        await logEvent(db, ctx, {
            action: 'ERP_BANK_LINE_DECIDED', entityType: 'ErpBankStatementLine', entityId: line.id,
            detailsJson: audit('erp_bank_line_decided', { bankAccountId: line.bankAccountId, statementId: line.statementId, decision: input.decision, movementId, reviewCode: line.reviewCode }),
        });
        return { line: lineView((await read()) as LineRow), replayed: false };
    });
}

// ─── Reads ────────────────────────────────────────────────────────────────

/** An account's statements, newest days first, and where they do not follow each other. */
export async function listErpBankStatements(ctx: RequestContext, bankAccountId: string, query: { limit?: number; cursor?: string } = {}) {
    await assertErpBank(ctx, 'view', 'ErpBankAccount', bankAccountId);
    const take = erpPageSize(query.limit);
    return runInTenantContext(ctx, async (db) => {
        await readBankAccount(db, ctx, bankAccountId);
        const rows = await db.erpBankStatement.findMany({
            where: { tenantId: ctx.tenantId, bankAccountId }, select: statementSelect,
            orderBy: [{ periodTo: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }], take: take + 1,
            ...(query.cursor && isErpRecordId(query.cursor) ? { cursor: { id: query.cursor }, skip: 1 } : {}),
        });
        const page = rows.slice(0, take);
        return {
            bankAccountId, items: page.map(statementView), nextCursor: rows.length > take ? page[page.length - 1].id : null,
            gaps: (await readStatementGaps(db, ctx, bankAccountId)).map((g) => ({
                afterStatementId: g.afterStatementId, beforeStatementId: g.beforeStatementId, fromDay: g.fromDay, toDay: g.toDay, difference: minorAsText(g.differenceMinor),
            })),
        };
    });
}

/** Where the account's statements do not follow each other, over all of them. */
export async function readStatementGaps(db: PrismaTx, ctx: RequestContext, bankAccountId: string, throughDay?: string) {
    const rows = await db.erpBankStatement.findMany({
        where: { tenantId: ctx.tenantId, bankAccountId, ...(throughDay ? { periodTo: { lte: dayAsDate(throughDay) } } : {}) },
        select: { id: true, periodFrom: true, periodTo: true, openingMinor: true, closingMinor: true },
        orderBy: [{ periodTo: 'desc' }, { id: 'desc' }], take: 2000,
    });
    return statementGaps(rows.map((r) => ({
        id: r.id, periodFrom: dateAsDay(r.periodFrom), periodTo: dateAsDay(r.periodTo), openingMinor: r.openingMinor, closingMinor: r.closingMinor,
    })));
}

/** One statement with its lines, a page at a time. */
export async function getErpBankStatement(ctx: RequestContext, statementId: string, query: { limit?: number; afterLine?: number } = {}) {
    await assertErpBank(ctx, 'view', 'ErpBankStatement', statementId);
    if (!isErpRecordId(statementId)) throw notFound('Bank statement not found.');
    const take = erpPageSize(query.limit);
    return runInTenantContext(ctx, async (db) => {
        const s = await db.erpBankStatement.findFirst({ where: { id: statementId, tenantId: ctx.tenantId }, select: statementSelect });
        if (!s) throw notFound('Bank statement not found.');
        const rows = await db.erpBankStatementLine.findMany({
            where: { tenantId: ctx.tenantId, statementId, lineNo: { gt: query.afterLine ?? 0 } }, select: lineSelect, orderBy: { lineNo: 'asc' }, take: take + 1,
        });
        const page = rows.slice(0, take);
        return {
            statement: statementView(s), counts: await countsOf(db, ctx, statementId), lines: page.map(lineView),
            nextLine: rows.length > take ? page[page.length - 1].lineNo : null,
        };
    });
}

/** The lines of an account waiting for a person to say which transaction they are, each with the movement it looks like. */
export async function listErpBankReviewLines(ctx: RequestContext, bankAccountId: string) {
    await assertErpBank(ctx, 'view', 'ErpBankAccount', bankAccountId);
    return runInTenantContext(ctx, async (db) => {
        await readBankAccount(db, ctx, bankAccountId);
        const rows = await db.erpBankStatementLine.findMany({
            where: { tenantId: ctx.tenantId, bankAccountId, lineState: 'REVIEW', identityDecision: null }, select: lineSelect,
            orderBy: [{ bookingDay: 'asc' }, { statementId: 'asc' }, { lineNo: 'asc' }], take: 101,
        });
        const candidates = rows.map((r) => r.candidateMovementId).filter((v): v is string => v !== null);
        const movements = candidates.length === 0 ? [] : await db.erpBankMovement.findMany({
            where: { tenantId: ctx.tenantId, id: { in: candidates } }, select: movementSelect, take: candidates.length,
        });
        const byId = new Map((await movementViews(db, ctx, movements)).map((m) => [m.id, m]));
        return {
            bankAccountId, truncated: rows.length > 100,
            items: rows.slice(0, 100).map((r) => ({ ...lineView(r), candidate: r.candidateMovementId ? (byId.get(r.candidateMovementId) ?? null) : null })),
        };
    });
}

export const movementSelect = {
    id: true, bookId: true, bankAccountId: true, firstLineId: true, firstSource: true, bookingDay: true, valueDay: true, signedMinor: true,
    currency: true, externalTransactionId: true, paymentReference: true,
} satisfies Prisma.ErpBankMovementSelect;
export type ErpBankMovementRow = Prisma.ErpBankMovementGetPayload<{ select: typeof movementSelect }>;

/** Movements with the bank's own words, read from the line that first carried each. */
export async function movementViews(db: PrismaTx, ctx: RequestContext, rows: readonly ErpBankMovementRow[]) {
    const lines = rows.length === 0 ? [] : await db.erpBankStatementLine.findMany({
        where: { tenantId: ctx.tenantId, id: { in: rows.map((r) => r.firstLineId) } },
        select: { id: true, bankNarrative: true, payerText: true, payerIdentifierHash: true, payerIdentifierTail: true },
        take: rows.length,
    });
    const byLine = new Map(lines.map((l) => [l.id, l]));
    return rows.map((m) => {
        const l = byLine.get(m.firstLineId);
        return {
            id: m.id, bankAccountId: m.bankAccountId, bookingDay: dateAsDay(m.bookingDay), valueDay: dateAsDay(m.valueDay),
            amount: minorAsText(m.signedMinor), signedMinor: m.signedMinor, currency: m.currency, externalId: m.externalTransactionId,
            reference: m.paymentReference, source: m.firstSource, narrative: l?.bankNarrative ?? null, payer: l?.payerText ?? null,
            payerAccountTail: l?.payerIdentifierTail ?? null,
        };
    });
}
export type ErpBankMovementView = Awaited<ReturnType<typeof movementViews>>[number];
