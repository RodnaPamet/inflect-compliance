/**
 * The bank balances of a month (Inflect Business P20). An account whose
 * statements are in ERP is read from them: what the bank says it held on the
 * month's last day against what the ledger holds, with every transaction up to
 * that day in the books. Nobody states its balance. An account without
 * statements keeps the balance a person states (./external.ts).
 *
 * The bank's balance on a day is the closing balance of the first statement
 * that reaches it, less what that statement moved afterwards. So a statement
 * that runs into the next month answers for this one too.
 *
 * References name the ledger account and never the bank account: a close is
 * read by people who may not see the bank.
 */
import type { PrismaTx } from '@/lib/db-context';
import { ConflictError } from '@/lib/errors/types';
import { blockersOf, closeFigure, closeReading } from '@/lib/erp/close/readings';
import type { CloseSourceReading } from '@/lib/erp/close/contract';
import { dateAsDay } from '@/lib/erp/books';
import { BANK_MOVEMENTS_IN_BOOKS } from '../../bank-in-books';
import { readStatementGaps } from '../../bank-statements';
import type { CloseScope } from '../scope';
import { readExternalSourceInTx } from './external';

/** The bank accounts one book's close reads. */
const BANK_ACCOUNTS_MAX = 200;
const ZERO = BigInt(0);

/**
 * The day the book's opening balances stand on. Whatever the bank moved
 * before it is inside them, and is not asked for a second time.
 */
async function openingDayInTx(db: PrismaTx, scope: Pick<CloseScope, 'tenantId' | 'bookId'>): Promise<Date | null> {
    const opening = await db.erpJournal.findFirst({
        where: { tenantId: scope.tenantId, bookId: scope.bookId, status: 'POSTED', kind: 'OPENING', reversals: { none: { status: 'POSTED' } } },
        orderBy: { entryDate: 'asc' }, select: { entryDate: true },
    });
    return opening?.entryDate ?? null;
}

/**
 * The bank accounts a month is read from: those whose statements begin in it
 * or before it. The lev left the banks with the euro's arrival, so a lev
 * account says nothing about a month kept in euro. A month that ends before
 * the opening balances holds nothing of the bank's in the books.
 */
export async function readConnectedBanksInTx(db: PrismaTx, scope: Pick<CloseScope, 'tenantId' | 'bookId' | 'endsOn' | 'currency'>) {
    const openingDay = await openingDayInTx(db, scope);
    if (openingDay && openingDay > scope.endsOn) return { openingDay, banks: [] };
    const banks = await db.erpBankAccount.findMany({
        where: {
            tenantId: scope.tenantId, bookId: scope.bookId, statements: { some: { periodFrom: { lte: scope.endsOn } } },
            ...(scope.currency === 'EUR' ? { currency: { not: 'BGN' } } : {}),
        },
        select: { id: true, currency: true, accountStatus: true, ledgerAccountId: true },
        orderBy: { id: 'asc' }, take: BANK_ACCOUNTS_MAX + 1,
    });
    if (banks.length > BANK_ACCOUNTS_MAX) throw new ConflictError('This book has more bank accounts than one close reads.', { reason: 'ERP_CLOSE_TOO_LARGE', max: BANK_ACCOUNTS_MAX });
    const accounts = await db.erpAccount.findMany({
        where: { tenantId: scope.tenantId, bookId: scope.bookId, id: { in: banks.map((b) => b.ledgerAccountId) } },
        select: { id: true, code: true }, take: BANK_ACCOUNTS_MAX,
    });
    const codes = new Map(accounts.map((a) => [a.id, a.code]));
    return { openingDay, banks: banks.map((b) => ({ ...b, accountCode: codes.get(b.ledgerAccountId) ?? '' })) };
}
type ConnectedBank = Awaited<ReturnType<typeof readConnectedBanksInTx>>['banks'][number];

