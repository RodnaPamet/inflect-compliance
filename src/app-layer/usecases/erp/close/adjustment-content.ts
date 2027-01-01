/**
 * What a closing entry holds (Inflect Business P18.2): the lines a person
 * wrote, or the ones the server computes from the books for a remeasurement
 * and for the year-end transfer. The computed ones are computed again before
 * they are posted, so an entry never posts figures that moved.
 */
import type { PrismaTx } from '@/lib/db-context';
import { badRequest, ConflictError } from '@/lib/errors/types';
import { dateAsDay, nextPeriodCode, periodBounds } from '@/lib/erp/books';
import {
    closingTransferPlan, fxDifferences, fxLines, linesBalance, type AdjustmentLine, type FxAccounts, type FxBalance, type FxDifference, type ResultBalance,
} from '@/lib/erp/close/adjustments';
import { ERP_REVERSING_ADJUSTMENT_KINDS, type ErpCloseAdjustmentKind } from '@/lib/erp/close/codes';
import { ERP_MAX_JOURNAL_LINES, isRateText, normaliseAccountCode, parseAmountMinor } from '@/lib/erp/ledger';
import { postedRemeasurementsInTx, readForeignBalancesInTx } from './foreign-balances';
import { isResultAccount, readCloseScopeInTx, type CloseScope } from './scope';
import { cleanDay } from './support';

/** Balances by account and dimensions read for one transfer. */
const TRANSFER_BALANCES_MAX = 5000;

export interface AdjustmentLineInput {
    accountCode: string;
    side: 'DEBIT' | 'CREDIT';
    /** Decimal text in the month's currency. */
    amount: string;
    costCenter?: string;
    project?: string;
    department?: string;
}

/** What a person states for a remeasurement: the closing rates and the accounts it posts to. */
export interface RemeasurementInput {
    rates: ReadonlyArray<{ currency: string; rate: string }>;
    valuation: { receivable?: string; payable?: string; bank?: string };
    gain: string;
    loss: string;
}

export interface AdjustmentInput {
    adjustmentKind: ErpCloseAdjustmentKind;
    lines?: readonly AdjustmentLineInput[];
    reversesOn?: string;
    remeasurement?: RemeasurementInput;
    resultAccountCode?: string;
}

export interface AdjustmentContent {
    readonly lines: readonly AdjustmentLine[];
    readonly remeasurement?: {
        readonly rates: Readonly<Record<string, string>>;
        readonly accounts: FxAccounts;
        readonly balances: readonly FxBalance[];
        readonly differences: readonly FxDifference[];
    };
    readonly transfer?: { readonly resultAccountCode: string; readonly remaining: number };
}

function accountCode(raw: unknown, field: string): string {
    const code = normaliseAccountCode(raw);
    if (!code) throw badRequest('Name an account by its code.', { reason: 'ERP_FIELD_INVALID', field });
    return code;
}

/** Every named account is an ordinary posting account of the book; control accounts belong to their own subledgers. */
async function readAccountsInTx(db: PrismaTx, scope: Pick<CloseScope, 'tenantId' | 'bookId'>, codes: readonly string[]): Promise<Map<string, string | null>> {
    const wanted = [...new Set(codes)];
    const rows = await db.erpAccount.findMany({
        where: { tenantId: scope.tenantId, bookId: scope.bookId, code: { in: wanted }, kind: 'POSTING' }, select: { code: true, controlKind: true, statementLine: true },
        take: ERP_MAX_JOURNAL_LINES,
    });
    const found = new Map(rows.map((r) => [r.code, r]));
    const missing = wanted.filter((c) => !found.has(c));
    if (missing.length > 0) throw badRequest('These accounts are not posting accounts of this book.', { reason: 'ERP_CLOSE_ACCOUNT_UNKNOWN', accountCodes: missing.slice(0, 20) });
    const control = rows.filter((r) => r.controlKind !== 'NONE').map((r) => r.code);
    if (control.length > 0) {
        throw badRequest('A closing entry never posts to a control account.', { reason: 'ERP_CLOSE_ACCOUNT_CONTROL', accountCodes: control.slice(0, 20) });
    }
    return new Map(rows.map((r) => [r.code, r.statementLine]));
}

