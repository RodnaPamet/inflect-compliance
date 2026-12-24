/**
 * What an issued sales document or an approved supplier bill puts in the
 * general ledger (Inflect Business P16.3). Pure: the usecase reads the
 * document and the accounts, this plans the journals, and P15's posting
 * service writes them.
 *
 * A sales invoice or debit note bills on its tax point: the receivable is
 * debited with the gross, output tax is credited with the VAT. Its revenue is
 * credited on the same day when it is recognised then (immediate
 * recognition). When recognition falls on another day the two are separated:
 *
 * - earned BEFORE it is billed (accrued, unbilled): on the recognition day the
 *   accrual account is debited and revenue credited; on billing the accrual
 *   is cleared instead of revenue;
 * - earned AFTER it is billed (deferred): billing credits the deferral account
 *   instead of revenue, and on the recognition day the deferral is debited and
 *   revenue credited.
 *
 * An advance invoice bills to the advances account (the `accrual` account)
 * and recognises nothing: the delivery that earns it is a later document. A
 * credit note mirrors an invoice on its own tax point. A supplier bill debits
 * the expense with the net and recoverable tax with the VAT, and credits the
 * payable with the gross; tax that is not recoverable joins the expense.
 */
import { minorAsText } from './ledger';

export type ErpPostingEffect = 'BILLING' | 'RECOGNITION';

export interface PlannedPostingLine {
    accountCode: string;
    side: 'DEBIT' | 'CREDIT';
    amount: string;
    currency: string;
    rate?: string;
    customerId?: string;
    supplierId?: string;
    documentRef?: string;
}

export interface PlannedPosting {
    effectType: ErpPostingEffect;
    entryDate: string;
    subledger: 'RECEIVABLE' | 'PAYABLE' | 'NONE';
    alsoKeeps: 'VAT'[];
    lines: PlannedPostingLine[];
}

export interface SalesPostingAccounts {
    receivable: string;
    revenue: string;
    vat: string | null;
    /** Accrued (unbilled) revenue, deferred revenue or advances received. */
    accrual: string | null;
}

export interface SalesPostingDocument {
    kind: 'INVOICE' | 'DEBIT_NOTE' | 'CREDIT_NOTE';
    advance: boolean;
    taxPointDay: string;
    documentNumber: string;
    customerId: string;
    currency: string;
    netMinor: number;
    vatMinor: number;
    grossMinor: number;
}

export type SalesPlanRefusal =
    | 'ERP_POSTING_VAT_ACCOUNT_MISSING'
    | 'ERP_POSTING_ACCRUAL_ACCOUNT_MISSING'
    | 'ERP_POSTING_RECOGNITION_NOT_AN_INVOICE'
    | 'ERP_POSTING_TOTALS';

const flip = (side: 'DEBIT' | 'CREDIT'): 'DEBIT' | 'CREDIT' => (side === 'DEBIT' ? 'CREDIT' : 'DEBIT');

