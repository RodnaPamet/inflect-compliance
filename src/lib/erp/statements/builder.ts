/**
 * Builds a year's statements from the ledger's sums per account (Inflect
 * Business P18.3). Pure: exact minor units in, exact minor units out.
 *
 * - The balance sheet takes each account's closing balance. The year's result
 *   is its own equity line whether or not income and expense were already
 *   transferred: what the transfer moved into an equity account is shown there
 *   and not under earlier years, so the statement reads the same before and
 *   after the transfer.
 * - The income statement takes the year's income and expense with the closing
 *   transfer left out.
 * - The cash flow is direct: in an entry that touches cash, every line that is
 *   not cash is the other side of the money, so a credit is a receipt and a
 *   debit a payment on that account's cash-flow line. Entries balance, so the
 *   lines add up to the change in cash exactly; moving cash between cash
 *   accounts is nothing. An entry that only restates foreign cash at a new
 *   rate brought no money, so its other side is on the exchange line.
 * - A transfer that was taken back and posted again moved nothing the first
 *   time, so equity shows neither the first transfer nor its reversal.
 *
 * A balance no line takes is listed by account and never dropped.
 */
import {
    defaultCashFlowLine, EQUITY_COLUMNS, isCashLine, placementOf, STATEMENT_LINES, statementLineOf,
    type AccountPlacement, type EquityColumn, type EquityRowCode,
} from './catalogue';

const ZERO = BigInt(0);
const PRIOR_RESULT: EquityColumn = 'BS.C.V';
const YEAR_RESULT: EquityColumn = 'BS.C.VI';
const EXCHANGE_LINE = 'CF.A.5';

export interface StatementAccountInput {
    readonly accountId: string;
    readonly code: string;
    readonly label: string;
    readonly statementLine: string | null;
    /** Brought into the year: earlier entries and the opening. Debit positive. */
    readonly openingMinor: bigint;
    /** The year's own entries, the closing transfer included and the opening not. */
    readonly debitMinor: bigint;
    readonly creditMinor: bigint;
    /** What the closing transfer (and any reversal of it) moved. Debit positive. */
    readonly transferMinor: bigint;
    /** What a transfer moved and its reversal took back: in the debits and in the credits alike. */
    readonly transferUndoneMinor?: bigint;
    /** Its credits and debits in entries that touch cash, without the two below; zero on a cash account. */
    readonly cashReceiptMinor: bigint;
    readonly cashPaymentMinor: bigint;
    /** Its credits and debits in entries that only restate cash at a new exchange rate. */
    readonly exchangeReceiptMinor?: bigint;
    readonly exchangePaymentMinor?: bigint;
}

/** Where a person put an account, over the default. */
export interface StatementOverride { readonly cashFlowLine: string | null; readonly equityColumn: string | null }

export interface AccountShare { readonly accountId: string; readonly code: string; readonly label: string; readonly minor: bigint }

export interface UnmappedBalance {
    readonly accountId: string;
    readonly code: string;
    readonly label: string;
    readonly statementLine: string | null;
    readonly why: 'NO_LINE' | 'UNKNOWN_LINE' | 'LINE_IS_A_TOTAL';
    /** Debit positive. */
    readonly openingMinor: bigint;
    readonly closingMinor: bigint;
}

export type StatementCheckCode =
    | 'TRIAL_BALANCE' | 'BALANCE_SHEET' | 'CASH' | 'RESULT' | 'EQUITY' | 'UNMAPPED' | 'OFF_BALANCE' | 'OPENING_RESULT' | 'OPENING_CURRENCY' | 'OPENING_TRACE' | 'PRIOR_YEAR' | 'MONTHS';

export interface StatementCheck {
    readonly check: StatementCheckCode;
    readonly passes: boolean;
    /** The two figures compared, where there are two. */
    readonly leftMinor?: string;
    readonly rightMinor?: string;
    /** Codes of the months, lines or accounts it is about. */
    readonly about?: readonly string[];
}

export interface BuiltFigures {
    /** Every leaf line's exact amount, on the line's own side. */
    readonly leaves: ReadonlyMap<string, bigint>;
    /** The balance-sheet leaves as the year began. */
    readonly openingLeaves: ReadonlyMap<string, bigint>;
    /** The accounts behind each leaf; their amounts add up to it. */
    readonly shares: ReadonlyMap<string, readonly AccountShare[]>;
    /** Money in and money out per cash-flow leaf. */
    readonly cashSides: ReadonlyMap<string, { readonly inMinor: bigint; readonly outMinor: bigint }>;
    readonly equity: ReadonlyMap<EquityRowCode, ReadonlyMap<EquityColumn, bigint>>;
    readonly unmapped: readonly UnmappedBalance[];
    readonly checks: readonly StatementCheck[];
}

