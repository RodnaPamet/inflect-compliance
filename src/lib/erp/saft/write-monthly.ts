/**
 * The records of the monthly SAF-T file (Inflect Business P19). Pure. The
 * records for "none" are НАП's own where it published them (the ledger, the
 * invoices and the payments); those for an empty list of customers, suppliers
 * or products are ours, and the validator says so.
 */
import { NO_TAX_CODE, saftTaxCode } from './codes-tax';
import { SAFT_PAYMENT_WAYS } from './codes';
import type { SaftAccountRecord, SaftInvoice, SaftInvoiceLine, SaftPartyRecord, SaftPayment, SaftPaymentLine, SaftStated, SaftTransaction } from './records';
import { SAFT_WIDTHS, writeAddress, writeNoStructure, writeStructure, writeTax } from './write-shared';
import type { SaftXmlWriter } from './xml-writer';

const { t35, t70, t256 } = SAFT_WIDTHS;
const NO_DAY = '1900-01-01';
/** НАП's reserved account, for the records that stand for "none". */
const NO_ACCOUNT = '998';

export interface SaftSectionTotals {
    readonly entries: number;
    readonly debitMinor: bigint;
    readonly creditMinor: bigint;
}

function writeTotals(w: SaftXmlWriter, t: SaftSectionTotals): void {
    w.raw('NumberOfEntries', t.entries).money('TotalDebit', t.debitMinor).money('TotalCredit', t.creditMinor);
}

const NOTHING: SaftSectionTotals = { entries: 0, debitMinor: BigInt(0), creditMinor: BigInt(0) };

const noTax = (w: SaftXmlWriter, currency: string) => writeTax(w, NO_TAX_CODE.taxType, NO_TAX_CODE.code, null, null, 0, currency);

export function writeAccount(w: SaftXmlWriter, a: SaftAccountRecord): void {
    w.group('Account', () => {
        w.raw('AccountID', a.accountId).text('AccountDescription', a.name, t256).text('TaxpayerAccountID', a.ownCode, t70).raw('AccountType', a.accountType);
        const zero = a.accountType === 'Passive' ? 'Credit' : 'Debit';
        w.balance('Opening', a.openingMinor, zero).balance('Closing', a.closingMinor, zero);
    });
}

export type SaftPartySide = 'CUSTOMER' | 'SUPPLIER';
const PARTY = {
    CUSTOMER: { list: 'Customers', record: 'Customer', id: 'CustomerID', info: 'CustomerInfo', zero: 'Debit', account: '411' },
    SUPPLIER: { list: 'Suppliers', record: 'Supplier', id: 'SupplierID', info: 'SupplierInfo', zero: 'Credit', account: '401' },
} as const;

export const partyList = (side: SaftPartySide): string => PARTY[side].list;

export function writeParty(w: SaftXmlWriter, side: SaftPartySide, p: SaftPartyRecord): void {
    const names = PARTY[side];
    w.group(names.record, () => {
        writeStructure(w, p.structure);
        w.raw(names.id, p.id).raw('AccountID', p.accountId);
        w.balance('Opening', p.openingMinor, names.zero).balance('Closing', p.closingMinor, names.zero);
    });
}

export function writeNoParty(w: SaftXmlWriter, side: SaftPartySide): void {
    const names = PARTY[side];
    w.group(names.record, () => {
        writeNoStructure(w);
        w.raw(names.id, '0').raw('AccountID', names.account).balance('Opening', BigInt(0), names.zero).balance('Closing', BigInt(0), names.zero);
    });
}

// ─── The ledger ────────────────────────────────────────────────────────

export function openLedger(w: SaftXmlWriter, totals: SaftSectionTotals): void {
    w.open('GeneralLedgerEntries');
    writeTotals(w, totals);
    w.open('Journal');
}

export const closeLedger = (w: SaftXmlWriter): void => void w.close('Journal').close('GeneralLedgerEntries');

/** `month` is written without a leading zero. */
export function writeTransaction(w: SaftXmlWriter, t: SaftTransaction, year: number, month: number, currency: string): void {
    w.group('Transaction', () => {
        w.text('TransactionID', t.id, t70).raw('Period', month).raw('PeriodYear', year).raw('TransactionDate', t.documentDay).text('Description', t.text, t256);
        w.raw('SystemEntryDate', t.enteredDay).raw('GLPostingDate', t.postedDay).raw('CustomerID', t.customerId).raw('SupplierID', t.supplierId);
        for (const line of t.lines) {
            w.group('TransactionLine', () => {
                w.raw('RecordID', line.recordId).raw('AccountID', line.accountId).text('TaxpayerAccountID', line.ownCode, t70).optional('SourceDocumentID', line.documentRef, t35);
                w.raw('CustomerID', line.customerId).raw('SupplierID', line.supplierId).text('Description', line.text, t256);
                w.amount(line.side === 'DEBIT' ? 'DebitAmount' : 'CreditAmount', line.amountMinor, currency, line.stated);
                // НАП asks for a tax code here only for the taxes on expenses and at source.
                noTax(w, currency);
            });
        }
    });
}