async function writtenContent(db: PrismaTx, scope: CloseScope, lines: readonly AdjustmentLineInput[] | undefined): Promise<AdjustmentContent> {
    if (!lines || lines.length < 2 || lines.length > ERP_MAX_JOURNAL_LINES) throw badRequest('An entry has between 2 and 200 lines.', { reason: 'ERP_FIELD_INVALID', field: 'lines' });
    const clean = lines.map((l): AdjustmentLine => {
        const minor = parseAmountMinor(l.amount);
        if (minor === null) throw badRequest('Write each amount as a positive number with up to two decimals.', { reason: 'ERP_AMOUNT_INVALID', field: 'amount' });
        return {
            accountCode: accountCode(l.accountCode, 'accountCode'), side: l.side, amountMinor: String(minor),
            ...(l.costCenter ? { costCenter: l.costCenter } : {}), ...(l.project ? { project: l.project } : {}), ...(l.department ? { department: l.department } : {}),
        };
    });
    if (!linesBalance(clean)) throw badRequest('The debits and credits of the entry are not equal.', { reason: 'ERP_CLOSE_ADJUSTMENT_UNBALANCED' });
    await readAccountsInTx(db, scope, clean.map((l) => l.accountCode));
    return { lines: clean };
}

async function remeasurementContent(db: PrismaTx, scope: CloseScope, rates: Readonly<Record<string, string>>, accounts: FxAccounts): Promise<AdjustmentContent> {
    const lines = await readAccountsInTx(db, scope, [accounts.gain, accounts.loss, ...Object.values(accounts.valuation)]);
    if (!isResultAccount(lines.get(accounts.gain) ?? null) || !isResultAccount(lines.get(accounts.loss) ?? null)
        || Object.values(accounts.valuation).some((code) => !lines.get(code)?.startsWith('BS.'))) {
        throw badRequest('Exchange differences go to income or expense accounts, against balance sheet accounts.', { reason: 'ERP_CLOSE_ACCOUNT_LINE' });
    }
    const balances = await readForeignBalancesInTx(db, scope);
    const missing = [...new Set(balances.map((b) => b.currency))].filter((c) => !rates[c]);
    if (missing.length > 0) throw badRequest('State the closing rate of every currency that is open.', { reason: 'ERP_CLOSE_RATE_MISSING', currencies: missing });
    const posted = (await postedRemeasurementsInTx(db, scope)).flatMap((p) => p.differences);
    const differences = fxDifferences(balances, rates, posted);
    const entry = fxLines(differences, accounts);
    if (!Array.isArray(entry)) {
        throw badRequest('Name the account that carries the exchange differences of these balances.', { reason: 'ERP_CLOSE_VALUATION_MISSING', balanceKind: (entry as { missingValuation: string }).missingValuation });
    }
    return { lines: entry, remeasurement: { rates, accounts, balances, differences } };
}

async function transferContent(db: PrismaTx, scope: CloseScope, resultAccountCode: string): Promise<AdjustmentContent> {
    const line = (await readAccountsInTx(db, scope, [resultAccountCode])).get(resultAccountCode);
    if (!line?.startsWith('BS.')) throw badRequest('The result goes to a balance sheet account.', { reason: 'ERP_CLOSE_RESULT_ACCOUNT', accountCode: resultAccountCode });
    const balances = await resultBalancesInTx(db, scope);
    const plan = closingTransferPlan(balances, resultAccountCode);
    if (plan.lines.length === 0) throw new ConflictError('Income and expense are already transferred to the result.', { reason: 'ERP_CLOSE_NOTHING_TO_TRANSFER' });
    return { lines: plan.lines, transfer: { resultAccountCode, remaining: plan.remaining } };
}

