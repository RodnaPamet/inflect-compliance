/**
 * The ledger's own proof (Inflect Business P18.2): debits equal credits in
 * each currency. Its watermark covers every account's totals, so any posting
 * into the month, or into one before it, makes its signature stale.
 */
import { closeFigure, closeReading } from '@/lib/erp/close/readings';
import type { CloseSourceReading } from '@/lib/erp/close/contract';
import type { CloseScope } from '../scope';

export function readTrialBalance(scope: CloseScope): CloseSourceReading {
    const currencies = [...new Set([scope.currency, ...scope.ledger.map((l) => l.currency)])].sort();
    const figures = currencies.map((currency) => {
        const rows = scope.ledger.filter((l) => l.currency === currency);
        return closeFigure('DEBITS_AND_CREDITS', currency, rows.reduce((s, l) => s + l.debitMinor, BigInt(0)), rows.reduce((s, l) => s + l.creditMinor, BigInt(0)));
    });
    return closeReading('TRIAL_BALANCE', true, figures, [], scope.ledger.map((l) => [l.currency, l.accountCode, l.debitMinor.toString(), l.creditMinor.toString()]));
}
