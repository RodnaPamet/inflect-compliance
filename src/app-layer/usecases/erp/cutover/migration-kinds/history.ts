/**
 * The kinds of a migration pack that write no accounting record: the former
 * journal, which is kept in the pack as it was, and the bank cutoffs, which are
 * compared with the bank accounts and statements ERP already holds.
 */
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { dateAsDay, dayAsDate } from '@/lib/erp/books';
import { sourceMinor, type BankCutoffContent } from '@/lib/erp/cutover/migration';
import { bankIdentifierHash } from '../../bank-accounts';
import { assertErpBankPerson } from '../../policy';
import { heldFor, loadedAs, toEuroFrom, type KindLoader, type StagedRow } from '../migration-support';

/** A former entry is evidence of the opening, not a journal of these books: nothing is posted. */
export const loadHistory: KindLoader<'JOURNAL_LINES'> = async (_ctx, chunk) => chunk.rows.map((r) => loadedAs(r, null, null));

/** An account kept in lev is a euro account since 2026, so its cutoff is read in euro. */
export const cutoffCurrency = (c: BankCutoffContent): string => (c.currency === 'BGN' ? 'EUR' : c.currency);
export const cutoffMinor = (c: BankCutoffContent): bigint => toEuroFrom(c.currency)(sourceMinor(c.statementBalance) ?? BigInt(0));

export interface CutoffStanding { readonly bankAccountId: string | null; readonly code: string | null; readonly firstOpening: bigint | null }

/** Each cutoff against ERP's own bank account and the first statement after it. */
export async function readCutoffsInTx(db: PrismaTx, ctx: RequestContext, bookId: string, rows: ReadonlyArray<StagedRow<'BANK_CUTOFFS'>>): Promise<Map<string, CutoffStanding>> {
    const hashes = new Map(rows.map((r) => [r.id, bankIdentifierHash(r.content.identifier)]));
    const accounts = await db.erpBankAccount.findMany({
        where: { tenantId: ctx.tenantId, bookId, bankIdentifierHash: { in: [...hashes.values()] } },
        select: { id: true, bankIdentifierHash: true, currency: true, ledgerAccountId: true, accountStatus: true }, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], take: 2_000,
    });
    const ledger = await db.erpAccount.findMany({ where: { tenantId: ctx.tenantId, bookId, id: { in: accounts.map((a) => a.ledgerAccountId) } }, select: { id: true, code: true }, take: 2_000 });
    const codeOf = new Map(ledger.map((a) => [a.id, a.code]));
    const earliest = rows.map((r) => r.content.statementDay).sort()[0];
    const statements = accounts.length === 0 ? [] : await db.erpBankStatement.findMany({
        where: { tenantId: ctx.tenantId, bankAccountId: { in: accounts.map((a) => a.id) }, periodTo: { gt: dayAsDate(earliest) } },
        select: { bankAccountId: true, periodFrom: true, openingMinor: true }, orderBy: [{ periodFrom: 'asc' }, { createdAt: 'asc' }], distinct: ['bankAccountId', 'periodFrom'], take: 5_000,
    });
    return new Map(rows.map((r): [string, CutoffStanding] => {
        const c = r.content;
        const mine = accounts.filter((a) => a.bankIdentifierHash === hashes.get(r.id) && a.currency === cutoffCurrency(c));
        const account = mine.find((a) => a.accountStatus === 'ACTIVE') ?? mine[0];
        if (!account) return [r.id, { bankAccountId: null, code: 'ERP_MIGRATION_BANK_ACCOUNT_MISSING', firstOpening: null }];
        const first = statements.find((s) => s.bankAccountId === account.id && dateAsDay(s.periodFrom) > c.statementDay);
        const firstOpening = first ? BigInt(first.openingMinor) : null;
        const code = codeOf.get(account.ledgerAccountId) !== c.accountCode ? 'ERP_MIGRATION_BANK_LEDGER_DIFFERS'
            : firstOpening !== null && firstOpening !== cutoffMinor(c) ? 'ERP_MIGRATION_BANK_STATEMENT_DIFFERS' : null;
        return [r.id, { bankAccountId: account.id, code, firstOpening }];
    }));
}

export const loadBankCutoffs: KindLoader<'BANK_CUTOFFS'> = async (ctx, chunk) => {
    await assertErpBankPerson(ctx, 'accounting_manage', 'ErpMigrationPack', chunk.pack.id);
    const standing = await runInTenantContext(ctx, (db) => readCutoffsInTx(db, ctx, chunk.pack.bookId, chunk.rows));
    return chunk.rows.map((r) => {
        const s = standing.get(r.id);
        return s?.bankAccountId && s.code === null ? loadedAs(r, 'ErpBankAccount', s.bankAccountId) : heldFor(r, s?.code ?? 'ERP_MIGRATION_BANK_ACCOUNT_MISSING');
    });
};
