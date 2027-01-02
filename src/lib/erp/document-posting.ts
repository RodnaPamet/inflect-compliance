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
 *
 * An invoice in another currency keeps its receivable in that currency at the
 * document's rate. Its VAT is booked in euro, the very figure the document and
 * the return state, and its revenue is the rest of the receivable in euro, so
 * the journal balances and a cent of rounding never reaches the VAT account.
 */
import { convertMinor, minorAsText } from './ledger';

/** The source system a supplier bill's journal is posted under. */
export const ERP_BILLS_SOURCE_SYSTEM = 'ERP_BILLS';
/**
 * The source system of the entry that moves a bill's tax to its cost; its
 * source id is the bill. Its own system, so that what reads a bill's posting
 * (its payable, its order, its stock) never meets it.
 */
export const ERP_BILL_TAX_SOURCE_SYSTEM = 'ERP_BILL_TAX';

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
    /** Another currency: its VAT in euro as the document states it, and what one unit is in euro. */
    inEuro?: { readonly vatMinor: number; readonly rate: string };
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
    const euro = doc.inEuro;
    const vatMinor = euro ? euro.vatMinor : doc.vatMinor;
    if (vatMinor > 0 && !accounts.vat) return { refused: 'ERP_POSTING_VAT_ACCOUNT_MISSING' };
    const separated = recognitionDay !== doc.taxPointDay;
    if (separated && (doc.kind !== 'INVOICE' || doc.advance)) return { refused: 'ERP_POSTING_RECOGNITION_NOT_AN_INVOICE' };
    if ((separated || doc.advance) && !accounts.accrual) return { refused: 'ERP_POSTING_ACCRUAL_ACCOUNT_MISSING' };
    if (euro) rate = euro.rate;
    const sign = doc.kind === 'CREDIT_NOTE' ? flip : (s: 'DEBIT' | 'CREDIT') => s;
    const money = (minor: number) => ({ amount: minorAsText(minor), currency: doc.currency, ...(rate ? { rate } : {}) });
    const inEuro = (minor: number) => ({ amount: minorAsText(Math.abs(minor)), currency: 'EUR' });
    // Below zero only when a cent of rounding is all there is: then it stands on the other side.
    const netInEuro = euro ? convertMinor(doc.grossMinor, euro.rate) - euro.vatMinor : 0;
    const netSide: 'DEBIT' | 'CREDIT' = netInEuro < 0 ? 'DEBIT' : 'CREDIT';
    const net = euro ? inEuro(netInEuro) : money(doc.netMinor);
    const hasNet = euro ? netInEuro !== 0 : doc.netMinor > 0;
    // On billing, the net is credited to revenue when it is recognised then,
    // and to the accrual (clearing it, deferring it, or as an advance) otherwise.
    const billedNetTo = separated || doc.advance ? (accounts.accrual as string) : accounts.revenue;
    const billing: PlannedPostingLine[] = [
        { accountCode: accounts.receivable, side: sign('DEBIT'), ...money(doc.grossMinor), customerId: doc.customerId, documentRef: doc.documentNumber },
    ];
    if (hasNet) billing.push({ accountCode: billedNetTo, side: sign(netSide), ...net, documentRef: doc.documentNumber });
    if (vatMinor > 0) billing.push({ accountCode: accounts.vat as string, side: sign('CREDIT'), ...(euro ? inEuro(vatMinor) : money(vatMinor)), documentRef: doc.documentNumber });
    const plan: PlannedPosting[] = [
        { effectType: 'BILLING', entryDate: doc.taxPointDay, subledger: 'RECEIVABLE', alsoKeeps: vatMinor > 0 ? ['VAT'] : [], lines: billing },
    ];
    if (separated && hasNet && netSide === 'CREDIT') {
        plan.push({
            effectType: 'RECOGNITION', entryDate: recognitionDay, subledger: 'NONE', alsoKeeps: [],
            lines: [
                { accountCode: accounts.accrual as string, side: 'DEBIT', ...net, documentRef: doc.documentNumber },
                { accountCode: accounts.revenue, side: 'CREDIT', ...net, documentRef: doc.documentNumber },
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
