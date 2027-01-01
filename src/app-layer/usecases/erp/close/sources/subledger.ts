/**
 * Receivables and payables beside the ledger at a month's end (Inflect
 * Business P18.2). The open items' amounts per control account add up to the
 * account's balance, as `getErpSubledgerReconciliation` compares them;
 * matching an invoice with its payment moves neither side.
 */
import type { PrismaTx } from '@/lib/db-context';
import { closeFigure, closeReading } from '@/lib/erp/close/readings';
import type { CloseSourceReading } from '@/lib/erp/close/contract';
import type { CloseScope } from '../scope';

const ACCOUNTS_MAX = 2000;

export async function readSubledgerInTx(db: PrismaTx, scope: CloseScope, side: 'RECEIVABLE' | 'PAYABLE'): Promise<CloseSourceReading> {
    const { tenantId, bookId } = scope;
    const accounts = await db.erpAccount.findMany({
        where: { tenantId, bookId, controlKind: side }, select: { id: true, code: true }, orderBy: { code: 'asc' }, take: ACCOUNTS_MAX,
    });
    const items = await db.erpOpenItem.groupBy({
        by: ['accountId', 'currency'],
        where: { tenantId, bookId, accountId: { in: accounts.map((a) => a.id) }, entryDate: { lte: scope.endsOn }, journal: { bookId, status: 'POSTED' } },
        _sum: { signedMinor: true }, _count: { _all: true }, orderBy: [{ currency: 'asc' }, { accountId: 'asc' }],
    });
    const code = side === 'RECEIVABLE' ? 'RECEIVABLES' : 'PAYABLES';
    const subledger = new Map(items.map((i) => [`${i.currency}:${i.accountId}`, { net: BigInt(i._sum.signedMinor ?? 0), count: i._count._all }]));
    const ledger = new Map(scope.ledger.filter((l) => l.controlKind === side).map((l) => [`${l.currency}:${l.accountId}`, l]));
    const codeOf = new Map(accounts.map((a) => [a.id, a.code]));
    const figures = [...new Set([...ledger.keys(), ...subledger.keys()])].map((key) => {
        const [currency, accountId] = key.split(':');
        const l = ledger.get(key);
        return closeFigure('ACCOUNT_BALANCE', currency, l ? l.debitMinor - l.creditMinor : BigInt(0), subledger.get(key)?.net ?? BigInt(0), codeOf.get(accountId) ?? '');
    }).sort((a, b) => (`${a.currency}:${a.accountCode}` < `${b.currency}:${b.accountCode}` ? -1 : 1));
    const facts = {
        items: items.map((i) => [i.currency, codeOf.get(i.accountId) ?? '', i._count._all]),
        totals: [...ledger.values()].map((l) => [l.currency, l.accountCode, l.debitMinor.toString(), l.creditMinor.toString()]),
    };
    return closeReading(code, figures.length > 0, figures, [], facts);
}
