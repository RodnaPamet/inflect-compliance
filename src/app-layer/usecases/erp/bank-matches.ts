/**
 * Matching bank transactions to the books (Inflect Business P20.2).
 *
 * `suggestErpBankMatches` ranks what a transaction may have paid, with its
 * evidence and what would be left open. It writes nothing: a suggestion is
 * not a match, and an uncertain or tied one says so.
 *
 * `proposeErpBankMatch` records what a person says: which transactions, how
 * much of each, and what the money paid (open items in whole or part, an
 * amount kept on a counterparty's account, fees, discounts, exchange
 * differences, transfers, or a payment the bank sent back). Both sides must
 * agree to the cent in the book's currency; anything a transaction still
 * holds stays unmatched and visible. It posts nothing. A DIFFERENT person who
 * may approve decides it (`bank-match-posting.ts`), after seeing the reasons
 * and the balances it would leave.
 *
 * The reasons are worked out here from the evidence, never taken from the
 * caller. A match names the invoice, the payment and the fiscal receipt as
 * three separate references and proves no filing.
 *
 * @module usecases/erp/bank-matches
 */
import type { Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent, type AuditEventDetails } from '@/app-layer/events/audit';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { sanitizePlainText } from '@/lib/security/sanitize';
import { dateAsDay, dayAsDate, isCalendarDay, periodOfDay } from '@/lib/erp/books';
import { convertMinor, ERP_MAX_MINOR, isRateText, minorAsText, normaliseAccountCode, parseSignedMinor } from '@/lib/erp/ledger';
import { ERP_BANK_MATCHING_ACTIVE } from '@/lib/erp/bank-brake';
import {
    BANK_REJECTION_CODES,
    evidenceFor,
    matchScore,
    suggestMatches,
    type BankMatchReason,
    type BankTargetKind,
    type MatchContext,
    type MatchItem,
    type MatchMovement,
    type MatchSuggestion,
} from '@/lib/erp/bank-matching';
import { isUnique, readBankBook } from './bank-accounts';
import { onePersonMayDecideBankMatches } from './bank-approval-setting';
import { movementSelect, movementViews, readMayRepeat, type ErpBankMovementRow } from './bank-statements';
import { dueDaysOf } from './open-items';
import {
    assertErpBank,
    assertErpBankPerson,
    assertErpCommandId,
    erpFingerprint,
    erpPageSize,
    erpStaleVersion,
    holdsErpKey,
    isErpPerson,
    isErpRecordId,
} from './policy';

/** The most open items one ranking considers. */
export const ERP_MATCH_ITEMS_MAX = 2000;
/** The most transactions, and the most targets, of one match. */
export const ERP_MATCH_PARTS_MAX = 100;

/** The states in which a match has taken its transactions' money. */
export const MATCH_IN_BOOKS = ['APPROVED', 'UNMATCH_REQUESTED', 'RETURNED'] as const;

function audit(event: string, details: Record<string, unknown>): AuditEventDetails {
    return { category: 'custom', event, ...details };
}

function invalid(field: string, message: string, reason = 'ERP_FIELD_INVALID', extra: Record<string, unknown> = {}): never {
    throw badRequest(message, { reason, field, ...extra });
}

// ─── Reading what is open ─────────────────────────────────────────────────

export interface OpenBankItem extends MatchItem {
    readonly accountId: string;
    readonly counterpartyKind: 'CUSTOMER' | 'SUPPLIER';
    readonly signedMinor: number;
}

/** The book's items not yet settled, oldest first, or the named ones whatever is left on them. */
export async function readOpenBankItems(db: PrismaTx, ctx: RequestContext, bookId: string, ids?: readonly string[]): Promise<OpenBankItem[]> {
    const rows = await db.$queryRawUnsafe<Array<{
        id: string; journalId: string; accountId: string; counterpartyKind: 'CUSTOMER' | 'SUPPLIER'; customerId: string | null; supplierId: string | null;
        documentRef: string | null; signedMinor: number; currency: string; entryDate: Date; used: bigint | number;
    }>>(
        `SELECT i."id", i."journalId", i."accountId", i."counterpartyKind"::text AS "counterpartyKind", i."customerId", i."supplierId", i."documentRef",
                i."signedMinor", i."currency", i."entryDate", coalesce(u."used", 0) AS "used"
           FROM "ErpOpenItem" i
           LEFT JOIN LATERAL (
                SELECT sum(a."amountMinor") AS "used" FROM "ErpAllocation" a
                 WHERE a."tenantId" = i."tenantId" AND a."reversedAt" IS NULL AND (a."debitItemId" = i."id" OR a."creditItemId" = i."id")) u ON true
          WHERE i."tenantId" = $1 AND i."bookId" = $2
            AND (($3::text[] IS NULL AND abs(i."signedMinor") > coalesce(u."used", 0)) OR i."id" = ANY($3::text[]))
          ORDER BY i."entryDate", i."id" LIMIT ${ERP_MATCH_ITEMS_MAX + 1}`,
        ctx.tenantId, bookId, ids ? [...ids] : null,
    );
    const due = await dueDaysOf(db, ctx, [...new Set(rows.map((r) => r.journalId))]);
    const customerIds = [...new Set(rows.map((r) => r.customerId).filter((v): v is string => v !== null))];
    const supplierIds = [...new Set(rows.map((r) => r.supplierId).filter((v): v is string => v !== null))];
    const [customers, suppliers] = await Promise.all([
        customerIds.length === 0 ? [] : db.erpCustomer.findMany({ where: { tenantId: ctx.tenantId, id: { in: customerIds } }, select: { id: true, legalName: true }, take: customerIds.length }),
        supplierIds.length === 0 ? [] : db.erpSupplier.findMany({ where: { tenantId: ctx.tenantId, id: { in: supplierIds } }, select: { id: true, legalName: true }, take: supplierIds.length }),
    ]);
    const nameOf = new Map([...customers, ...suppliers].map((p) => [p.id, p.legalName]));
    return rows.map((r) => {
        const party = (r.customerId ?? r.supplierId) as string;
        const used = Number(r.used);
        return {
            id: r.id, accountId: r.accountId, counterpartyKind: r.counterpartyKind, counterpartyId: party, counterpartyName: nameOf.get(party) ?? '',
            signedMinor: r.signedMinor, openMinor: r.signedMinor > 0 ? r.signedMinor - used : r.signedMinor + used, currency: r.currency,
            documentRef: r.documentRef, entryDay: dateAsDay(r.entryDate), dueDay: due.get(r.journalId) ?? null,
        };
    });
}

/** What the matches in the books have taken of each transaction, signed. */
export async function takenByMovement(db: PrismaTx, ctx: RequestContext, movementIds: readonly string[], exceptMatchId?: string): Promise<Map<string, number>> {
    if (movementIds.length === 0) return new Map();
    const groups = await db.erpBankMatchMovement.groupBy({
        by: ['movementId'],
        where: {
            tenantId: ctx.tenantId, movementId: { in: [...movementIds] },
            match: { matchStatus: { in: [...MATCH_IN_BOOKS] }, ...(exceptMatchId ? { id: { not: exceptMatchId } } : {}) },
        },
        _sum: { takenMinor: true },
        orderBy: { movementId: 'asc' },
    });
    return new Map(groups.map((g) => [g.movementId, g._sum.takenMinor ?? 0]));
}

type OpenMovement = ErpBankMovementRow & { remainingMinor: number; payerIdentifierHash: string | null; payerText: string | null; bankNarrative: string | null };

