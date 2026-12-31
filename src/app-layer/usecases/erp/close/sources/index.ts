/** Every source of a month's close, read now, in the order they are worked through (Inflect Business P18.2). */
import type { PrismaTx } from '@/lib/db-context';
import { ERP_CLOSE_SOURCES, type CloseSourceReading, type ErpCloseSourceCode } from '@/lib/erp/close/contract';
import { readFixedAssetsCloseSourceInTx } from '../../assets/close-source';
import type { CloseScope } from '../scope';
import { readBankInTx } from './bank';
import { readExternalSourceInTx } from './external';
import { readInventoryInTx } from './inventory';
import { readPayrollSourceInTx } from './payroll';
import { readSubledgerInTx } from './subledger';
import { readTrialBalance } from './trial-balance';
import { readUnpostedInTx } from './unposted';
import { readVatInTx } from './vat';

export async function readCloseSourceInTx(db: PrismaTx, scope: CloseScope, code: ErpCloseSourceCode): Promise<CloseSourceReading> {
    switch (code) {
        case 'UNPOSTED': return readUnpostedInTx(db, scope);
        case 'RECEIVABLES': return readSubledgerInTx(db, scope, 'RECEIVABLE');
        case 'PAYABLES': return readSubledgerInTx(db, scope, 'PAYABLE');
        case 'VAT': return readVatInTx(db, scope);
        case 'FIXED_ASSETS': return readFixedAssetsCloseSourceInTx(db, scope.tenantId, scope.bookId, scope.periodCode);
        case 'BANK': return readBankInTx(db, scope);
        case 'INVENTORY': return readInventoryInTx(db, scope);
        case 'PAYROLL': return readPayrollSourceInTx(db, scope);
        case 'TRIAL_BALANCE': return readTrialBalance(scope);
    }
}

export async function readCloseSourcesInTx(db: PrismaTx, scope: CloseScope): Promise<CloseSourceReading[]> {
    const readings: CloseSourceReading[] = [];
    for (const code of ERP_CLOSE_SOURCES) readings.push(await readCloseSourceInTx(db, scope, code)); // guardrail-allow: n+1 — the nine sources of one month, each a bounded read.
    return readings;
}