/** The journals of a sales document, or why it cannot be planned. */
export function salesPostingPlan(
    doc: SalesPostingDocument,
    accounts: SalesPostingAccounts,
    recognitionDay: string,
    rate?: string,
): { plan: PlannedPosting[] } | { refused: SalesPlanRefusal } {
    if (doc.netMinor + doc.vatMinor !== doc.grossMinor || doc.netMinor < 0 || doc.vatMinor < 0 || doc.grossMinor <= 0) {
        return { refused: 'ERP_POSTING_TOTALS' };
    }
    if (doc.vatMinor > 0 && !accounts.vat) return { refused: 'ERP_POSTING_VAT_ACCOUNT_MISSING' };
    const separated = recognitionDay !== doc.taxPointDay;
    if (separated && (doc.kind !== 'INVOICE' || doc.advance)) return { refused: 'ERP_POSTING_RECOGNITION_NOT_AN_INVOICE' };
    if ((separated || doc.advance) && !accounts.accrual) return { refused: 'ERP_POSTING_ACCRUAL_ACCOUNT_MISSING' };
    const sign = doc.kind === 'CREDIT_NOTE' ? flip : (s: 'DEBIT' | 'CREDIT') => s;
    const money = (minor: number) => ({ amount: minorAsText(minor), currency: doc.currency, ...(rate ? { rate } : {}) });
    // On billing, the net is credited to revenue when it is recognised then,
    // and to the accrual (clearing it, deferring it, or as an advance) otherwise.
    const billedNetTo = separated || doc.advance ? (accounts.accrual as string) : accounts.revenue;
    const billing: PlannedPostingLine[] = [
        { accountCode: accounts.receivable, side: sign('DEBIT'), ...money(doc.grossMinor), customerId: doc.customerId, documentRef: doc.documentNumber },
    ];
    if (doc.netMinor > 0) billing.push({ accountCode: billedNetTo, side: sign('CREDIT'), ...money(doc.netMinor), documentRef: doc.documentNumber });
    if (doc.vatMinor > 0) billing.push({ accountCode: accounts.vat as string, side: sign('CREDIT'), ...money(doc.vatMinor), documentRef: doc.documentNumber });
    const plan: PlannedPosting[] = [
        { effectType: 'BILLING', entryDate: doc.taxPointDay, subledger: 'RECEIVABLE', alsoKeeps: doc.vatMinor > 0 ? ['VAT'] : [], lines: billing },
    ];
    if (separated && doc.netMinor > 0) {
        plan.push({
            effectType: 'RECOGNITION', entryDate: recognitionDay, subledger: 'NONE', alsoKeeps: [],
            lines: [
                { accountCode: accounts.accrual as string, side: 'DEBIT', ...money(doc.netMinor), documentRef: doc.documentNumber },
                { accountCode: accounts.revenue, side: 'CREDIT', ...money(doc.netMinor), documentRef: doc.documentNumber },
            ],
        });
    }
    return { plan: plan.sort((a, b) => (a.entryDate < b.entryDate ? -1 : a.entryDate > b.entryDate ? 1 : 0)) };
}

export interface BillPostingAccounts {
    expense: string;
    payable: string;
    vat: string | null;
}

export interface BillPostingDocument {
    documentDay: string;
    billNumber: string;
    supplierId: string;
    currency: string;
    netMinor: number;
    vatMinor: number;
    grossMinor: number;
}

export type BillPlanRefusal = 'ERP_POSTING_VAT_ACCOUNT_MISSING' | 'ERP_POSTING_TOTALS';

/** The journal of an approved supplier bill, or why it cannot be planned. */
export function billPostingPlan(
    bill: BillPostingDocument,
    accounts: BillPostingAccounts,
    vatRecoverable: boolean,
    rate?: string,
): { plan: PlannedPosting } | { refused: BillPlanRefusal } {
    if (bill.netMinor + bill.vatMinor !== bill.grossMinor || bill.netMinor < 0 || bill.vatMinor < 0 || bill.grossMinor <= 0) {
        return { refused: 'ERP_POSTING_TOTALS' };
    }
    const recover = vatRecoverable && bill.vatMinor > 0;
    if (recover && !accounts.vat) return { refused: 'ERP_POSTING_VAT_ACCOUNT_MISSING' };
    const money = (minor: number) => ({ amount: minorAsText(minor), currency: bill.currency, ...(rate ? { rate } : {}) });
    const expenseMinor = recover ? bill.netMinor : bill.grossMinor;
    const lines: PlannedPostingLine[] = [];
    if (expenseMinor > 0) lines.push({ accountCode: accounts.expense, side: 'DEBIT', ...money(expenseMinor), documentRef: bill.billNumber });
    if (recover) lines.push({ accountCode: accounts.vat as string, side: 'DEBIT', ...money(bill.vatMinor), documentRef: bill.billNumber });
    lines.push({ accountCode: accounts.payable, side: 'CREDIT', ...money(bill.grossMinor), supplierId: bill.supplierId, documentRef: bill.billNumber });
    return { plan: { effectType: 'BILLING', entryDate: bill.documentDay, subledger: 'PAYABLE', alsoKeeps: recover ? ['VAT'] : [], lines } };
}