async function withRemaining(db: PrismaTx, ctx: RequestContext, rows: readonly ErpBankMovementRow[]): Promise<OpenMovement[]> {
    const taken = await takenByMovement(db, ctx, rows.map((r) => r.id));
    const lines = rows.length === 0 ? [] : await db.erpBankStatementLine.findMany({
        where: { tenantId: ctx.tenantId, id: { in: rows.map((r) => r.firstLineId) } },
        select: { id: true, payerIdentifierHash: true, payerText: true, bankNarrative: true }, take: rows.length,
    });
    const byLine = new Map(lines.map((l) => [l.id, l]));
    return rows.map((r) => {
        const l = byLine.get(r.firstLineId);
        return { ...r, remainingMinor: r.signedMinor - (taken.get(r.id) ?? 0), payerIdentifierHash: l?.payerIdentifierHash ?? null, payerText: l?.payerText ?? null, bankNarrative: l?.bankNarrative ?? null };
    });
}

function asMatchMovement(m: OpenMovement): MatchMovement {
    return {
        id: m.id, bankAccountId: m.bankAccountId, bookingDay: dateAsDay(m.bookingDay), currency: m.currency, remainingMinor: m.remainingMinor,
        signedMinor: m.signedMinor, reference: m.paymentReference, narrative: m.bankNarrative, payer: m.payerText, payerAccountHash: m.payerIdentifierHash,
    };
}

/** The bank accounts counterparties used in matches already in the books. */
async function readKnownAccounts(db: PrismaTx, ctx: RequestContext, bookId: string, hashes: readonly string[]): Promise<Map<string, Set<string>>> {
    const known = new Map<string, Set<string>>();
    if (hashes.length === 0) return known;
    const rows = await db.$queryRawUnsafe<Array<{ party: string; hash: string }>>(
        `SELECT DISTINCT coalesce(t."customerId", t."supplierId") AS "party", l."payerIdentifierHash" AS "hash"
           FROM "ErpBankStatementLine" l
           JOIN "ErpBankMovement" m ON m."firstLineId" = l."id" AND m."tenantId" = l."tenantId" AND m."duplicateOfMovementId" IS NULL
           JOIN "ErpBankMatchMovement" mm ON mm."movementId" = m."id"
           JOIN "ErpBankMatch" k ON k."id" = mm."matchId" AND k."matchStatus" = 'APPROVED'
           JOIN "ErpBankMatchTarget" t ON t."matchId" = k."id" AND t."targetKind" IN ('OPEN_ITEM', 'ON_ACCOUNT')
          WHERE l."tenantId" = $1 AND m."bookId" = $2 AND l."payerIdentifierHash" = ANY($3::text[])
          LIMIT 1000`,
        ctx.tenantId, bookId, [...new Set(hashes)],
    );
    for (const r of rows) known.set(r.party, (known.get(r.party) ?? new Set()).add(r.hash));
    return known;
}

/** Everything the ranking of these transactions may draw on. */
async function readMatchContext(db: PrismaTx, ctx: RequestContext, bookId: string, movements: readonly OpenMovement[], items: readonly OpenBankItem[]): Promise<Omit<MatchContext, 'bookCurrency'>> {
    const hashes = movements.map((m) => m.payerIdentifierHash).filter((v): v is string => v !== null);
    const opposite = [...new Set(movements.map((m) => -m.remainingMinor))].filter((v) => v !== 0);
    // A salary or tax payment is booked to an account and names no party, so
    // the bank sending it back is told by the payment the match settled.
    const obligations = opposite.length === 0 ? [] : await db.erpPaymentInstruction.findMany({
        where: { tenantId: ctx.tenantId, bookId, itemKind: 'OBLIGATION', lineState: 'SETTLED', settledMatchId: { not: null }, amountMinor: { in: opposite.map(Math.abs) } },
        select: { settledMatchId: true }, orderBy: [{ settledAt: 'desc' }, { id: 'asc' }], take: 200,
    });
    const obligationMatchIds = [...new Set(obligations.map((o) => o.settledMatchId as string))];
    const [knownAccounts, own, others, paid] = await Promise.all([
        readKnownAccounts(db, ctx, bookId, hashes),
        db.erpBankAccount.findMany({ where: { tenantId: ctx.tenantId, bookId }, select: { bankIdentifierHash: true }, take: 200 }),
        opposite.length === 0 ? [] : db.erpBankMovement.findMany({
            where: { tenantId: ctx.tenantId, bookId, signedMinor: { in: opposite }, duplicateOfMovementId: null }, select: movementSelect, orderBy: [{ bookingDay: 'desc' }, { id: 'asc' }], take: 500,
        }),
        opposite.length === 0 ? [] : db.erpBankMatch.findMany({
            where: {
                tenantId: ctx.tenantId, bookId, matchStatus: 'APPROVED', movements: { some: { takenMinor: { in: opposite } } },
                OR: [{ targets: { every: { targetKind: { in: ['OPEN_ITEM', 'ON_ACCOUNT'] } } } }, { id: { in: obligationMatchIds }, targets: { every: { targetKind: 'OTHER' } } }],
            },
            select: { id: true, targets: { select: { signedMinor: true }, take: ERP_MATCH_PARTS_MAX }, movements: { select: { takenMinor: true, rate: true, movement: { select: movementSelect } }, take: 2 } },
            orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], take: 200,
        }),
    ]);
    const single = paid.filter((p) => p.movements.length === 1 && p.movements[0].rate === '1' && p.targets.every((t) => Math.sign(t.signedMinor) === Math.sign(p.movements[0].takenMinor)));
    const paidLines = await withRemaining(db, ctx, single.map((p) => p.movements[0].movement));
    return {
        items, knownAccounts, ownAccountHashes: new Set(own.map((a) => a.bankIdentifierHash)),
        otherMovements: (await withRemaining(db, ctx, others)).filter((m) => m.remainingMinor === m.signedMinor).map(asMatchMovement),
        paid: single.map((p, i) => ({
            id: p.id, cashMinor: p.movements[0].takenMinor, bankAccountId: paidLines[i].bankAccountId, bookingDay: dateAsDay(paidLines[i].bookingDay),
            reference: paidLines[i].paymentReference, externalId: paidLines[i].externalTransactionId, payerAccountHash: paidLines[i].payerIdentifierHash,
        })),
    };
}

/** The currency the book keeps on a day, from its period; null when it has none yet. */
async function bookCurrencyOn(db: PrismaTx, ctx: RequestContext, bookId: string, day: string): Promise<string | null> {
    const period = await db.erpFiscalPeriod.findFirst({ where: { tenantId: ctx.tenantId, bookId, periodCode: periodOfDay(day) }, select: { currency: true } });
    return period?.currency ?? null;
}

/**
 * The day a match posts on and the book's currency then. A named day must be
 * in an open period. Not named, it is the latest day of what is matched, or,
 * where that period is closed, the first day of the next open one: a payment
 * found late is still matched, and the reviewer sees the day.
 */
async function postingDay(db: PrismaTx, ctx: RequestContext, bookId: string, latest: string, named?: string): Promise<{ entryDay: string; currency: string }> {
    const day = named ?? latest;
    const periodCode = periodOfDay(day);
    const period = await db.erpFiscalPeriod.findFirst({ where: { tenantId: ctx.tenantId, bookId, periodCode }, select: { currency: true, status: true } });
    if (!period) throw new ConflictError('No period is open for that day.', { reason: 'ERP_PERIOD_NOT_OPEN', periodCode });
    if (period.status === 'OPEN') return { entryDay: day, currency: period.currency };
    const next = named !== undefined ? null : await db.erpFiscalPeriod.findFirst({
        where: { tenantId: ctx.tenantId, bookId, status: 'OPEN', startsOn: { gt: dayAsDate(latest) } }, select: { startsOn: true, currency: true }, orderBy: { startsOn: 'asc' },
    });
    if (!next) throw new ConflictError('The period is closed.', { reason: 'ERP_PERIOD_CLOSED', periodCode });
    return { entryDay: dateAsDay(next.startsOn), currency: next.currency };
}