/** Income and expense at the year's end, by account, and by dimension where the account asks for one. */
async function resultBalancesInTx(db: PrismaTx, scope: CloseScope): Promise<ResultBalance[]> {
    const open = scope.ledger.filter((l) => l.currency === scope.currency && isResultAccount(l.statementLine));
    const accounts = new Map((await db.erpAccount.findMany({
        where: { tenantId: scope.tenantId, bookId: scope.bookId, id: { in: open.map((l) => l.accountId) } }, select: { id: true, code: true, requiredDimensions: true },
        take: TRANSFER_BALANCES_MAX,
    })).map((a) => [a.id, a]));
    const out: ResultBalance[] = open.filter((l) => accounts.get(l.accountId)?.requiredDimensions.length === 0)
        .map((l) => ({ accountCode: l.accountCode, netMinor: l.debitMinor - l.creditMinor }));
    const split = open.filter((l) => (accounts.get(l.accountId)?.requiredDimensions.length ?? 0) > 0).map((l) => l.accountId);
    if (split.length > 0) {
        const groups = await db.erpJournalLine.groupBy({
            by: ['accountId', 'costCenterId', 'projectId', 'departmentId'],
            where: {
                tenantId: scope.tenantId, bookId: scope.bookId, accountId: { in: split },
                journal: { bookId: scope.bookId, status: 'POSTED', currency: scope.currency, entryDate: { lte: scope.endsOn } },
            },
            _sum: { debitMinor: true, creditMinor: true }, orderBy: { accountId: 'asc' }, take: TRANSFER_BALANCES_MAX + 1,
        });
        if (groups.length > TRANSFER_BALANCES_MAX) {
            throw new ConflictError('Income and expense are split over more dimension values than one transfer reads.', { reason: 'ERP_CLOSE_TOO_LARGE', max: TRANSFER_BALANCES_MAX });
        }
        const ids = [...new Set(groups.flatMap((g) => [g.costCenterId, g.projectId, g.departmentId]).filter((v): v is string => v !== null))];
        const values = new Map((await db.erpDimensionValue.findMany({ where: { tenantId: scope.tenantId, id: { in: ids } }, select: { id: true, code: true, active: true }, take: ids.length + 1 })).map((v) => [v.id, v]));
        // Refused here and not at the approval: the ledger takes no line without a required value, nor on one switched off.
        const lacking: string[] = [], retired: string[] = [];
        for (const g of groups) {
            const netMinor = BigInt(g._sum.debitMinor ?? 0) - BigInt(g._sum.creditMinor ?? 0);
            if (netMinor === BigInt(0)) continue;
            const accountCode = accounts.get(g.accountId)?.code ?? '';
            const named = { COST_CENTER: g.costCenterId, PROJECT: g.projectId, DEPARTMENT: g.departmentId };
            if (accounts.get(g.accountId)?.requiredDimensions.some((d) => named[d] === null)) lacking.push(accountCode);
            const [costCenter, project, department] = [g.costCenterId, g.projectId, g.departmentId].map((id) => {
                const value = id ? values.get(id) : undefined;
                if (value && !value.active) retired.push(`${accountCode} ${value.code}`);
                return value?.code;
            });
            out.push({
                accountCode, netMinor,
                ...(costCenter ? { costCenter } : {}), ...(project ? { project } : {}), ...(department ? { department } : {}),
            });
        }
        if (lacking.length > 0) {
            throw new ConflictError('These accounts ask for a dimension that some of their entries do not name. Lift the requirement until the transfer is posted.', { reason: 'ERP_CLOSE_TRANSFER_DIMENSION_MISSING', accountCodes: [...new Set(lacking)].slice(0, 20) });
        }
        if (retired.length > 0) {
            throw new ConflictError('These accounts hold amounts on dimension values that are switched off. Switch them on until the transfer is posted.', { reason: 'ERP_CLOSE_TRANSFER_DIMENSION_OFF', accountCodes: [...new Set(retired)].slice(0, 20) });
        }
    }
    const place = (b: ResultBalance) => `${b.accountCode}:${b.costCenter ?? ''}:${b.project ?? ''}:${b.department ?? ''}`;
    return out.sort((a, b) => (place(a) < place(b) ? -1 : 1));
}