/** What the bank says the account held at the end of the month; `null` when no statement reaches it. */
async function bankBalanceInTx(db: PrismaTx, scope: CloseScope, bank: ConnectedBank) {
    const where = { tenantId: scope.tenantId, bankAccountId: bank.id };
    const select = { id: true, periodTo: true, closingMinor: true } as const;
    const reaches = await db.erpBankStatement.findFirst({
        where: { ...where, periodTo: { gte: scope.endsOn } }, select, orderBy: [{ periodTo: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
    });
    if (reaches) {
        const after = await db.erpBankStatementLine.aggregate({
            where: { tenantId: scope.tenantId, statementId: reaches.id, bookingDay: { gt: scope.endsOn } }, _sum: { signedMinor: true },
        });
        return { statementId: reaches.id, throughDay: dateAsDay(reaches.periodTo), balanceMinor: BigInt(reaches.closingMinor) - BigInt(after._sum.signedMinor ?? 0) };
    }
    // A closed account sends no more statements: its last one must have left it empty.
    const last = await db.erpBankStatement.findFirst({ where, select, orderBy: [{ periodTo: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }] });
    const emptied = bank.accountStatus === 'CLOSED' && last?.closingMinor === 0;
    return { statementId: last?.id ?? null, throughDay: scope.endDay, balanceMinor: emptied ? ZERO : null };
}

async function readOneBankInTx(db: PrismaTx, scope: CloseScope, bank: ConnectedBank, openingDay: Date | null) {
    const { tenantId } = scope;
    const fromDay = openingDay ? dateAsDay(openingDay) : '0001-01-01';
    const balance = await bankBalanceInTx(db, scope, bank);
    const [moved] = await db.$queryRawUnsafe<Array<{ open: bigint; moved: bigint | null; inBooks: bigint | null }>>(
        `SELECT count(*) FILTER (WHERE x."signedMinor" <> x."inBooks") AS "open", sum(x."signedMinor") AS "moved", sum(x."inBooks") AS "inBooks"
           FROM (${BANK_MOVEMENTS_IN_BOOKS}) x WHERE x."bookingDay" >= $4::date`,
        tenantId, bank.id, scope.endDay, fromDay,
    );
    const undecided = await db.erpBankStatementLine.count({
        where: {
            tenantId, bankAccountId: bank.id, lineState: 'REVIEW', identityDecision: null,
            bookingDay: { lte: scope.endsOn, ...(openingDay ? { gte: openingDay } : {}) },
        },
    });
    const gaps = (await readStatementGaps(db, { tenantId }, bank.id, balance.throughDay)).filter((g) => g.toDay >= fromDay);
    return {
        accountCode: bank.accountCode, accountId: bank.ledgerAccountId, currency: bank.currency, balanceMinor: balance.balanceMinor,
        open: Number(moved?.open ?? 0), undecided, gaps: gaps.length,
        facts: [bank.id, balance.statementId, String(moved?.moved ?? 0), String(moved?.inBooks ?? 0)],
    };
}

/** What the ledger holds on these accounts at the month's end, in each currency they were posted in. */
async function ledgerByCurrencyInTx(db: PrismaTx, scope: CloseScope, accountIds: readonly string[]) {
    const rows = await db.$queryRaw<Array<{ accountId: string; lineCurrency: string; minor: string }>>`
        SELECT l."accountId", l."lineCurrency", SUM(CASE WHEN l."debitMinor" > 0 THEN l."amountMinor" ELSE -l."amountMinor" END)::text AS "minor"
          FROM "ErpJournalLine" l
          JOIN "ErpJournal" j ON j."id" = l."journalId" AND j."status" = 'POSTED' AND j."currency" = ${scope.currency} AND j."entryDate" <= ${scope.endDay}::date
         WHERE l."tenantId" = ${scope.tenantId} AND l."bookId" = ${scope.bookId} AND l."accountId" = ANY(${[...accountIds]})
         GROUP BY l."accountId", l."lineCurrency"`;
    return new Map(rows.map((r) => [`${r.accountId} ${r.lineCurrency}`, BigInt(r.minor)]));
}

export async function readBankInTx(db: PrismaTx, scope: CloseScope): Promise<CloseSourceReading> {
    const { openingDay, banks: connected } = await readConnectedBanksInTx(db, scope);
    const stated = await readExternalSourceInTx(db, scope, 'BANK', { readElsewhere: new Set(connected.map((b) => b.accountCode)) });
    if (connected.length === 0) return stated;

    const banks: Array<Awaited<ReturnType<typeof readOneBankInTx>>> = [];
    for (const bank of connected) banks.push(await readOneBankInTx(db, scope, bank, openingDay)); // guardrail-allow: n+1 — one book's bank accounts, each a few bounded reads.
    const ledger = await ledgerByCurrencyInTx(db, scope, [...new Set(banks.map((b) => b.accountId))]);

    // One ledger account may have stood for several bank accounts over the years: the bank's side is their sum.
    // A side one of them has no statement for is missing, not zero, so it is named and never compared.
    const sides = new Map<string, { accountCode: string; currency: string; bankMinor: bigint | null }>();
    for (const b of banks) {
        const key = `${b.accountId} ${b.currency}`;
        const side = sides.get(key) ?? { accountCode: b.accountCode, currency: b.currency, bankMinor: ZERO };
        side.bankMinor = side.bankMinor === null || b.balanceMinor === null ? null : side.bankMinor + b.balanceMinor;
        sides.set(key, side);
    }
    const figures = [...sides.entries()]
        .flatMap(([key, s]) => (s.bankMinor === null ? [] : [closeFigure('BANK_STATEMENT_BALANCE', s.currency, ledger.get(key) ?? ZERO, s.bankMinor, s.accountCode)]))
        .sort((a, b) => (`${a.accountCode} ${a.currency}` < `${b.accountCode} ${b.currency}` ? -1 : 1));

    const codeOf = new Map(banks.map((b) => [b.accountId, b.accountCode]));
    const strange = [...ledger.entries()].filter(([key, minor]) => minor !== ZERO && !sides.has(key)).map(([key]) => codeOf.get(key.split(' ')[0]) ?? null);
    const named = (code: string, countOf: (b: (typeof banks)[number]) => number) => {
        const those = banks.filter((b) => countOf(b) > 0);
        return blockersOf(code, [...new Set(those.map((b) => b.accountCode))].sort(), those.reduce((n, b) => n + countOf(b), 0));
    };
    const blockers = [
        ...named('BANK_STATEMENT_MISSING', (b) => (b.balanceMinor === null ? 1 : 0)),
        ...named('BANK_STATEMENT_GAP', (b) => b.gaps),
        ...named('BANK_LINES_UNDECIDED', (b) => b.undecided),
        ...named('BANK_TRANSACTIONS_OPEN', (b) => b.open),
        ...blockersOf('BANK_OTHER_CURRENCY', [...new Set(strange)].sort(), strange.length),
    ];
    return closeReading('BANK', true, [...figures, ...stated.figures], [...blockers, ...stated.blockers], {
        banks: banks.map((b) => b.facts), stated: stated.applies ? stated.watermark : null,
    });
}