// ─── Suggestions ──────────────────────────────────────────────────────────

function suggestionView(s: MatchSuggestion, items: ReadonlyMap<string, OpenBankItem>) {
    return {
        kind: s.kind, certainty: s.certainty, score: s.score, reasons: s.reasons, transferMovementId: s.transferMovementId, returnsMatchId: s.returnsMatchId,
        items: s.items.map((i) => {
            const item = items.get(i.openItemId);
            return {
                openItemId: i.openItemId, amount: minorAsText(i.amountMinor), documentRef: item?.documentRef ?? null, counterpartyKind: item?.counterpartyKind ?? null,
                counterpartyId: item?.counterpartyId ?? null, counterpartyName: item?.counterpartyName ?? null, dueDay: item?.dueDay ?? null,
                open: minorAsText(item?.openMinor ?? 0), leavesOpen: minorAsText(i.leavesOpenMinor),
            };
        }),
        onAccount: s.onAccount ? { counterpartyId: s.onAccount.counterpartyId, amount: minorAsText(s.onAccount.amountMinor) } : null,
    };
}
export type ErpBankSuggestionView = ReturnType<typeof suggestionView>;

export async function readBankMovement(db: PrismaTx, ctx: RequestContext, movementId: string): Promise<ErpBankMovementRow> {
    if (!isErpRecordId(movementId)) throw notFound('Bank transaction not found.');
    const row = await db.erpBankMovement.findFirst({ where: { id: movementId, tenantId: ctx.tenantId }, select: movementSelect });
    if (!row) throw notFound('Bank transaction not found.');
    return row;
}

/** Refuse a transaction a person said is another one, seen twice. */
function refuseDuplicate(m: Pick<ErpBankMovementRow, 'id' | 'duplicateOfMovementId'>): void {
    if (!m.duplicateOfMovementId) return;
    throw new ConflictError('This transaction was marked as a second sighting of another one. Match that one.', {
        reason: 'ERP_BANK_MOVEMENT_DUPLICATE', movementId: m.id, duplicateOfMovementId: m.duplicateOfMovementId,
    });
}

function matchingPaused(): never {
    throw new ConflictError('Automatic matching is paused. Transactions can still be matched by hand.', { reason: 'ERP_BANK_MATCHING_PAUSED' });
}

/** Rank what one transaction may have paid, with the evidence and what each would leave open. */
export async function suggestErpBankMatches(ctx: RequestContext, movementId: string) {
    await assertErpBank(ctx, 'view', 'ErpBankMovement', movementId);
    if (!ERP_BANK_MATCHING_ACTIVE) matchingPaused();
    return runInTenantContext(ctx, async (db) => {
        const [movement] = await withRemaining(db, ctx, [await readBankMovement(db, ctx, movementId)]);
        refuseDuplicate(movement);
        const [view] = await movementViews(db, ctx, [movement]);
        const day = dateAsDay(movement.bookingDay);
        const bookCurrency = await bookCurrencyOn(db, ctx, movement.bookId, day);
        const items = await readOpenBankItems(db, ctx, movement.bookId);
        const context = await readMatchContext(db, ctx, movement.bookId, [movement], items);
        const byId = new Map(items.map((i) => [i.id, i]));
        const suggestions = bookCurrency === null ? [] : suggestMatches(asMatchMovement(movement), { ...context, bookCurrency });
        return {
            movement: { ...view, remaining: minorAsText(movement.remainingMinor) }, bookCurrency,
            /** More is open than one ranking reads: what is offered may not be all there is. */
            itemsTruncated: items.length > ERP_MATCH_ITEMS_MAX,
            suggestions: suggestions.map((s) => suggestionView(s, byId)),
            /** Transactions it may be told twice by, for an approver to say so. */
            mayRepeat: await readMayRepeat(db, ctx, movement),
        };
    });
}

export interface ErpBankMovementsQuery {
    bankAccountId?: string;
    /** `OPEN` (default): something of it is unmatched. `ALL`: every transaction. */
    state?: 'OPEN' | 'ALL';
    limit?: number;
    cursor?: string;
}

/**
 * A book's bank transactions, newest first, each with what is still unmatched,
 * the match waiting for a decision, and the best suggestion's certainty.
 */
export async function listErpBankMovements(ctx: RequestContext, bookId: string, query: ErpBankMovementsQuery = {}) {
    await assertErpBank(ctx, 'view', 'ErpBook', bookId);
    const take = erpPageSize(query.limit);
    return runInTenantContext(ctx, async (db) => {
        await readBankBook(db, ctx, bookId);
        const after = query.cursor && isErpRecordId(query.cursor)
            ? await db.erpBankMovement.findFirst({ where: { id: query.cursor, tenantId: ctx.tenantId, bookId }, select: { id: true, bookingDay: true } }) : null;
        const ids = await db.$queryRawUnsafe<Array<{ id: string }>>(
            `SELECT m."id" FROM "ErpBankMovement" m
              WHERE m."tenantId" = $1 AND m."bookId" = $2 AND ($3::text IS NULL OR m."bankAccountId" = $3)
                AND m."duplicateOfMovementId" IS NULL
                AND ($4::date IS NULL OR (m."bookingDay", m."id") < ($4::date, $5::text))
                AND ($6 OR m."signedMinor" <> coalesce((
                    SELECT sum(mm."takenMinor") FROM "ErpBankMatchMovement" mm JOIN "ErpBankMatch" k ON k."id" = mm."matchId"
                     WHERE mm."movementId" = m."id" AND k."matchStatus" IN ('APPROVED', 'UNMATCH_REQUESTED', 'RETURNED')), 0))
              ORDER BY m."bookingDay" DESC, m."id" DESC LIMIT $7`,
            ctx.tenantId, bookId, query.bankAccountId ?? null, after?.bookingDay ?? null, after?.id ?? null, query.state === 'ALL', take + 1,
        );
        const pageIds = ids.slice(0, take).map((r) => r.id);
        const rows = pageIds.length === 0 ? [] : await db.erpBankMovement.findMany({ where: { tenantId: ctx.tenantId, id: { in: pageIds } }, select: movementSelect, take: pageIds.length });
        const at = new Map(rows.map((r) => [r.id, r]));
        const movements = await withRemaining(db, ctx, pageIds.map((id) => at.get(id)).filter((r): r is ErpBankMovementRow => r !== undefined));
        const views = await movementViews(db, ctx, movements);
        const pending = pageIds.length === 0 ? [] : await db.erpBankMatchMovement.findMany({
            where: { tenantId: ctx.tenantId, movementId: { in: pageIds }, match: { matchStatus: 'PROPOSED' } }, select: { movementId: true, matchId: true }, take: 500,
        });
        const certainty = new Map<string, { certainty: MatchSuggestion['certainty']; kind: MatchSuggestion['kind'] }>();
        const open = movements.filter((m) => m.remainingMinor !== 0);
        if (ERP_BANK_MATCHING_ACTIVE && open.length > 0) {
            const context = await readMatchContext(db, ctx, bookId, open, await readOpenBankItems(db, ctx, bookId));
            const periods = await db.erpFiscalPeriod.findMany({ where: { tenantId: ctx.tenantId, bookId }, select: { periodCode: true, currency: true }, take: 1200 });
            const currencyOf = new Map(periods.map((p) => [p.periodCode, p.currency]));
            for (const m of open) {
                const bookCurrency = currencyOf.get(periodOfDay(dateAsDay(m.bookingDay)));
                const [best] = bookCurrency ? suggestMatches(asMatchMovement(m), { ...context, bookCurrency }, 1) : [];
                if (best) certainty.set(m.id, { certainty: best.certainty, kind: best.kind });
            }
        }
        return {
            bookId, matchingActive: ERP_BANK_MATCHING_ACTIVE,
            items: views.map((v, i) => ({
                ...v, remaining: minorAsText(movements[i].remainingMinor), matched: movements[i].remainingMinor === 0,
                pendingMatchIds: [...new Set(pending.filter((p) => p.movementId === v.id).map((p) => p.matchId))], suggestion: certainty.get(v.id) ?? null,
            })),
            nextCursor: ids.length > take ? pageIds[pageIds.length - 1] : null,
        };
    });
}

