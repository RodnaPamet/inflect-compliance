/** The ledger: every transaction balances, belongs to the month, and moves the accounts as their balances say. */
import { cents, money, ZERO } from './amounts';
import { quote } from './findings';
import type { SaftNode } from './records';
import type { RuleContext } from './rules-context';

export function outsidePeriod(date: SaftNode | null, context: RuleContext): boolean {
    const day = (date?.text ?? '').trim().slice(0, 10);
    return day !== '' && (day < context.period.from || day > context.period.to);
}

/** An account of the file. The own account decides; the published one must be the one it maps to. */
function checkAccount(line: SaftNode, context: RuleContext, change: bigint): void {
    const own = line.child('TaxpayerAccountID');
    if (!own) return;
    const row = context.ownAccounts.get(own.text);
    if (!row) {
        if (context.first('REFERENCE_ACCOUNT', own.text)) context.error(own, 'REFERENCE_ACCOUNT', `The own account ${quote(own.text)} is used but not in GeneralLedgerAccounts.`);
        return;
    }
    row.moved += change;
    const used = line.value('AccountID') ?? '';
    if (used !== row.accountId && context.first('ACCOUNT_MAPPING', `${own.text} ${used}`)) {
        context.error(line, 'ACCOUNT_MAPPING', `The own account ${quote(own.text)} is used with the account ${quote(used)}, but GeneralLedgerAccounts maps it to ${quote(row.accountId)}.`);
    }
}

/** One side is the party and the other 0; with no party, both are the filer. */
export function checkSides(node: SaftNode, context: RuleContext): void {
    const customer = node.value('CustomerID');
    const supplier = node.value('SupplierID');
    if (customer === null || supplier === null || customer === supplier) {
        if (customer === '0') context.doubt(node, 'DOUBT_NO_PARTY', 'CustomerID and SupplierID are both 0. Without a party both hold the number of the filer.');
        return;
    }
    if (customer !== '0' && supplier !== '0') {
        context.doubt(node, 'DOUBT_TWO_PARTIES', 'CustomerID and SupplierID both name a party. With one party the other element holds 0; with none, both hold the number of the filer.');
    }
}

export function transaction(record: SaftNode, context: RuleContext): { debit: bigint; credit: bigint } {
    const id = record.value('TransactionID') ?? '';
    context.count('transactions');
    if (context.transactions.has(id)) context.doubt(record, 'DOUBT_TRANSACTION_TWICE', `The transaction ${quote(id)} is in the ledger twice.`);
    context.transactions.add(id);

    const period = `${(record.value('PeriodYear') ?? '').trim()}-${(record.value('Period') ?? '').trim().padStart(2, '0')}`;
    if (period !== context.period.from.slice(0, 7)) {
        context.error(record, 'TRANSACTION_PERIOD', `The transaction belongs to the period ${quote(period)}; this file is for ${context.period.from.slice(0, 7)}.`);
    }
    const posted = record.child('GLPostingDate');
    if (posted && outsidePeriod(posted, context)) context.doubt(posted, 'DOUBT_POSTING_DATE', 'GLPostingDate is outside the month of the file.');
    checkSides(record, context);

    let debit = ZERO;
    let credit = ZERO;
    for (const line of record.all('TransactionLine')) {
        context.count('transactionLines');
        const plus = cents(line.value('DebitAmount', 'Amount'));
        const minus = cents(line.value('CreditAmount', 'Amount'));
        debit += plus;
        credit += minus;
        checkAccount(line, context, plus - minus);
        checkSides(line, context);
    }
    if (debit !== credit) context.error(record, 'TRANSACTION_UNBALANCED', `Debits are ${money(debit)} and credits ${money(credit)}: a transaction must balance.`);
    return { debit, credit };
}

/** After the whole ledger: what each account opened with, plus what moved, is what it closed with. */
export function checkBalances(context: RuleContext): void {
    for (const [own, row] of context.ownAccounts) {
        const result = row.opening + row.moved;
        if (result === row.closing) continue;
        context.log.add('ERROR', 'ACCOUNT_BALANCE', row.path, row.offset,
            `The own account ${quote(own)} opens with ${money(row.opening)} and moves by ${money(row.moved)}, which gives ${money(result)}, but it closes with ${money(row.closing)} (credit is negative).`);
    }
}
