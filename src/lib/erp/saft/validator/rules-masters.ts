/** The master files: what they declare, and what each entry must agree with. */
import { cents, scaled } from './amounts';
import { quote } from './findings';
import type { SaftNode } from './records';
import type { RuleContext } from './rules-context';

const VALUATION_METHODS = new Set(['FIFO', 'LIFO', 'Average cost', 'Standard cost']);

/** Debit is positive: the two sides of a balance as one number. */
const balance = (record: SaftNode, when: 'Opening' | 'Closing') =>
    cents(record.value(`${when}DebitBalance`)) - cents(record.value(`${when}CreditBalance`));

function account(record: SaftNode, context: RuleContext): void {
    const accountId = record.value('AccountID') ?? '';
    const own = record.value('TaxpayerAccountID') ?? '';
    context.count('accounts');
    context.accounts.add(accountId);
    if (context.ownAccounts.has(own)) {
        context.error(record, 'ACCOUNT_TWICE', `The own account ${quote(own)} is listed twice.`);
        return;
    }
    context.ownAccounts.set(own, {
        accountId,
        opening: balance(record, 'Opening'),
        closing: balance(record, 'Closing'),
        moved: BigInt(0),
        path: context.pathOf(record),
        offset: record.offset,
    });
}

function party(record: SaftNode, context: RuleContext, master: 'customers' | 'suppliers'): void {
    const id = record.child(master === 'customers' ? 'CustomerID' : 'SupplierID');
    if (!id) return;
    if (id.text === '0') unpublished(record, context);
    else context.count(master);
    context[master].add(id.text);
    const used = record.child('AccountID');
    if (used && !context.accounts.has(used.text) && context.first('DOUBT_PARTY_ACCOUNT', used.text)) {
        context.doubt(used, 'DOUBT_PARTY_ACCOUNT_NOT_LISTED', `The account ${quote(used.text)} of this party is not in GeneralLedgerAccounts.`);
    }
}

/** НАП publishes no record for an empty list of parties, products, movements or asset transactions. */
export function unpublished(record: SaftNode, context: RuleContext): void {
    context.doubt(record, 'DOUBT_EMPTY_RECORD_NOT_PUBLISHED', `This ${record.name} stands for "none". No record for that is published, so the service may refuse it.`);
}

function taxEntry(record: SaftNode, context: RuleContext): void {
    const type = record.value('TaxType') ?? '';
    for (const details of record.all('TaxCodeDetails')) {
        const key = `${type} ${details.value('TaxCode') ?? ''}`;
        if (context.taxes.has(key)) context.error(details, 'TAX_TWICE', `The tax type and code ${quote(key)} are listed twice.`);
        context.taxes.add(key);
        const rate = details.child('TaxPercentage');
        if (rate) {
            const value = scaled(rate.text, 6);
            if (value > BigInt(0) && value < BigInt(1_000_000)) {
                context.doubt(rate, 'DOUBT_TAX_PERCENTAGE', `TaxPercentage is ${quote(rate.text)}. Twenty per cent is written 20, not 0.2.`);
            }
        }
    }
}

function product(record: SaftNode, context: RuleContext): void {
    const code = record.value('ProductCode') ?? '';
    if (code === '0') unpublished(record, context);
    else context.count('products');
    if (context.products.has(code)) context.error(record, 'PRODUCT_TWICE', `The product ${quote(code)} is listed twice.`);
    context.products.add(code);
    const factor = record.child('UOMToUOMBaseConversionFactor');
    if (factor && record.value('UOMBase') === record.value('UOMStandard') && scaled(factor.text, 12) !== scaled('1', 12)) {
        context.error(factor, 'PRODUCT_UNIT_FACTOR', 'UOMBase and UOMStandard are the same unit, so the factor between them must be 1.');
    }
    const method = record.child('ValuationMethod');
    if (method && !VALUATION_METHODS.has(method.text) && context.first('CODE_VALUATION_METHOD', method.text)) {
        context.error(method, 'CODE_VALUATION_METHOD', `${quote(method.text)} is not one of FIFO, LIFO, Average cost and Standard cost.`);
    }
    const service = record.value('GoodsServicesID') === '02';
    const commodity = record.child('ProductCommodityCode');
    if (service && commodity && commodity.text !== '00000000' && commodity.text !== '0') {
        context.error(commodity, 'PRODUCT_SERVICE_COMMODITY', 'A service carries the commodity code 00000000 or 0.');
    }
}

export const MASTER_RULES: Readonly<Record<string, (record: SaftNode, context: RuleContext) => void>> = {
    Account: account,
    Customer: (record, context) => party(record, context, 'customers'),
    Supplier: (record, context) => party(record, context, 'suppliers'),
    TaxTableEntry: taxEntry,
    UOMTableEntry: (record, context) => {
        const unit = record.value('UnitOfMeasure') ?? '';
        if (context.units.has(unit)) context.error(record, 'UNIT_TWICE', `The unit ${quote(unit)} is listed twice.`);
        context.units.add(unit);
    },
    AnalysisTypeTableEntry: (record, context) => {
        context.analyses.add(`${record.value('AnalysisType') ?? ''} ${record.value('AnalysisID') ?? ''}`);
    },
    MovementTypeTableEntry: (record, context) => {
        context.movementTypes.add(record.value('MovementType') ?? '');
    },
    Product: product,
};