// ─── Matches ──────────────────────────────────────────────────────────────

export const matchSelect = {
    id: true, bookId: true, matchStatus: true, proposalSource: true, proposedByUserId: true, reasonCodes: true, matchScore: true, entryDay: true, currency: true,
    bookMinor: true, fiscalReceiptRef: true, matchNote: true, commandHash: true, decidedByUserId: true, decidedAt: true, decidedAlone: true, rejectionCode: true, journalId: true,
    unmatchCode: true, unmatchDay: true, unmatchRequestedByUserId: true, unmatchRequestedAt: true, unmatchedByUserId: true, unmatchedAt: true, unmatchedAlone: true, reversalJournalId: true,
    returnedByMatchId: true, version: true, createdAt: true,
    movements: { select: { position: true, takenMinor: true, rate: true, bookMinor: true, movement: { select: movementSelect } }, orderBy: { position: 'asc' as const } },
    targets: {
        select: { position: true, targetKind: true, signedMinor: true, openItemId: true, customerId: true, supplierId: true, accountId: true, documentRef: true, returnsMatchId: true },
        orderBy: { position: 'asc' as const },
    },
} satisfies Prisma.ErpBankMatchSelect;
export type ErpBankMatchRow = Prisma.ErpBankMatchGetPayload<{ select: typeof matchSelect }>;

export async function readBankMatch(db: PrismaTx, ctx: RequestContext, matchId: string): Promise<ErpBankMatchRow> {
    if (!isErpRecordId(matchId)) throw notFound('Bank match not found.');
    const row = await db.erpBankMatch.findFirst({ where: { id: matchId, tenantId: ctx.tenantId }, select: matchSelect });
    if (!row) throw notFound('Bank match not found.');
    return row;
}

/** The posted balance of ledger accounts in one currency, a debit positive. */
export async function ledgerBalances(db: PrismaTx, ctx: RequestContext, bookId: string, accountIds: readonly string[], currency: string): Promise<Map<string, number>> {
    if (accountIds.length === 0) return new Map();
    const groups = await db.erpJournalLine.groupBy({
        by: ['accountId'], where: { tenantId: ctx.tenantId, bookId, accountId: { in: [...accountIds] }, journal: { bookId, status: 'POSTED', currency } },
        _sum: { debitMinor: true, creditMinor: true }, orderBy: { accountId: 'asc' },
    });
    return new Map(groups.map((g) => [g.accountId, (g._sum.debitMinor ?? 0) - (g._sum.creditMinor ?? 0)]));
}

/** The match with its transactions, what it paid, and, while it waits, what approving it would leave. */
export async function matchView(db: PrismaTx, ctx: RequestContext, k: ErpBankMatchRow) {
    const movementRows = k.movements.map((m) => m.movement);
    const [views, taken, items, accounts, banks] = await Promise.all([
        movementViews(db, ctx, movementRows),
        takenByMovement(db, ctx, movementRows.map((m) => m.id), k.id),
        readOpenBankItems(db, ctx, k.bookId, k.targets.map((t) => t.openItemId).filter((v): v is string => v !== null)),
        db.erpAccount.findMany({ where: { tenantId: ctx.tenantId, id: { in: k.targets.map((t) => t.accountId) } }, select: { id: true, code: true, label: true }, take: ERP_MATCH_PARTS_MAX }),
        db.erpBankAccount.findMany({ where: { tenantId: ctx.tenantId, id: { in: movementRows.map((m) => m.bankAccountId) } }, select: { id: true, accountLabel: true, ledgerAccountId: true }, take: ERP_MATCH_PARTS_MAX }),
    ]);
    const itemOf = new Map(items.map((i) => [i.id, i]));
    const accountOf = new Map(accounts.map((a) => [a.id, a]));
    const bankOf = new Map(banks.map((a) => [a.id, a]));
    const partyIds = [...new Set(k.targets.map((t) => t.customerId ?? t.supplierId).filter((v): v is string => v !== null))];
    const names = new Map<string, string>(items.map((i) => [i.counterpartyId, i.counterpartyName]));
    const missing = partyIds.filter((id) => !names.has(id));
    if (missing.length > 0) {
        const [cs, ss] = await Promise.all([
            db.erpCustomer.findMany({ where: { tenantId: ctx.tenantId, id: { in: missing } }, select: { id: true, legalName: true }, take: missing.length }),
            db.erpSupplier.findMany({ where: { tenantId: ctx.tenantId, id: { in: missing } }, select: { id: true, legalName: true }, take: missing.length }),
        ]);
        for (const p of [...cs, ...ss]) names.set(p.id, p.legalName);
    }
    const proposed = k.matchStatus === 'PROPOSED';
    let bankBalances: Array<{ bankAccountId: string; label: string; before: string; after: string }> | null = null;
    if (proposed) {
        const cash = new Map<string, number>();
        for (const m of k.movements) cash.set(m.movement.bankAccountId, (cash.get(m.movement.bankAccountId) ?? 0) + m.bookMinor);
        const balances = await ledgerBalances(db, ctx, k.bookId, banks.map((a) => a.ledgerAccountId), k.currency);
        bankBalances = [...cash.entries()].map(([id, moved]) => {
            const bank = bankOf.get(id);
            const before = balances.get(bank?.ledgerAccountId ?? '') ?? 0;
            return { bankAccountId: id, label: bank?.accountLabel ?? '', before: minorAsText(before), after: minorAsText(before + moved) };
        });
    }
    const person = isErpPerson(ctx) && ctx.appPermissions?.erp?.bank_view === true;
    const approver = person && holdsErpKey(ctx, 'accounting_approve');
    const waitsOn = proposed ? k.proposedByUserId : k.matchStatus === 'UNMATCH_REQUESTED' ? k.unmatchRequestedByUserId : null;
    /** One person may prepare and approve here (the workspace's setting). */
    const onePersonMayDecide = waitsOn !== null && (await onePersonMayDecideBankMatches(db, ctx));
    return {
        id: k.id, bookId: k.bookId, status: k.matchStatus, source: k.proposalSource, proposedByUserId: k.proposedByUserId, reasons: k.reasonCodes as BankMatchReason[], score: k.matchScore,
        entryDay: dateAsDay(k.entryDay), currency: k.currency, cash: minorAsText(k.bookMinor), note: k.matchNote,
        movements: k.movements.map((m, i) => {
            const before = m.movement.signedMinor - (taken.get(m.movement.id) ?? 0);
            return {
                ...views[i], bankAccountLabel: bankOf.get(m.movement.bankAccountId)?.accountLabel ?? '', taken: minorAsText(m.takenMinor), rate: m.rate, inBookCurrency: minorAsText(m.bookMinor),
                /** What the transaction holds unmatched once this match is in the books. */
                unmatchedAfter: minorAsText(before - m.takenMinor),
            };
        }),
        targets: k.targets.map((t) => {
            const item = t.openItemId ? itemOf.get(t.openItemId) : undefined;
            const party = t.customerId ?? t.supplierId;
            return {
                kind: t.targetKind as BankTargetKind, amount: minorAsText(t.signedMinor), openItemId: t.openItemId, documentRef: t.documentRef,
                counterpartyKind: t.customerId ? 'CUSTOMER' as const : t.supplierId ? 'SUPPLIER' as const : null, counterpartyId: party, counterpartyName: party ? (names.get(party) ?? null) : null,
                accountCode: accountOf.get(t.accountId)?.code ?? '', accountLabel: accountOf.get(t.accountId)?.label ?? '', returnsMatchId: t.returnsMatchId,
                /** What stays open on the item: now, and, while the match waits, after it. */
                openNow: item ? minorAsText(item.openMinor) : null, openAfter: item && proposed ? minorAsText(item.openMinor - t.signedMinor) : null,
            };
        }),
        bankBalances,
        /** Three references, never one another: a bank match alone proves no filing. */
        references: {
            documents: [...new Set(k.targets.map((t) => t.documentRef).filter((v): v is string => v !== null))],
            payments: views.map((v) => v.externalId ?? v.reference).filter((v): v is string => v !== null),
            fiscalReceipt: k.fiscalReceiptRef, filingStatus: 'NOT_PROVEN' as const,
        },
        decidedByUserId: k.decidedByUserId, decidedAt: k.decidedAt, decidedAlone: k.decidedAlone, rejectionCode: k.rejectionCode, journalId: k.journalId,
        unmatch: k.unmatchCode ? { code: k.unmatchCode, day: k.unmatchDay ? dateAsDay(k.unmatchDay) : null, requestedByUserId: k.unmatchRequestedByUserId, requestedAt: k.unmatchRequestedAt, decidedByUserId: k.unmatchedByUserId, decidedAt: k.unmatchedAt, decidedAlone: k.unmatchedAlone } : null,
        reversalJournalId: k.reversalJournalId, returnedByMatchId: k.returnedByMatchId, version: k.version, createdAt: k.createdAt,
        can: {
            decide: proposed && approver && (onePersonMayDecide || k.proposedByUserId !== ctx.userId),
            /** Whoever proposed a match may take it back while it waits; it is recorded as a rejection. */
            withdraw: proposed && person && holdsErpKey(ctx, 'accounting_manage') && k.proposedByUserId === ctx.userId,
            requestUnmatch: k.matchStatus === 'APPROVED' && person && holdsErpKey(ctx, 'accounting_manage'),
            decideUnmatch: k.matchStatus === 'UNMATCH_REQUESTED' && approver && (onePersonMayDecide || k.unmatchRequestedByUserId !== ctx.userId),
        },
    };
}
export type ErpBankMatchView = Awaited<ReturnType<typeof matchView>>;

