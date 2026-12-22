/**
 * The closing entries the server computes (Inflect Business P18.2): the
 * remeasurement of foreign balances at the closing rate and the year-end
 * transfer of income and expense to the result. Exact, over whole minor
 * units. Pure.
 *
 * @module lib/erp/close/adjustments
 */
import { convertMinor, ERP_MAX_JOURNAL_LINES, ERP_MAX_MINOR } from '@/lib/erp/ledger';

const ZERO = BigInt(0);
const abs = (v: bigint) => (v < ZERO ? -v : v);

export interface AdjustmentLine {
    readonly accountCode: string;
    readonly side: 'DEBIT' | 'CREDIT';
    /** Minor units of the period's currency, as text. */
    readonly amountMinor: string;
    readonly costCenter?: string;
    readonly project?: string;
    readonly department?: string;
}

/** The same lines with their sides swapped: a reversal, or a release. */
export function mirrorLines(lines: readonly AdjustmentLine[]): AdjustmentLine[] {
    return lines.map((l) => ({ ...l, side: l.side === 'DEBIT' ? 'CREDIT' : 'DEBIT' }));
}

export function linesBalance(lines: readonly AdjustmentLine[]): boolean {
    return lines.reduce((sum, l) => sum + (l.side === 'DEBIT' ? BigInt(l.amountMinor) : -BigInt(l.amountMinor)), ZERO) === ZERO;
}

// ─── Foreign balances ─────────────────────────────────────────────────────

export type FxBalanceKind = 'RECEIVABLE' | 'PAYABLE' | 'BANK';

/** What is open in a foreign currency at the month's end; a debit is positive. */
export interface FxBalance {
    readonly balanceKind: FxBalanceKind;
    readonly currency: string;
    readonly foreignMinor: string;
    readonly carryingMinor: string;
}

/** The part of an item's foreign amount still open, given what of its ledger amount is; half away from zero. */
export function openForeignMinor(foreignMinor: bigint, signedMinor: bigint, openMinor: bigint): bigint {
    if (signedMinor === ZERO) return ZERO;
    const product = foreignMinor * openMinor;
    const negative = product < ZERO !== signedMinor < ZERO;
    const size = abs(signedMinor);
    const q = (abs(product) * BigInt(2) + size) / (size * BigInt(2));
    return negative ? -q : q;
}

/** A foreign balance at a rate, on its own side. */
export function atRate(foreignMinor: bigint, rate: string): bigint {
    const value = BigInt(convertMinor(Number(abs(foreignMinor)), rate));
    return foreignMinor < ZERO ? -value : value;
}

/** What remeasuring still changes, per kind and currency, over what was posted in the month already. */
export interface FxDifference {
    readonly balanceKind: FxBalanceKind;
    readonly currency: string;
    readonly differenceMinor: string;
}

export function fxDifferences(
    balances: readonly FxBalance[], rates: Readonly<Record<string, string>>, posted: readonly FxDifference[],
): FxDifference[] {
    const out: FxDifference[] = [];
    const key = (d: { balanceKind: string; currency: string }) => `${d.balanceKind}:${d.currency}`;
    const done = new Map<string, bigint>();
    for (const p of posted) done.set(key(p), (done.get(key(p)) ?? ZERO) + BigInt(p.differenceMinor));
    for (const b of balances) {
        const target = atRate(BigInt(b.foreignMinor), rates[b.currency]) - BigInt(b.carryingMinor);
        out.push({ balanceKind: b.balanceKind, currency: b.currency, differenceMinor: (target - (done.get(key(b)) ?? ZERO)).toString() });
        done.delete(key(b));
    }
    // Remeasured earlier in the month and settled since: what was posted is taken back.
    for (const p of posted) {
        const left = done.get(key(p));
        if (left === undefined || left === ZERO) continue;
        out.push({ balanceKind: p.balanceKind, currency: p.currency, differenceMinor: (-left).toString() });
        done.delete(key(p));
    }
    return out;
}

export interface FxAccounts {
    readonly valuation: Readonly<Partial<Record<FxBalanceKind, string>>>;
    readonly gain: string;
    readonly loss: string;
}

/** Each difference against its valuation account; the control account is never touched. */
export function fxLines(differences: readonly FxDifference[], accounts: FxAccounts): AdjustmentLine[] | { missingValuation: FxBalanceKind } {
    const lines: AdjustmentLine[] = [];
    for (const d of differences) {
        const minor = BigInt(d.differenceMinor);
        if (minor === ZERO) continue;
        const valuation = accounts.valuation[d.balanceKind];
        if (!valuation) return { missingValuation: d.balanceKind };
        const amountMinor = abs(minor).toString();
        if (minor > ZERO) lines.push({ accountCode: valuation, side: 'DEBIT', amountMinor }, { accountCode: accounts.gain, side: 'CREDIT', amountMinor });
        else lines.push({ accountCode: accounts.loss, side: 'DEBIT', amountMinor }, { accountCode: valuation, side: 'CREDIT', amountMinor });
    }
    return lines;
}

// ─── The closing transfer ─────────────────────────────────────────────────

export interface ResultBalance {
    readonly accountCode: string;
    /** Debits less credits to the year's end. */
    readonly netMinor: bigint;
    readonly costCenter?: string;
    readonly project?: string;
    readonly department?: string;
}

export interface TransferPlan {
    readonly lines: AdjustmentLine[];
    /** Balances left for another transfer: one journal holds so many lines and so much money. */
    readonly remaining: number;
}

/**
 * Every income and expense balance brought to zero against the result
 * account. A profit credits the result. What does not fit in one journal is
 * counted and moved by another transfer.
 */
export function closingTransferPlan(balances: readonly ResultBalance[], resultAccountCode: string): TransferPlan {
    const max = BigInt(ERP_MAX_MINOR);
    const open = balances.filter((b) => b.netMinor !== ZERO);
    const lines: AdjustmentLine[] = [];
    let debits = ZERO;
    let credits = ZERO;
    let remaining = 0;
    for (const b of open) {
        const side = b.netMinor > ZERO ? 'CREDIT' as const : 'DEBIT' as const;
        const room = max - (side === 'DEBIT' ? debits : credits);
        const want = abs(b.netMinor);
        const take = want <= room ? want : lines.length === 0 ? room : ZERO;
        if (take === ZERO || lines.length >= ERP_MAX_JOURNAL_LINES - 1) {
            remaining += 1;
            continue;
        }
        if (take < want) remaining += 1;
        if (side === 'DEBIT') debits += take;
        else credits += take;
        lines.push({
            accountCode: b.accountCode, side, amountMinor: take.toString(),
            ...(b.costCenter ? { costCenter: b.costCenter } : {}), ...(b.project ? { project: b.project } : {}), ...(b.department ? { department: b.department } : {}),
        });
    }
    const net = debits - credits;
    if (net !== ZERO) lines.push({ accountCode: resultAccountCode, side: net > ZERO ? 'CREDIT' : 'DEBIT', amountMinor: abs(net).toString() });
    return { lines, remaining };
}