export function writeNoTransactions(w: SaftXmlWriter, year: number, month: number, currency: string): void {
    openLedger(w, NOTHING);
    w.group('Transaction', () => {
        w.raw('TransactionID', '1').raw('Period', month).raw('PeriodYear', year).raw('TransactionDate', NO_DAY).raw('Description', ' ');
        w.raw('SystemEntryDate', NO_DAY).raw('GLPostingDate', NO_DAY).raw('CustomerID', '0').raw('SupplierID', '0');
        w.group('TransactionLine', () => {
            w.raw('RecordID', '1').raw('AccountID', NO_ACCOUNT).raw('TaxpayerAccountID', '0').raw('CustomerID', '0').raw('SupplierID', '0').raw('Description', ' ');
            w.amount('DebitAmount', 0, currency, { currency, amountMinor: 0, rate: '1' });
            noTax(w, currency);
        });
    });
    closeLedger(w);
}

// ─── Invoices ──────────────────────────────────────────────────────────

export type SaftInvoiceSection = 'SalesInvoices' | 'PurchaseInvoices';

export function openInvoices(w: SaftXmlWriter, section: SaftInvoiceSection, totals: SaftSectionTotals): void {
    w.open(section);
    writeTotals(w, totals);
}

const size = (minor: number): number => Math.abs(minor);
const sizeStated = (s: SaftStated | null | undefined): SaftStated | null => (s ? { ...s, amountMinor: size(s.amountMinor) } : null);

/** The two sides of the section's totals: a credit note stands on the credit side with a positive amount. */
export function invoiceSides(invoice: SaftInvoice): { debitMinor: number; creditMinor: number } {
    let [debitMinor, creditMinor] = [0, 0];
    for (const line of invoice.lines) {
        if (line.netMinor < 0 || (line.netMinor === 0 && line.vatMinor < 0)) creditMinor += size(line.netMinor);
        else debitMinor += line.netMinor;
    }
    return { debitMinor, creditMinor };
}

function writeInvoiceLine(w: SaftXmlWriter, invoice: SaftInvoice, line: SaftInvoiceLine, no: number, currency: string): void {
    const tax = saftTaxCode(line.taxCode) ?? NO_TAX_CODE;
    const back = line.netMinor < 0 || (line.netMinor === 0 && line.vatMinor < 0);
    w.group('InvoiceLine', () => {
        w.raw('LineNumber', no).raw('AccountID', line.accountId);
        if (line.service !== null) w.raw('GoodsServicesID', line.service ? '02' : '01');
        w.text('ProductCode', line.productCode, t70).text('ProductDescription', line.text, t256);
        // Documents here carry amounts and no quantity, so a line is one piece at its whole price.
        w.raw('Quantity', '1').raw('InvoiceUOM', line.unit).raw('UOMToUOMBaseConversionFactor', '1').money('UnitPrice', size(line.netMinor));
        w.raw('TaxPointDate', invoice.taxPointDay);
        const { corrects } = invoice;
        if (corrects) w.group('References', () => { w.group('CreditNote', () => { w.text('Reference', corrects.number, t35).text('Reason', corrects.text, t256); }); });
        w.text('Description', line.text, t256).amount('InvoiceLineAmount', size(line.netMinor), currency, sizeStated(line.netStated)).raw('DebitCreditIndicator', back ? 'C' : 'D');
        writeTax(w, tax.taxType, tax.code, tax.percentage, tax === NO_TAX_CODE ? null : size(line.netMinor), size(line.vatMinor), currency, sizeStated(line.vatStated));
    });
}

export function writeInvoice(w: SaftXmlWriter, invoice: SaftInvoice, currency: string): void {
    const party = PARTY[invoice.partySide];
    w.group('Invoice', () => {
        w.text('InvoiceNo', invoice.number, t70);
        w.group(party.info, () => {
            w.raw(party.id, invoice.partyId).text('Name', invoice.partyName, t70);
            writeAddress(w, 'BillingAddress', invoice.address);
        });
        w.raw('AccountID', invoice.accountId).raw('InvoiceDate', invoice.day).raw('InvoiceType', invoice.type).raw('SelfBillingIndicator', 'N').text('TransactionID', invoice.transactionId, t70);
        invoice.lines.forEach((line, i) => writeInvoiceLine(w, invoice, line, i + 1, currency));
        const net = invoice.lines.reduce((sum, l) => sum + l.netMinor, 0);
        const gross = invoice.lines.reduce((sum, l) => sum + l.netMinor + l.vatMinor, 0);
        w.group('InvoiceDocumentTotals', () => { w.money('NetTotal', size(net)).money('GrossTotal', size(gross)); });
    });
}