/** Every total from its lines, and the leaves themselves. */
export function totalsOf(leaves: ReadonlyMap<string, bigint>): Map<string, bigint> {
    const out = new Map<string, bigint>();
    const childrenOf = new Map<string, typeof STATEMENT_LINES[number][]>();
    for (const l of STATEMENT_LINES) if (l.parent) childrenOf.set(l.parent, [...(childrenOf.get(l.parent) ?? []), l]);
    const valueOf = (code: string): bigint => {
        const known = out.get(code);
        if (known !== undefined) return known;
        const children = childrenOf.get(code);
        const v = children ? children.reduce((s, c) => s + valueOf(c.code) * BigInt(c.weight), ZERO) : leaves.get(code) ?? ZERO;
        out.set(code, v);
        return v;
    };
    for (const l of STATEMENT_LINES) valueOf(l.code);
    return out;
}

function check(code: StatementCheckCode, left: bigint, right: bigint): StatementCheck {
    return { check: code, passes: left === right, leftMinor: left.toString(), rightMinor: right.toString() };
}

class Ledger {
    readonly amounts = new Map<string, bigint>();
    readonly shares = new Map<string, AccountShare[]>();
    add(line: string, a: StatementAccountInput, minor: bigint): void {
        if (minor === ZERO) return;
        this.amounts.set(line, (this.amounts.get(line) ?? ZERO) + minor);
        const list = this.shares.get(line) ?? [];
        const at = list.findIndex((s) => s.accountId === a.accountId);
        if (at < 0) list.push({ accountId: a.accountId, code: a.code, label: a.label, minor });
        else list[at] = { ...list[at], minor: list[at].minor + minor };
        this.shares.set(line, list);
    }
}

function equityColumnOf(line: string, override: StatementOverride | undefined): EquityColumn {
    return (override?.equityColumn ?? line) as EquityColumn;
}

/** Where one account sits: its placement and the exact amounts it brings. */
interface Placed { readonly a: StatementAccountInput; readonly p: AccountPlacement; readonly closing: bigint }

