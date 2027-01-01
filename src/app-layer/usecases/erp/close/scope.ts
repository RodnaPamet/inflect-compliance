/**
 * What every part of a month's close reads from (Inflect Business P18.2): the
 * month and the ledger's totals per account to its last day. Read once per
 * command, under the book's lock when something is decided on it.
 */
import type { Prisma } from '@prisma/client';
import type { PrismaTx } from '@/lib/db-context';
import { ConflictError, notFound } from '@/lib/errors/types';
import { dateAsDay } from '@/lib/erp/books';
import { ERP_CLOSE_SOURCE_SYSTEM, ERP_CLOSING_TRANSFER_DOCUMENT } from '@/lib/erp/close/contract';
import type { ErpControlKindValue } from '@/lib/erp/ledger';

/** More accounts than a chart holds. */
const ACCOUNTS_MAX = 2000;

const ZERO = BigInt(0);

export interface LedgerBalance {
    readonly accountId: string;
    readonly accountCode: string;
    readonly controlKind: ErpControlKindValue;
    readonly statementLine: string | null;
    readonly currency: string;
    /** Posted totals to the month's last day. */
    readonly debitMinor: bigint;
    readonly creditMinor: bigint;
    /** Posted totals within the month. */
    readonly monthDebitMinor: bigint;
    readonly monthCreditMinor: bigint;
}

export interface CloseScope {
    readonly tenantId: string;
    readonly bookId: string;
    readonly periodId: string;
    readonly periodCode: string;
    readonly startsOn: Date;
    readonly endsOn: Date;
    readonly endDay: string;
    readonly currency: string;
    readonly ledger: readonly LedgerBalance[];
}

interface Totals {
    debit: bigint;
    credit: bigint;
}

async function totalsByAccount(db: PrismaTx, tenantId: string, bookId: string, journal: Prisma.ErpJournalWhereInput): Promise<Map<string, Totals>> {
    const groups = await db.erpJournalLine.groupBy({
        by: ['accountId'],
        // The journals of the book and not of the workspace: a database that has not counted these tables yet walks through all it is given.
        where: { tenantId, bookId, journal: { bookId, status: 'POSTED', ...journal } },
        _sum: { debitMinor: true, creditMinor: true },
        orderBy: { accountId: 'asc' },
        take: ACCOUNTS_MAX + 1,
    });
    if (groups.length > ACCOUNTS_MAX) {
        throw new ConflictError('This book has postings on more accounts than one close reads.', { reason: 'ERP_CLOSE_TOO_LARGE', max: ACCOUNTS_MAX });
    }
    return new Map(groups.map((g) => [g.accountId, { debit: BigInt(g._sum.debitMinor ?? 0), credit: BigInt(g._sum.creditMinor ?? 0) }]));
}

/** The month and its ledger, or a 404 when the book has no such month. */
export async function readCloseScopeInTx(db: PrismaTx, tenantId: string, bookId: string, periodCode: string): Promise<CloseScope> {
    const period = await db.erpFiscalPeriod.findFirst({
        where: { tenantId, bookId, periodCode }, select: { id: true, startsOn: true, endsOn: true, currency: true },
    });
    if (!period) throw notFound('Period not found.');
    const currencies = (await db.erpJournal.groupBy({
        by: ['currency'], where: { tenantId, bookId, status: 'POSTED', entryDate: { lte: period.endsOn } }, orderBy: { currency: 'asc' },
    })).map((g) => g.currency);
    const rows: Array<{ accountId: string; currency: string; total: Totals; month: Totals }> = [];
    for (const currency of currencies) { // guardrail-allow: n+1 — two grouped sums per currency the book was ever kept in (at most BGN and EUR).
        const total = await totalsByAccount(db, tenantId, bookId, { currency, entryDate: { lte: period.endsOn } });
        const month = await totalsByAccount(db, tenantId, bookId, { currency, entryDate: { gte: period.startsOn, lte: period.endsOn } });
        for (const [accountId, t] of total) rows.push({ accountId, currency, total: t, month: month.get(accountId) ?? { debit: ZERO, credit: ZERO } });
    }
    const accounts = new Map((await db.erpAccount.findMany({
        where: { tenantId, bookId, id: { in: [...new Set(rows.map((r) => r.accountId))] } },
        select: { id: true, code: true, controlKind: true, statementLine: true }, take: ACCOUNTS_MAX,
    })).map((a) => [a.id, a]));
    const ledger = rows.map((r) => {
        const account = accounts.get(r.accountId);
        return {
            accountId: r.accountId, accountCode: account?.code ?? '', controlKind: account?.controlKind ?? 'NONE', statementLine: account?.statementLine ?? null,
            currency: r.currency, debitMinor: r.total.debit, creditMinor: r.total.credit, monthDebitMinor: r.month.debit, monthCreditMinor: r.month.credit,
        };
    }).sort((a, b) => (a.currency === b.currency ? (a.accountCode < b.accountCode ? -1 : 1) : a.currency < b.currency ? -1 : 1));
    return {
        tenantId, bookId, periodId: period.id, periodCode, startsOn: period.startsOn, endsOn: period.endsOn, endDay: dateAsDay(period.endsOn),
        currency: period.currency, ledger,
    };
}

/** An account of the statement of profit and loss. */
export function isResultAccount(statementLine: string | null): boolean {
    return statementLine?.startsWith('PL.') === true;
}

/**
 * The year's income less expense to the month's end, a profit positive,
 * leaving out corporate tax, the closing transfer and their reversals. Every earlier year was
 * transferred to its result, so what remains is this year's.
 */
export async function resultBeforeTaxInTx(db: PrismaTx, scope: CloseScope): Promise<bigint> {
    const ids = new Set(scope.ledger.filter((l) => l.currency === scope.currency && isResultAccount(l.statementLine)).map((l) => l.accountId));
    const all = scope.ledger.filter((l) => l.currency === scope.currency && ids.has(l.accountId)).reduce((sum, l) => sum + l.creditMinor - l.debitMinor, ZERO);
    const source = { is: { sourceSystem: ERP_CLOSE_SOURCE_SYSTEM, documentType: { in: ['CORPORATE_TAX', ERP_CLOSING_TRANSFER_DOCUMENT] } } };
    const apart = await totalsByAccount(db, scope.tenantId, scope.bookId, {
        currency: scope.currency, entryDate: { gte: new Date(Date.UTC(Number(scope.periodCode.slice(0, 4)), 0, 1)), lte: scope.endsOn },
        // Either one taken back by hand leaves both sides out, not only the first.
        OR: [{ source }, { reverses: { is: { source } } }],
    });
    let left = ZERO;
    for (const [accountId, t] of apart) if (ids.has(accountId)) left += t.credit - t.debit;
    return all - left;
}