/** The day the entry is taken back, or null when it stays. */
function reversalDay(scope: CloseScope, input: AdjustmentInput, content: AdjustmentContent): string | null {
    const next = periodBounds(nextPeriodCode(scope.periodCode));
    let day: string | null = null;
    if (input.adjustmentKind === 'FX_REMEASUREMENT') {
        day = content.lines.length > 0 ? next.startsOn : null;
    } else if ((ERP_REVERSING_ADJUSTMENT_KINDS as readonly string[]).includes(input.adjustmentKind)) {
        day = cleanDay(input.reversesOn, 'reversesOn');
        if (day <= dateAsDay(scope.endsOn)) throw badRequest('The entry is taken back on a day after the month ends.', { reason: 'ERP_CLOSE_REVERSAL_DAY' });
    } else if (input.reversesOn !== undefined) {
        throw badRequest('Only an accrual or a prepayment names the day it is taken back.', { reason: 'ERP_CLOSE_REVERSAL_DAY' });
    }
    if (day !== null && periodBounds(day.slice(0, 7)).currency !== scope.currency) {
        throw new ConflictError('The entry would be taken back in a month kept in another currency.', { reason: 'ERP_CLOSE_REVERSAL_CURRENCY' });
    }
    return day;
}

/** Build and check an entry from what a person asked for. */
export async function buildAdjustmentInTx(db: PrismaTx, scope: CloseScope, input: AdjustmentInput): Promise<{ content: AdjustmentContent; reversesOn: string | null }> {
    let content: AdjustmentContent;
    if (input.adjustmentKind === 'FX_REMEASUREMENT') {
        const r = input.remeasurement;
        if (!r) throw badRequest('State the closing rates and the accounts of the differences.', { reason: 'ERP_FIELD_INVALID', field: 'remeasurement' });
        const rates: Record<string, string> = {};
        for (const { currency, rate } of [...r.rates].sort((a, b) => (a.currency < b.currency ? -1 : 1))) {
            if (!isRateText(rate) || rates[currency]) throw badRequest('State each currency once, with a rate of up to nine decimals.', { reason: 'ERP_CLOSE_RATE_INVALID', currency });
            rates[currency] = rate;
        }
        content = await remeasurementContent(db, scope, rates, {
            valuation: {
                ...(r.valuation.receivable ? { RECEIVABLE: accountCode(r.valuation.receivable, 'receivable') } : {}),
                ...(r.valuation.payable ? { PAYABLE: accountCode(r.valuation.payable, 'payable') } : {}),
                ...(r.valuation.bank ? { BANK: accountCode(r.valuation.bank, 'bank') } : {}),
            },
            gain: accountCode(r.gain, 'gain'), loss: accountCode(r.loss, 'loss'),
        });
    } else if (input.adjustmentKind === 'CLOSING_TRANSFER') {
        if (!scope.periodCode.endsWith('-12')) throw badRequest('Income and expense are transferred to the result in December.', { reason: 'ERP_CLOSE_NOT_YEAR_END' });
        content = await transferContent(db, scope, accountCode(input.resultAccountCode, 'resultAccountCode'));
    } else {
        content = await writtenContent(db, scope, input.lines);
    }
    return { content, reversesOn: reversalDay(scope, input, content) };
}

/** The computed kinds again from the books as they are now; a written entry is what it is. */
export async function recomputeAdjustmentInTx(
    db: PrismaTx, row: { tenantId: string; bookId: string; periodCode: string }, content: AdjustmentContent,
): Promise<AdjustmentContent> {
    if (!content.remeasurement && !content.transfer) return content;
    const scope = await readCloseScopeInTx(db, row.tenantId, row.bookId, row.periodCode);
    return content.remeasurement
        ? remeasurementContent(db, scope, content.remeasurement.rates, content.remeasurement.accounts)
        : transferContent(db, scope, (content.transfer as { resultAccountCode: string }).resultAccountCode);
}