export function writeNoInvoices(w: SaftXmlWriter, section: SaftInvoiceSection, currency: string): void {
    const party = section === 'SalesInvoices' ? PARTY.CUSTOMER : PARTY.SUPPLIER;
    openInvoices(w, section, NOTHING);
    w.group('Invoice', () => {
        w.raw('InvoiceNo', '1');
        w.group(party.info, () => {
            w.raw(party.id, '0').raw('Name', ' ');
            w.group('BillingAddress', () => { w.raw('City', '').raw('Country', 'BG'); });
        });
        w.raw('AccountID', NO_ACCOUNT).raw('InvoiceDate', NO_DAY).raw('InvoiceType', '01').raw('SelfBillingIndicator', 'N').raw('TransactionID', '1');
        w.group('InvoiceLine', () => {
            w.raw('LineNumber', '1').raw('AccountID', NO_ACCOUNT).raw('ProductCode', '0').raw('ProductDescription', '0').raw('Quantity', '0').raw('InvoiceUOM', '0').raw('UOMToUOMBaseConversionFactor', '1');
            w.raw('UnitPrice', '0.00').raw('TaxPointDate', NO_DAY).raw('Description', 'Продажба').amount('InvoiceLineAmount', 0, currency).raw('DebitCreditIndicator', 'D');
            noTax(w, currency);
        });
    });
    w.close(section);
}

// ─── Payments ──────────────────────────────────────────────────────────

/** НАП counts the LINES of the payments, not the payments. */
export function openPayments(w: SaftXmlWriter, totals: SaftSectionTotals): void {
    w.open('Payments');
    writeTotals(w, totals);
}

/** What the whole payment came to in its own currency: only when every line has the same one at the same rate. */
function settledIn(lines: readonly SaftPaymentLine[]): SaftStated | null {
    const first = lines[0]?.stated;
    if (!first || lines.some((l) => l.stated?.currency !== first.currency || l.stated.rate !== first.rate)) return null;
    return sizeStated({ ...first, amountMinor: lines.reduce((sum, l) => sum + (l.incoming ? 1 : -1) * (l.stated?.amountMinor ?? 0), 0) });
}

export function writePayment(w: SaftXmlWriter, p: SaftPayment, year: number, month: number, currency: string): void {
    const way = SAFT_PAYMENT_WAYS[p.way];
    w.group('Payment', () => {
        w.text('PaymentRefNo', p.number, t35).raw('Period', month).raw('PeriodYear', year).text('TransactionID', p.number, t70).raw('TransactionDate', p.day);
        w.raw('PaymentMethod', way.method).text('Description', p.text, t256);
        p.lines.forEach((line, i) => w.group('PaymentLine', () => {
            w.raw('LineNumber', i + 1).optional('SourceDocumentID', line.documentRef, t35).raw('AccountID', line.accountId).raw('CustomerID', line.customerId).raw('SupplierID', line.supplierId);
            w.text('Description', p.text, t256).raw('DebitCreditIndicator', line.incoming ? 'D' : 'C').amount('PaymentLineAmount', line.amountMinor, currency, line.stated);
        }));
        const total = p.lines.reduce((sum, l) => sum + (l.incoming ? l.amountMinor : -l.amountMinor), 0);
        w.group('PaymentSettlement', () => { w.amount('SettlementAmount', size(total), currency, settledIn(p.lines)).raw('SettlementDate', p.day).raw('PaymentMechanism', way.mechanism); });
        w.group('PaymentDocumentTotals', () => { w.money('GrossTotal', size(total)); });
    });
}

export function writeNoPayments(w: SaftXmlWriter, currency: string): void {
    openPayments(w, NOTHING);
    w.group('Payment', () => {
        w.raw('PaymentRefNo', '0').raw('Period', '0').raw('PeriodYear', '0').raw('TransactionID', '0').raw('TransactionDate', NO_DAY).raw('PaymentMethod', '0').raw('Description', '0');
        w.group('PaymentLine', () => {
            w.raw('LineNumber', '1').raw('AccountID', NO_ACCOUNT).raw('CustomerID', '0').raw('SupplierID', '0').raw('DebitCreditIndicator', 'D').amount('PaymentLineAmount', 0, currency);
        });
    });
    w.close('Payments');
}

