/**
 * The bank, payroll and stock balances a system outside ERP states (Inflect
 * Business P18.2). ERP does not keep these itself yet, so a month that holds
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

export async function readExternalSourceInTx(db: PrismaTx, scope: CloseScope, code: ErpExternalCloseSourceCode): Promise<CloseSourceReading> {
    const { tenantId, bookId, periodCode, currency } = scope;
    const accounts = scope.ledger.filter((l) => l.controlKind === code && l.currency === currency);
    const latest = await db.erpCloseImport.findFirst({
        where: { tenantId, bookId, periodCode, sourceCode: code, importStatus: { in: ['PENDING_REVIEW', 'APPROVED'] } },
        orderBy: { revision: 'desc' }, select: { revision: true, importStatus: true },
    });
    const approved = await db.erpCloseImport.findFirst({
        where: { tenantId, bookId, periodCode, sourceCode: code, importStatus: 'APPROVED' },
        select: { revision: true, balancesJson: true, pendingJson: true, pendingCount: true, contentHash: true },
    });
    const moved = accounts.some((l) => l.debitMinor !== l.creditMinor || l.monthDebitMinor !== BigInt(0) || l.monthCreditMinor !== BigInt(0));
    const applies = moved || latest !== null;

    const blockers: CloseBlocker[] = [];
    if (latest?.importStatus === 'PENDING_REVIEW') blockers.push({ code: 'IMPORT_NOT_REVIEWED', ref: String(latest.revision) });
    else if (!approved && moved) blockers.push({ code: 'IMPORT_MISSING' });
    if (approved && approved.pendingCount > 0) {
        const pending = approved.pendingJson as unknown as ImportedPendingItem[];
        blockers.push(...blockersOf('ITEM_PENDING', pending.map((p) => `${p.pendingCode} ${p.reference}`), approved.pendingCount));
    }
    const stated = new Map(((approved?.balancesJson ?? []) as unknown as ImportedBalance[]).map((b) => [b.accountCode, BigInt(b.balanceMinor)]));
    const booked = new Map(accounts.map((l) => [l.accountCode, l.debitMinor - l.creditMinor]));
    const figures = [...new Set([...booked.keys(), ...stated.keys()])].sort()
        .map((accountCode) => closeFigure('ACCOUNT_BALANCE', currency, booked.get(accountCode) ?? BigInt(0), stated.get(accountCode) ?? BigInt(0), accountCode));
    return closeReading(code, applies, applies ? figures : [], blockers, {
        approved: approved ? [approved.revision, approved.contentHash] : null, latest: latest ? [latest.revision, latest.importStatus] : null,
        totals: accounts.map((l) => [l.accountCode, l.debitMinor.toString(), l.creditMinor.toString()]),
    });
}