export async function getErpBankMatch(ctx: RequestContext, matchId: string) {
    await assertErpBank(ctx, 'view', 'ErpBankMatch', matchId);
    return runInTenantContext(ctx, async (db) => matchView(db, ctx, await readBankMatch(db, ctx, matchId)));
}

/** A book's matches, newest first, a page at a time. */
export async function listErpBankMatches(ctx: RequestContext, bookId: string, query: { status?: string; limit?: number; cursor?: string } = {}) {
    await assertErpBank(ctx, 'view', 'ErpBook', bookId);
    const take = erpPageSize(query.limit);
    return runInTenantContext(ctx, async (db) => {
        await readBankBook(db, ctx, bookId);
        const rows = await db.erpBankMatch.findMany({
            where: { tenantId: ctx.tenantId, bookId, ...(query.status ? { matchStatus: query.status } : {}) },
            select: {
                id: true, matchStatus: true, proposalSource: true, proposedByUserId: true, reasonCodes: true, matchScore: true, entryDay: true, currency: true, bookMinor: true, journalId: true, version: true, createdAt: true,
                targets: { select: { targetKind: true, documentRef: true }, orderBy: { position: 'asc' }, take: 5 }, _count: { select: { movements: true, targets: true } },
            },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: take + 1,
            ...(query.cursor && isErpRecordId(query.cursor) ? { cursor: { id: query.cursor }, skip: 1 } : {}),
        });
        const page = rows.slice(0, take);
        return {
            bookId,
            items: page.map((k) => ({
                id: k.id, status: k.matchStatus, source: k.proposalSource, proposedByUserId: k.proposedByUserId, reasons: k.reasonCodes as BankMatchReason[], score: k.matchScore,
                entryDay: dateAsDay(k.entryDay), currency: k.currency, cash: minorAsText(k.bookMinor), journalId: k.journalId, version: k.version, createdAt: k.createdAt,
                documents: k.targets.map((t) => t.documentRef).filter((v): v is string => v !== null), kinds: [...new Set(k.targets.map((t) => t.targetKind))],
                movementCount: k._count.movements, targetCount: k._count.targets,
            })),
            nextCursor: rows.length > take ? page[page.length - 1].id : null,
        };
    });
}

// ─── Proposing a match ────────────────────────────────────────────────────

export interface ErpBankMatchTargetInput {
    kind: BankTargetKind;
    /** Signed as cash, decimal text, in the book's currency: money in is positive. Not given on a RETURN. */
    amount?: string;
    openItemId?: string;
    customerId?: string;
    supplierId?: string;
    accountCode?: string;
    documentRef?: string | null;
    returnsMatchId?: string;
}

export interface ErpBankMatchInput {
    commandId: string;
    /** `amount` signed, in the transaction's currency; all that is left of it when not given. */
    movements: Array<{ movementId: string; amount?: string; rate?: string }>;
    targets: ErpBankMatchTargetInput[];
    /** The day it posts on; the latest day of what it matches when not given. */
    entryDay?: string;
    fiscalReceiptRef?: string | null;
    note?: string | null;
}

type PlannedTarget = Omit<Prisma.ErpBankMatchTargetCreateManyInput, 'tenantId' | 'matchId' | 'position'>;

/** The account a target posts to, checked for the part it plays. */
async function targetAccount(db: PrismaTx, ctx: RequestContext, bookId: string, i: number, code: string | undefined, role: 'RECEIVABLE' | 'PAYABLE' | 'NONE') {
    const field = `targets.${i}.accountCode`;
    const wanted = normaliseAccountCode(code ?? '');
    if (!wanted) invalid(field, 'Name the ledger account.');
    const account = await db.erpAccount.findFirst({
        where: { tenantId: ctx.tenantId, bookId, code: wanted }, select: { id: true, kind: true, controlKind: true, restricted: true, requiredDimensions: true },
    });
    if (!account) invalid(field, 'That account is not in this book.', 'ERP_ACCOUNT_UNKNOWN', { accountCode: wanted });
    if (account.kind !== 'POSTING' || account.controlKind !== role) {
        throw new ConflictError('That account cannot take this part of a bank match.', { reason: 'ERP_POSTING_ACCOUNT_ROLE', field, accountCode: wanted, expected: role });
    }
    if (account.restricted || account.requiredDimensions.length > 0) {
        throw new ConflictError('A bank match does not post to a restricted account or one that needs a dimension.', { reason: 'ERP_BANK_ACCOUNT_RESTRICTED', field, accountCode: wanted });
    }
    return account.id;
}

