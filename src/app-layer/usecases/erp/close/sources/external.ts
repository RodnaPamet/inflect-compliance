/**
 * The bank, payroll and stock balances a system outside ERP states (Inflect
 * Business P18.2). A bank account with statements in ERP is read from them
 * (`bank.ts`), and a payroll month with a pay run in ERP from its runs
 * (`payroll.ts`). ERP keeps none of the rest itself yet, so a month that holds
 * a balance or a movement on their control accounts needs the outside
 * figures: prepared by one person, approved by another, equal to the ledger,
 * and with nothing still to be delivered.
 */
import type { PrismaTx } from '@/lib/db-context';
import { blockersOf, closeFigure, closeReading } from '@/lib/erp/close/readings';
import type { CloseBlocker, CloseSourceReading, ErpExternalCloseSourceCode } from '@/lib/erp/close/contract';
import type { CloseScope } from '../scope';

export interface ImportedBalance {
    readonly accountCode: string;
    /** The outside balance at the month's end, a debit positive; minor units as text. */
    readonly balanceMinor: string;
}

export interface ImportedPendingItem {
    readonly pendingCode: string;
    readonly reference: string;
}

/**
 * The stated balances of one source. `readElsewhere` names the accounts ERP
 * reads for itself: nothing stated about them counts, and a statement about
 * them alone is not read at all. `owed` names what the month waits for when it
 * needs a statement although the ledger holds nothing.
 */
export async function readExternalSourceInTx(
    db: PrismaTx, scope: CloseScope, code: ErpExternalCloseSourceCode,
    { readElsewhere = new Set<string>(), owed = null }: { readonly readElsewhere?: ReadonlySet<string>; readonly owed?: string | null } = {},
): Promise<CloseSourceReading> {
    const { tenantId, bookId, periodCode, currency } = scope;
    const accounts = scope.ledger.filter((l) => l.controlKind === code && l.currency === currency && !readElsewhere.has(l.accountCode));
    const counts = <T extends { readonly balancesJson: unknown }>(row: T | null): T | null =>
        row && (row.balancesJson as ImportedBalance[]).some((b) => !readElsewhere.has(b.accountCode)) ? row : null;
    const latest = counts(await db.erpCloseImport.findFirst({
        where: { tenantId, bookId, periodCode, sourceCode: code, importStatus: { in: ['PENDING_REVIEW', 'APPROVED'] } },
        orderBy: { revision: 'desc' }, select: { revision: true, importStatus: true, balancesJson: true },
    }));
    const approved = counts(await db.erpCloseImport.findFirst({
        where: { tenantId, bookId, periodCode, sourceCode: code, importStatus: 'APPROVED' },
        select: { revision: true, balancesJson: true, pendingJson: true, pendingCount: true, contentHash: true },
    }));
    const moved = accounts.some((l) => l.debitMinor !== l.creditMinor || l.monthDebitMinor !== BigInt(0) || l.monthCreditMinor !== BigInt(0));
    const applies = moved || latest !== null || owed !== null;

    const blockers: CloseBlocker[] = [];
    if (latest?.importStatus === 'PENDING_REVIEW') blockers.push({ code: 'IMPORT_NOT_REVIEWED', ref: String(latest.revision) });
    else if (!approved && (moved || owed !== null)) blockers.push(owed === null ? { code: 'IMPORT_MISSING' } : { code: owed });
    if (approved && approved.pendingCount > 0) {
        const pending = approved.pendingJson as unknown as ImportedPendingItem[];
        blockers.push(...blockersOf('ITEM_PENDING', pending.map((p) => `${p.pendingCode} ${p.reference}`), approved.pendingCount));
    }
    const stated = new Map(((approved?.balancesJson ?? []) as unknown as ImportedBalance[])
        .filter((b) => !readElsewhere.has(b.accountCode)).map((b) => [b.accountCode, BigInt(b.balanceMinor)]));
    const booked = new Map(accounts.map((l) => [l.accountCode, l.debitMinor - l.creditMinor]));
    const figures = [...new Set([...booked.keys(), ...stated.keys()])].sort()
        .map((accountCode) => closeFigure('ACCOUNT_BALANCE', currency, booked.get(accountCode) ?? BigInt(0), stated.get(accountCode) ?? BigInt(0), accountCode));
    // Payroll nobody stated is missing, not zero: there is nothing to set the ledger's balance beside.
    const compared = applies && (owed === null || approved !== null);
    return closeReading(code, applies, compared ? figures : [], blockers, {
        approved: approved ? [approved.revision, approved.contentHash] : null, latest: latest ? [latest.revision, latest.importStatus] : null,
        totals: accounts.map((l) => [l.accountCode, l.debitMinor.toString(), l.creditMinor.toString()]),
    });
}
