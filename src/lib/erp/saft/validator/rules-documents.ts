/** Sales, purchases and payments: totals of the document, its party, and its transaction in the ledger. */
import { cents, money, ZERO } from './amounts';
import { quote } from './findings';
import type { SaftNode } from './records';
import type { RuleContext } from './rules-context';
import { checkSides, outsidePeriod } from './rules-ledger';

type Sides = { debit: bigint; credit: bigint };

function checkTransaction(record: SaftNode, context: RuleContext): void {
    const id = record.child('TransactionID');
    if (id && !context.transactions.has(id.text) && context.first('REFERENCE_TRANSACTION', id.text)) {
        context.error(id, 'REFERENCE_TRANSACTION', `The transaction ${quote(id.text)} is not in the ledger of this file.`);
    }
}

function checkAccount(node: SaftNode, context: RuleContext): void {
    const used = node.child('AccountID');
    if (used && !context.accounts.has(used.text) && context.first('REFERENCE_ACCOUNT', `published ${used.text}`)) {
        context.error(used, 'REFERENCE_ACCOUNT', `The account ${quote(used.text)} is used but not in GeneralLedgerAccounts.`);
    }
}

/** The rule says "the sum of the lines" and does not say how a line marked C counts. */
function checkTotal(totals: SaftNode, name: 'NetTotal' | 'GrossTotal', plain: bigint, signed: bigint, context: RuleContext): void {
    const total = totals.child(name);
    if (!total) return;
    const stated = cents(total.text);
    if (stated === plain) return;
    if (stated === signed || stated === -signed) {
        context.doubt(total, 'DOUBT_TOTAL_SIGNS', `${name} is right only when lines marked C count against lines marked D. The published rule does not say so.`);
        return;
    }
    const what = name === 'NetTotal' ? 'The lines add up to' : 'The lines, transport and tax add up to';
    context.error(total, name === 'NetTotal' ? 'INVOICE_NET_TOTAL' : 'INVOICE_GROSS_TOTAL', `${name} is ${money(stated)}. ${what} ${money(plain)}.`);
}

function checkParty(record: SaftNode, context: RuleContext, sales: boolean): void {
    const [info, id] = [record.child('CustomerInfo'), record.child('SupplierInfo')];
    const party = info ?? id;
    if (!party) return;
    if (sales !== (info !== null)) {
        context.doubt(party, 'DOUBT_INVOICE_PARTY', `${sales ? 'A sale names a supplier' : 'A purchase names a customer'}. Only a protocol could.`);
    }
    if ((party.value('CustomerID') ?? party.value('SupplierID')) === '0') {
        context.doubt(party, 'DOUBT_INVOICE_NO_PARTY', 'The party of the invoice is 0. A document without a party carries the number of the filer.');
    }
}

export function invoice(record: SaftNode, context: RuleContext, sales: boolean): Sides {
    context.count(sales ? 'salesInvoices' : 'purchaseInvoices');
    checkParty(record, context, sales);
    checkAccount(record, context);
    checkTransaction(record, context);

    const date = record.child('InvoiceDate');
    if (date && date.text.trim().slice(0, 10) > context.period.to) context.doubt(date, 'DOUBT_INVOICE_DATE', 'InvoiceDate is after the month of the file.');
    const [period, year] = [record.child('Period'), record.child('PeriodYear')];
    const [month, monthYear] = [Number(context.period.from.slice(5, 7)), Number(context.period.from.slice(0, 4))];
    if ((period && Number(period.text) !== month) || (year && Number(year.text) !== monthYear)) {
        context.doubt(period ?? year ?? record, 'DOUBT_INVOICE_PERIOD', 'The period on the invoice is not the month of the file.');
    }

    const sides: Sides = { debit: ZERO, credit: ZERO };
    let [net, gross, signedNet, signedGross] = [ZERO, ZERO, ZERO, ZERO];
    for (const line of record.all('InvoiceLine')) {
        context.count('invoiceLines');
        checkAccount(line, context);
        const amount = cents(line.value('InvoiceLineAmount', 'Amount'));
        let whole = amount + cents(line.value('ShippingCostsAmount', 'Amount'));
        for (const tax of line.all('TaxInformation')) {
            whole += cents(tax.value('TaxAmount', 'Amount'));
            const type = tax.value('TaxType') ?? '';
            if (type !== '100' && type !== '000' && context.first('INVOICE_TAX_NOT_VAT', type)) {
                context.error(tax, 'INVOICE_TAX_NOT_VAT', `An invoice line carries the tax type ${quote(type)}; invoices carry VAT (100) only.`);
            }
        }
        const minus = line.value('DebitCreditIndicator') === 'C';
        if (minus) sides.credit += amount;
        else sides.debit += amount;
        net += amount;
        gross += whole;
        signedNet += minus ? -amount : amount;
        signedGross += minus ? -whole : whole;
    }
    const totals = record.child('InvoiceDocumentTotals');
    if (totals) {
        checkTotal(totals, 'NetTotal', net, signedNet, context);
        checkTotal(totals, 'GrossTotal', gross, signedGross, context);
    }
    return sides;
}

export function payment(record: SaftNode, context: RuleContext): Sides {
    context.count('payments');
    checkTransaction(record, context);
    const date = record.child('TransactionDate');
    if (date && outsidePeriod(date, context)) context.doubt(date, 'DOUBT_PAYMENT_DATE', 'The payment was posted outside the month of the file.');
    const sides: Sides = { debit: ZERO, credit: ZERO };
    for (const line of record.all('PaymentLine')) {
        context.count('paymentLines');
        checkAccount(line, context);
        checkSides(line, context);
        const amount = cents(line.value('PaymentLineAmount', 'Amount'));
        if (line.value('DebitCreditIndicator') === 'C') sides.credit += amount;
        else sides.debit += amount;
    }
    return sides;
}