async function readParty(db: PrismaTx, ctx: RequestContext, i: number, t: ErpBankMatchTargetInput): Promise<{ customerId: string | null; supplierId: string | null }> {
    if ((t.customerId === undefined) === (t.supplierId === undefined)) invalid(`targets.${i}.customerId`, 'Name one customer or one supplier.', 'ERP_PARTY_MISMATCH');
    const where = { tenantId: ctx.tenantId, id: t.customerId ?? t.supplierId ?? '' };
    const found = t.customerId !== undefined ? await db.erpCustomer.findFirst({ where, select: { id: true } }) : await db.erpSupplier.findFirst({ where, select: { id: true } });
    if (!found) invalid(`targets.${i}.customerId`, 'No such customer or supplier.', 'ERP_PARTY_MISMATCH');
    return { customerId: t.customerId ?? null, supplierId: t.supplierId ?? null };
}

/**
 * Whether a match is wholly a payment of ours that was not on an invoice: a
 * salary or a tax its payment batch settled, booked to one account. Only such
 * a match comes back without naming a customer or supplier.
 */
export async function paidObligation(db: PrismaTx, ctx: RequestContext, original: ErpBankMatchRow): Promise<boolean> {
    if (new Set(original.targets.map((t) => t.accountId)).size !== 1 || original.targets.some((t) => t.targetKind !== 'OTHER')) return false;
    const paid = await db.erpPaymentInstruction.aggregate({
        where: { tenantId: ctx.tenantId, settledMatchId: original.id, lineState: 'SETTLED', itemKind: 'OBLIGATION' }, _sum: { amountMinor: true },
    });
    return paid._sum.amountMinor !== null && paid._sum.amountMinor === -original.bookMinor;
}

/** The approved match a returned payment reverses, or why it cannot be. */
async function readReturned(db: PrismaTx, ctx: RequestContext, bookId: string, matchId: string | undefined, movement: { bankAccountId: string; takenMinor: number; signedMinor: number }) {
    const original = matchId && isErpRecordId(matchId) ? await db.erpBankMatch.findFirst({ where: { id: matchId, tenantId: ctx.tenantId, bookId }, select: matchSelect }) : null;
    if (!original) throw notFound('Bank match not found.');
    if (original.matchStatus !== 'APPROVED') throw new ConflictError('Only an approved match is returned.', { reason: 'ERP_BANK_RETURN_STATE', status: original.matchStatus });
    const paid = original.movements;
    const parties = new Set(original.targets.map((t) => `${t.customerId ?? t.supplierId}|${t.accountId}`));
    const obligation = original.targets[0].targetKind === 'OTHER' && await paidObligation(db, ctx, original);
    if (paid.length !== 1 || paid[0].rate !== '1' || paid[0].movement.bankAccountId !== movement.bankAccountId || paid[0].takenMinor !== -movement.takenMinor || movement.takenMinor !== movement.signedMinor
        || parties.size !== 1 || original.targets.some((t) => (!obligation && t.targetKind !== 'OPEN_ITEM' && t.targetKind !== 'ON_ACCOUNT') || Math.sign(t.signedMinor) !== Math.sign(paid[0].takenMinor))) {
        throw new ConflictError('That payment is not this one sent back whole. Match it to an open item or an account instead.', { reason: 'ERP_BANK_RETURN_NOT_WHOLE' });
    }
    return original;
}

export interface MatchProposer {
    source: 'PERSON' | 'AGENT';
}

/**
 * Record a match for another person to approve. Posts nothing. The same
 * command answers with the match it made.
 */
export async function proposeErpBankMatch(ctx: RequestContext, bookId: string, input: ErpBankMatchInput, by: MatchProposer = { source: 'PERSON' }) {
    try {
        return await proposeMatch(ctx, bookId, input, by);
    } catch (err) {
        // The same command twice at once: the other one's match answers both.
        if (!isUnique(err)) throw err;
        return proposeMatch(ctx, bookId, input, by);
    }
}