export function buildStatements(
    accounts: readonly StatementAccountInput[], overrides: ReadonlyMap<string, StatementOverride> = new Map(),
): BuiltFigures {
    const placed: Placed[] = accounts.map((a) => ({
        a, p: placementOf(a.statementLine), closing: a.openingMinor + a.debitMinor - a.creditMinor,
    }));
    const book = new Ledger();
    const opening = new Ledger();
    const cashSides = new Map<string, { inMinor: bigint; outMinor: bigint }>();
    const equity = new Map<EquityRowCode, Map<EquityColumn, bigint>>(
        (['OPENING', 'RESULT', 'INCREASES', 'DECREASES', 'CLOSING'] as const).map((r) => [r, new Map(EQUITY_COLUMNS.map((c) => [c, ZERO]))]),
    );
    const bump = (row: EquityRowCode, col: EquityColumn, minor: bigint) => {
        const cells = equity.get(row) as Map<EquityColumn, bigint>;
        cells.set(col, (cells.get(col) ?? ZERO) + minor);
    };

    const cash = (line: string, a: StatementAccountInput, inMinor: bigint, outMinor: bigint) => {
        if (inMinor === ZERO && outMinor === ZERO) return;
        const sides = cashSides.get(line) ?? { inMinor: ZERO, outMinor: ZERO };
        cashSides.set(line, { inMinor: sides.inMinor + inMinor, outMinor: sides.outMinor + outMinor });
        book.add(line, a, inMinor - outMinor);
    };

    let result = ZERO;
    let transferInResult = ZERO;
    let transferInEquity = ZERO;
    let priorResult = ZERO;
    let offBalance = ZERO;
    let cashOpening = ZERO;
    let cashClosing = ZERO;
    let openingSum = ZERO;
    let closingSum = ZERO;
    const unmapped: UnmappedBalance[] = [];
    const untransferred: string[] = [];

    for (const { a, p, closing } of placed) {
        openingSum += a.openingMinor;
        closingSum += closing;
        if (p.at === 'OFF_BALANCE') { offBalance += closing; continue; }
        if (p.at === 'UNMAPPED') {
            if (closing !== ZERO || a.openingMinor !== ZERO || a.debitMinor !== ZERO || a.creditMinor !== ZERO) {
                unmapped.push({
                    accountId: a.accountId, code: a.code, label: a.label, statementLine: a.statementLine, why: p.why, openingMinor: a.openingMinor, closingMinor: closing,
                });
            }
        } else if (p.line.statement === 'INCOME_STATEMENT') {
            const earned = -(a.debitMinor - a.creditMinor - a.transferMinor);
            result += earned;
            transferInResult += a.transferMinor;
            book.add(p.line.code, a, p.line.side === 'CREDIT' ? earned : -earned);
            book.add(YEAR_RESULT, a, earned);
            // Income or expense still open from an earlier year belongs to it.
            if (a.openingMinor !== ZERO) {
                priorResult -= a.openingMinor;
                untransferred.push(a.code);
                book.add(PRIOR_RESULT, a, -a.openingMinor);
                opening.add(PRIOR_RESULT, a, -a.openingMinor);
            }
        } else if (p.line.code.startsWith('BS.C.')) {
            const own = p.line.code as EquityColumn;
            const intoResult = own === PRIOR_RESULT || own === YEAR_RESULT;
            // A transfer into any other equity line is a mistake the RESULT check names.
            const transferred = intoResult ? a.transferMinor : ZERO;
            const undone = intoResult ? a.transferUndoneMinor ?? ZERO : ZERO;
            transferInEquity += transferred;
            const line = own === YEAR_RESULT ? PRIOR_RESULT : own;
            book.add(line, a, -(closing - transferred));
            opening.add(line, a, -a.openingMinor);
            const o = overrides.get(a.code);
            const col = equityColumnOf(line, o) === YEAR_RESULT ? PRIOR_RESULT : equityColumnOf(line, o);
            bump('OPENING', col, -a.openingMinor);
            bump('INCREASES', col, a.creditMinor + (transferred < ZERO ? transferred : ZERO) - undone);
            bump('DECREASES', col, -(a.debitMinor - (transferred > ZERO ? transferred : ZERO) - undone));
        } else {
            const signed = p.line.side === 'DEBIT' ? BigInt(1) : BigInt(-1);
            book.add(p.line.code, a, closing * signed);
            opening.add(p.line.code, a, a.openingMinor * signed);
            if (isCashLine(p.line.code)) { cashOpening += a.openingMinor; cashClosing += closing; }
        }
        const mapped = overrides.get(a.code)?.cashFlowLine;
        cash(mapped ?? defaultCashFlowLine(p.at === 'LINE' ? p.line.code : null), a, a.cashReceiptMinor, a.cashPaymentMinor);
        cash(mapped ?? EXCHANGE_LINE, a, a.exchangeReceiptMinor ?? ZERO, a.exchangePaymentMinor ?? ZERO);
    }
    bump('OPENING', PRIOR_RESULT, priorResult);
    bump('RESULT', YEAR_RESULT, result);
    for (const col of EQUITY_COLUMNS) {
        for (const row of ['OPENING', 'RESULT', 'INCREASES', 'DECREASES'] as const) bump('CLOSING', col, equity.get(row)?.get(col) ?? ZERO);
    }

    const cashFlow = [...book.amounts].filter(([c]) => c.startsWith('CF.')).reduce((s, [, v]) => s + v, ZERO);
    book.amounts.set('CF.OPENING', cashOpening);
    const totals = totalsOf(book.amounts);
    const totalOf = (code: string) => totals.get(code) ?? ZERO;
    const equityClosing = [...(equity.get('CLOSING') as Map<EquityColumn, bigint>).values()].reduce((s, v) => s + v, ZERO);

    const checks: StatementCheck[] = [
        { check: 'TRIAL_BALANCE', passes: openingSum === ZERO && closingSum === ZERO, leftMinor: openingSum.toString(), rightMinor: closingSum.toString() },
        check('BALANCE_SHEET', totalOf('BS.ASSETS'), totalOf('BS.FUNDING')),
        check('CASH', cashOpening + cashFlow, cashClosing),
        // What left income and expense arrived in the result, and nowhere else.
        check('RESULT', transferInResult, -transferInEquity),
        check('EQUITY', equityClosing, totalOf('BS.C')),
        { check: 'UNMAPPED', passes: unmapped.length === 0, about: unmapped.map((u) => u.code) },
        { check: 'OFF_BALANCE', passes: offBalance === ZERO, leftMinor: offBalance.toString(), rightMinor: '0' },
        { check: 'OPENING_RESULT', passes: untransferred.length === 0, about: untransferred },
    ];
    for (const list of book.shares.values()) list.sort((x, y) => (x.code < y.code ? -1 : x.code > y.code ? 1 : 0));
    return { leaves: book.amounts, openingLeaves: opening.amounts, shares: book.shares, cashSides, equity, unmapped, checks };
}

/** Whether a code is a leaf a figure may be stated for. */
export function isStatementLeaf(code: string): boolean {
    return statementLineOf(code)?.kind === 'LEAF';
}