async function proposeMatch(ctx: RequestContext, bookId: string, input: ErpBankMatchInput, by: MatchProposer) {
    await assertErpBankPerson(ctx, 'accounting_manage', 'ErpBook', bookId);
    if (by.source === 'AGENT' && !ERP_BANK_MATCHING_ACTIVE) matchingPaused();
    const commandId = assertErpCommandId(input.commandId);
    const commandHash = erpFingerprint({ by: ctx.userId ?? null, source: by.source, bookId, ...input, commandId: undefined });
    if (!Array.isArray(input.movements) || input.movements.length < 1 || input.movements.length > ERP_MATCH_PARTS_MAX) invalid('movements', 'Name 1 to 100 bank transactions.');
    if (!Array.isArray(input.targets) || input.targets.length > ERP_MATCH_PARTS_MAX) invalid('targets', 'Name at most 100 things the money paid.');
    if (new Set(input.movements.map((m) => m.movementId)).size !== input.movements.length) invalid('movements', 'Name each transaction once.');
    const named = input.targets.map((t) => t.openItemId).filter((v): v is string => v !== undefined);
    if (new Set(named).size !== named.length) invalid('targets', 'Name each open item once.');
    const note = input.note ? sanitizePlainText(input.note).trim().slice(0, 1000) || null : null;
    const fiscalReceiptRef = input.fiscalReceiptRef ? sanitizePlainText(input.fiscalReceiptRef).trim().slice(0, 60) || null : null;
    if (input.entryDay !== undefined && !isCalendarDay(input.entryDay)) invalid('entryDay', 'A day is YYYY-MM-DD.');

    return runInTenantContext(ctx, async (db) => {
        const existing = await db.erpBankMatch.findFirst({ where: { tenantId: ctx.tenantId, commandId }, select: matchSelect });
        if (existing) {
            if (existing.commandHash !== commandHash) throw new ConflictError('That command id was used for another match.', { reason: 'ERP_BANK_MATCH_COMMAND_REUSED' });
            return { match: await matchView(db, ctx, existing), replayed: true };
        }
        const book = await readBankBook(db, ctx, bookId);
        if (book.status !== 'OPEN') throw new ConflictError('This book is archived.', { reason: 'ERP_BOOK_ARCHIVED' });
        const ids = input.movements.map((m) => m.movementId);
        const found = await db.erpBankMovement.findMany({ where: { tenantId: ctx.tenantId, bookId, id: { in: ids.filter(isErpRecordId) } }, select: movementSelect, take: ids.length });
        if (found.length !== ids.length) throw notFound('Bank transaction not found.');
        for (const m of found) refuseDuplicate(m);
        const byId = new Map((await withRemaining(db, ctx, found)).map((m) => [m.id, m]));
        const items = new Map((await readOpenBankItems(db, ctx, bookId, named)).map((i) => [i.id, i]));

        const returnsId = input.targets.find((t) => t.kind === 'RETURN')?.returnsMatchId;
        const returned = returnsId && isErpRecordId(returnsId) ? await db.erpBankMatch.findFirst({ where: { id: returnsId, tenantId: ctx.tenantId, bookId }, select: { entryDay: true } }) : null;
        const latest = [
            ...found.map((m) => dateAsDay(m.bookingDay)), ...[...items.values()].map((i) => i.entryDay), ...(returned ? [dateAsDay(returned.entryDay)] : []),
        ].sort().pop() as string;
        if (input.entryDay !== undefined && input.entryDay < latest) invalid('entryDay', 'A match posts on or after the days of what it matches.', 'ERP_BANK_ENTRY_DAY');
        const { entryDay, currency } = await postingDay(db, ctx, bookId, latest, input.entryDay);

        const movements = input.movements.map((m, i) => {
            const row = byId.get(m.movementId) as OpenMovement;
            const takenMinor = m.amount === undefined ? row.remainingMinor : parseSignedMinor(m.amount);
            if (takenMinor === null || (takenMinor === 0 && row.remainingMinor !== 0)) invalid(`movements.${i}.amount`, 'An amount is signed decimal text with at most two decimals.', 'ERP_AMOUNT_PRECISION');
            if (takenMinor === 0 || Math.sign(takenMinor) !== Math.sign(row.signedMinor) || Math.abs(takenMinor) > Math.abs(row.remainingMinor)) {
                throw new ConflictError('The transaction does not hold that much unmatched.', { reason: 'ERP_BANK_MOVEMENT_EXCEEDED', movementId: row.id, remaining: minorAsText(row.remainingMinor) });
            }
            let rate = '1';
            if (row.currency !== currency) {
                if (!isRateText(m.rate) || m.rate === '1') invalid(`movements.${i}.rate`, 'A transaction in another currency needs its rate: positive decimal text, at most nine decimals.', 'ERP_BANK_RATE_REQUIRED');
                rate = m.rate;
            } else if (m.rate !== undefined && m.rate !== '1') invalid(`movements.${i}.rate`, 'A transaction in the book\'s currency has no rate.');
            const bookMinor = Math.sign(takenMinor) * convertMinor(Math.abs(takenMinor), rate);
            if (bookMinor === 0 || Math.abs(bookMinor) > ERP_MAX_MINOR) invalid(`movements.${i}.amount`, 'The converted amount is out of range.', 'ERP_AMOUNT_PRECISION');
            return { row, takenMinor, rate, bookMinor };
        });

        const targets: PlannedTarget[] = [];
        for (const [i, t] of input.targets.entries()) {
            if (t.kind === 'RETURN') {
                if (input.targets.length !== 1 || movements.length !== 1 || movements[0].rate !== '1') invalid('targets', 'A returned payment is matched on its own.', 'ERP_BANK_RETURN_NOT_WHOLE');
                const m = movements[0];
                const original = await readReturned(db, ctx, bookId, t.returnsMatchId, { bankAccountId: m.row.bankAccountId, takenMinor: m.takenMinor, signedMinor: m.row.signedMinor });
                const first = original.targets[0];
                targets.push({ targetKind: 'RETURN', signedMinor: m.bookMinor, returnsMatchId: original.id, customerId: first.customerId, supplierId: first.supplierId, accountId: first.accountId, documentRef: first.documentRef });
                continue;
            }
            const signedMinor = parseSignedMinor(t.amount);
            if (signedMinor === null || signedMinor === 0) invalid(`targets.${i}.amount`, 'An amount is signed decimal text with at most two decimals.', 'ERP_AMOUNT_PRECISION');
            const documentRef = t.documentRef ? sanitizePlainText(t.documentRef).trim().slice(0, 60) || null : null;
            if (t.kind === 'OPEN_ITEM') {
                const item = items.get(t.openItemId ?? '');
                if (!item) throw notFound('Open item not found.');
                if (item.currency !== currency) throw new ConflictError('That open item is kept in another currency than the book uses on this day.', { reason: 'ERP_BANK_ITEM_CURRENCY', openItemId: item.id });
                if (Math.sign(signedMinor) !== Math.sign(item.openMinor) || Math.abs(signedMinor) > Math.abs(item.openMinor)) {
                    throw new ConflictError('That is more than is left open on an item.', { reason: 'ERP_ALLOCATION_EXCEEDS', openItemId: item.id, open: minorAsText(item.openMinor) });
                }
                targets.push({
                    targetKind: 'OPEN_ITEM', signedMinor, openItemId: item.id, accountId: item.accountId, documentRef: item.documentRef,
                    customerId: item.counterpartyKind === 'CUSTOMER' ? item.counterpartyId : null, supplierId: item.counterpartyKind === 'SUPPLIER' ? item.counterpartyId : null,
                });
            } else if (t.kind === 'ON_ACCOUNT') {
                const party = await readParty(db, ctx, i, t);
                targets.push({ targetKind: 'ON_ACCOUNT', signedMinor, ...party, accountId: await targetAccount(db, ctx, bookId, i, t.accountCode, party.customerId ? 'RECEIVABLE' : 'PAYABLE'), documentRef });
            } else {
                // An exchange difference exists only where currencies do: in
                // one currency a shortfall is a part payment, a fee or a discount.
                if (t.kind === 'FX_DIFFERENCE' && movements.every((m) => m.rate === '1')) {
                    throw new ConflictError('There is no exchange difference in a match in one currency.', { reason: 'ERP_BANK_FX_NOT_FOREIGN' });
                }
                targets.push({ targetKind: t.kind, signedMinor, accountId: await targetAccount(db, ctx, bookId, i, t.accountCode, 'NONE'), documentRef });
            }
        }
        const moved = movements.reduce((n, m) => n + m.bookMinor, 0);
        const paid = targets.reduce((n, t) => n + t.signedMinor, 0);
        if (moved !== paid || (targets.length === 0 && new Set(movements.map((m) => m.row.bankAccountId)).size < 2)) {
            throw new ConflictError('What the money paid does not add up to the transactions.', {
                reason: 'ERP_BANK_MATCH_UNBALANCED', transactions: minorAsText(moved), paid: minorAsText(paid), difference: minorAsText(moved - paid),
            });
        }

        const reasons = await reasonsFor(db, ctx, bookId, movements, targets, items, currency);
        const created = await db.erpBankMatch.create({
            data: {
                tenantId: ctx.tenantId, bookId, proposalSource: by.source, proposedByUserId: ctx.userId as string, reasonCodes: reasons, matchScore: matchScore(reasons),
                entryDay: dayAsDate(entryDay), currency, bookMinor: moved, fiscalReceiptRef, matchNote: note, commandId, commandHash,
            },
            select: { id: true },
        });
        await db.erpBankMatchMovement.createMany({
            data: movements.map((m, i) => ({ tenantId: ctx.tenantId, matchId: created.id, movementId: m.row.id, position: i + 1, takenMinor: m.takenMinor, rate: m.rate, bookMinor: m.bookMinor })),
        });
        if (targets.length > 0) await db.erpBankMatchTarget.createMany({ data: targets.map((t, i) => ({ ...t, tenantId: ctx.tenantId, matchId: created.id, position: i + 1 })) });
        await logEvent(db, ctx, {
            action: 'ERP_BANK_MATCH_PROPOSED', entityType: 'ErpBankMatch', entityId: created.id,
            detailsJson: audit('erp_bank_match_proposed', {
                bookId, source: by.source, reasons, movementIds: ids, targets: targets.map((t) => ({ kind: t.targetKind, openItemId: t.openItemId ?? null })),
            }),
        });
        return { match: await matchView(db, ctx, await readBankMatch(db, ctx, created.id)), replayed: false };
    });
}

/** What an agent's proposal names: one transaction and the open items it paid. */
export interface ErpBankMatchProposalInput {
    bookId: string;
    movementId: string;
    /** Signed as cash, decimal text: money in is positive. */
    openItems: ReadonlyArray<{ openItemId: string; amount: string }>;
}

/**
 * An agent's bank match proposal as the review queue stores it (P20.2b).
 * Everybody who may read the books reads that queue, and the bank is a
 * restricted key, so nothing the bank said is here: no payer, bank text,
 * payment reference, account number or bank transaction id. The reviewer sees
 * the invoices, whom they are with and the amounts.
 */
export interface ErpBankMatchProposal {
    book: { id: string; name: string };
    movementId: string;
    total: string;
    currency: string;
    openItems: Array<{ openItemId: string; documentRef: string | null; counterparty: string; amount: string }>;
}

/**
 * Read what an agent's proposal names, as the caller may see it, and return
 * what the queue stores. Writes nothing. The amounts must be exactly what the
 * transaction still holds unmatched: a fee, a difference or money kept on
 * account is for a person to enter. `proposeErpBankMatch` checks all of it
 * again when the proposal is approved.
 */
export async function readErpBankMatchProposalTarget(ctx: RequestContext, input: ErpBankMatchProposalInput): Promise<ErpBankMatchProposal> {
    await assertErpBank(ctx, 'accounting_manage', 'ErpBankMovement', input.movementId);
    if (!ERP_BANK_MATCHING_ACTIVE) matchingPaused();
    const ids = input.openItems.map((i) => i.openItemId);
    if (new Set(ids).size !== ids.length) invalid('openItems', 'Name each open item once.');
    return runInTenantContext(ctx, async (db) => {
        const { status } = await readBankBook(db, ctx, input.bookId);
        if (status !== 'OPEN') throw new ConflictError('This book is archived.', { reason: 'ERP_BOOK_ARCHIVED' });
        const book = await db.erpBook.findFirstOrThrow({ where: { id: input.bookId, tenantId: ctx.tenantId }, select: { id: true, entityLabel: true } });
        const [movement] = await withRemaining(db, ctx, [await readBankMovement(db, ctx, input.movementId)]);
        if (movement.bookId !== book.id) throw notFound('Bank transaction not found.');
        refuseDuplicate(movement);
        const items = new Map((await readOpenBankItems(db, ctx, book.id, ids)).map((i) => [i.id, i]));
        if (items.size !== ids.length) throw notFound('Open item not found.');

        const latest = [dateAsDay(movement.bookingDay), ...[...items.values()].map((i) => i.entryDay)].sort().pop() as string;
        const { currency } = await postingDay(db, ctx, book.id, latest);
        if (movement.currency !== currency) invalid('movementId', 'A transaction in another currency needs its rate, which a person enters.', 'ERP_BANK_RATE_REQUIRED');

        let total = 0;
        const openItems = input.openItems.map((named, i) => {
            const item = items.get(named.openItemId) as OpenBankItem;
            const signedMinor = parseSignedMinor(named.amount);
            if (signedMinor === null || signedMinor === 0) invalid(`openItems.${i}.amount`, 'An amount is signed decimal text with at most two decimals.', 'ERP_AMOUNT_PRECISION');
            if (item.currency !== currency) throw new ConflictError('That open item is kept in another currency than the book uses on this day.', { reason: 'ERP_BANK_ITEM_CURRENCY', openItemId: item.id });
            if (Math.sign(signedMinor) !== Math.sign(item.openMinor) || Math.abs(signedMinor) > Math.abs(item.openMinor)) {
                throw new ConflictError('That is more than is left open on an item.', { reason: 'ERP_ALLOCATION_EXCEEDS', openItemId: item.id, open: minorAsText(item.openMinor) });
            }
            total += signedMinor;
            return { openItemId: item.id, documentRef: item.documentRef, counterparty: item.counterpartyName, amount: minorAsText(signedMinor) };
        });
        if (movement.remainingMinor === 0) throw new ConflictError('The transaction does not hold that much unmatched.', { reason: 'ERP_BANK_MOVEMENT_EXCEEDED', movementId: movement.id, remaining: minorAsText(0) });
        if (total !== movement.remainingMinor) {
            throw new ConflictError('What the money paid does not add up to the transactions.', {
                reason: 'ERP_BANK_MATCH_UNBALANCED', transactions: minorAsText(movement.remainingMinor), paid: minorAsText(total), difference: minorAsText(movement.remainingMinor - total),
            });
        }
        return { book: { id: book.id, name: book.entityLabel }, movementId: movement.id, total: minorAsText(total), currency, openItems };
    });
}

/**
 * Whether a waiting proposal still holds, asked as its approver before the
 * queue records the approval: they are a person who may match, the brake is
 * off, and the transaction and the items are as they were proposed.
 */
export async function assertErpBankMatchProposalHolds(ctx: RequestContext, stored: ErpBankMatchProposal): Promise<void> {
    await assertErpBankPerson(ctx, 'accounting_manage', 'ErpBankMovement', stored.movementId);
    await readErpBankMatchProposalTarget(ctx, {
        bookId: stored.book.id, movementId: stored.movementId, openItems: stored.openItems.map((i) => ({ openItemId: i.openItemId, amount: i.amount })),
    });
}

/** The evidence behind a match, as the server reads it. */
async function reasonsFor(
    db: PrismaTx,
    ctx: RequestContext,
    bookId: string,
    movements: readonly { row: OpenMovement; bookMinor: number }[],
    targets: readonly PlannedTarget[],
    items: ReadonlyMap<string, OpenBankItem>,
    bookCurrency: string,
): Promise<BankMatchReason[]> {
    if (targets.length === 0) return ['OWN_ACCOUNTS', 'AMOUNT_EXACT'];
    if (targets[0].targetKind === 'RETURN') return ['REVERSES_PAYMENT', 'AMOUNT_EXACT'];
    const paid = targets.filter((t) => t.targetKind === 'OPEN_ITEM').map((t) => ({ item: items.get(t.openItemId as string) as OpenBankItem, amountMinor: t.signedMinor }));
    if (paid.length === 0) return ['CHOSEN_BY_HAND'];
    const hashes = movements.map((m) => m.row.payerIdentifierHash).filter((v): v is string => v !== null);
    const knownAccounts = await readKnownAccounts(db, ctx, bookId, hashes);
    const cash = movements.reduce((n, m) => n + m.bookMinor, 0);
    // Several transactions: a reason holds only when every one of them gives it.
    const each = movements.map((m) => evidenceFor({ ...asMatchMovement(m.row) }, paid, cash, { knownAccounts, bookCurrency }));
    const shared = each[0].filter((r) => each.every((e) => e.includes(r)));
    return shared.length > 0 ? shared : ['CHOSEN_BY_HAND'];
}

/** Turn a proposal down with a closed code. The transactions stay unmatched. */
export async function rejectErpBankMatch(ctx: RequestContext, matchId: string, input: { expectedVersion: number; rejectionCode: string }) {
    await assertErpBankPerson(ctx, 'accounting_manage', 'ErpBankMatch', matchId);
    if (!(BANK_REJECTION_CODES as readonly string[]).includes(input.rejectionCode)) invalid('rejectionCode', 'Unknown rejection code.');
    return runInTenantContext(ctx, async (db) => {
        const k = await readBankMatch(db, ctx, matchId);
        if (k.matchStatus === 'REJECTED' && k.version === input.expectedVersion + 1 && k.rejectionCode === input.rejectionCode) return { match: await matchView(db, ctx, k), replayed: true };
        if (k.matchStatus !== 'PROPOSED') throw new ConflictError('This match was already decided.', { reason: 'ERP_BANK_MATCH_DECIDED', status: k.matchStatus });
        if (k.version !== input.expectedVersion) throw erpStaleVersion('bank match', await matchView(db, ctx, k));
        const moved = await db.erpBankMatch.updateMany({
            where: { id: k.id, tenantId: ctx.tenantId, matchStatus: 'PROPOSED', version: k.version },
            data: { matchStatus: 'REJECTED', rejectionCode: input.rejectionCode, decidedByUserId: ctx.userId as string, decidedAt: new Date(), version: k.version + 1 },
        });
        const now = await readBankMatch(db, ctx, matchId);
        if (moved.count !== 1) throw erpStaleVersion('bank match', await matchView(db, ctx, now));
        await logEvent(db, ctx, {
            action: 'ERP_BANK_MATCH_REJECTED', entityType: 'ErpBankMatch', entityId: k.id, detailsJson: audit('erp_bank_match_rejected', { bookId: k.bookId, rejectionCode: input.rejectionCode }),
        });
        return { match: await matchView(db, ctx, now), replayed: false };
    });
}
