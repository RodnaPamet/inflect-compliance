/**
 * The rules that belong to an element wherever it stands: its code is in the
 * published list, its number has the published form, and what it refers to is in
 * the master files.
 */
import { money, cents } from './amounts';
import { CN8_2026 } from './cn8-2026.generated';
import {
    ACCOUNT_CODES, ASSET_TRANSACTION_TYPES, CURRENCY_CODES, INVENTORY_TYPES, INVOICE_TYPES,
    PAYMENT_MECHANISMS, STOCK_MOVEMENT_TYPES, TAX_CODES, UNIT_CODES, VAT_STATUS_TYPES,
} from './code-lists.generated';
import { quote } from './findings';
import { AREAS, COUNTRIES, ibanFault, partyIdFault } from './identity';
import type { SaftNode } from './records';
import type { RuleContext } from './rules-context';

const list = (codes: string): ReadonlySet<string> => new Set(codes.split(' '));

const COMMODITIES = new Set(CN8_2026.split(' ').flatMap((one) => one.slice(5).split(',').map((ending) => one.slice(0, 4) + ending)));
const TAXES = new Set(Object.entries(TAX_CODES).flatMap(([type, codes]) => codes.split(' ').map((code) => `${type} ${code}`)));
const METHOD_OF = new Map(Object.entries(PAYMENT_MECHANISMS).flatMap(([method, all]) => all.split(' ').map((one) => [one, method] as const)));
export const UNITS = list(UNIT_CODES);
export const NO_TAX = '000 000000';

type Rule = (node: SaftNode, context: RuleContext) => void;

const coded = (code: string, codes: ReadonlySet<string>, what: string): Rule => (node, context) => {
    if (!codes.has(node.text) && context.first(code, node.text)) context.error(node, code, `${quote(node.text)} is not in the list of ${what}.`);
};

const country = (allowsNone: boolean): Rule => (node, context) => {
    if (COUNTRIES.has(node.text) || (allowsNone && node.text === '00')) return;
    if (context.first('CODE_COUNTRY', node.text)) context.error(node, 'CODE_COUNTRY', `${quote(node.text)} is not in the list of countries.`);
};

const region: Rule = (node, context) => {
    const abroad = node.parent?.value('Country') ?? 'BG';
    if (abroad === 'BG' && node.text !== '' && !AREAS.has(node.text) && context.first('CODE_REGION', node.text)) {
        context.error(node, 'CODE_REGION', `${quote(node.text)} is not in the list of Bulgarian areas (ISO 3166-2:BG).`);
    }
};

const tax: Rule = (node, context) => {
    if (node.children.some((one) => context.blanks.has(one.offset))) return;
    const pair = `${node.value('TaxType') ?? ''} ${node.value('TaxCode') ?? ''}`;
    if (pair === NO_TAX) return;
    if (!TAXES.has(pair)) {
        if (context.first('CODE_TAX', pair)) context.error(node, 'CODE_TAX', `The tax type and code ${quote(pair)} are not together in the TAX-IMP list.`);
    } else if (!context.taxes.has(pair) && context.first('REFERENCE_TAX', pair)) {
        context.error(node, 'REFERENCE_TAX', `The tax type and code ${quote(pair)} are used but not in the TaxTable of this file.`);
    }
};

const unit: Rule = (node, context) => {
    if (!UNITS.has(node.text)) {
        if (context.first('CODE_UNIT', node.text)) context.error(node, 'CODE_UNIT', `${quote(node.text)} is not in the list of units of measure.`);
    } else if (!context.units.has(node.text) && context.first('REFERENCE_UNIT', node.text)) {
        context.error(node, 'REFERENCE_UNIT', `The unit ${quote(node.text)} is used but not in the UOMTable of this file.`);
    }
};

const account: Rule = (node, context) => {
    if (node.text === '998') {
        if (context.first('CODE_ACCOUNT', '998')) context.error(node, 'CODE_ACCOUNT', 'The account 998 stands only in the one record of an empty section.');
    } else accountCode(node, context);
};
const accountCode = coded('CODE_ACCOUNT', list(ACCOUNT_CODES), 'accounts of the National Revenue Agency');

const partyId = (master: 'customers' | 'suppliers' | null): Rule => (node, context) => {
    const id = node.text;
    if (id === '0' || id === context.ownId) return;
    const fault = partyIdFault(id);
    if (fault && context.first(fault.code, id)) context.log.add(fault.severity, fault.code, context.pathOf(node), node.offset, fault.detail);
    if (fault?.severity === 'ERROR' || !master || context.kind !== 'MONTHLY') return;
    if (!context[master].has(id) && context.first(`REFERENCE_${master}`, id)) {
        const where = master === 'customers' ? 'Customers' : 'Suppliers';
        context.error(node, master === 'customers' ? 'REFERENCE_CUSTOMER' : 'REFERENCE_SUPPLIER', `${quote(id)} is used but not in ${where} of this file.`);
    }
};

const product: Rule = (node, context) => {
    if (node.text !== '0' && !context.products.has(node.text) && context.first('REFERENCE_PRODUCT', node.text)) {
        context.error(node, 'REFERENCE_PRODUCT', `The product ${quote(node.text)} is used but not in Products of this file.`);
    }
};

const commodity: Rule = (node, context) => {
    if (node.text === '0' || node.text === '00000000' || COMMODITIES.has(node.text) || !context.first('CODE_COMMODITY', node.text)) return;
    context.error(node, 'CODE_COMMODITY', `${quote(node.text)} is not an eight-digit code of the Combined Nomenclature 2026, 00000000 or 0.`);
};

const mechanism: Rule = (node, context) => {
    const method = METHOD_OF.get(node.text);
    if (!method) {
        if (context.first('CODE_PAYMENT_MECHANISM', node.text)) context.error(node, 'CODE_PAYMENT_MECHANISM', `${quote(node.text)} is not in the list of payment mechanisms.`);
        return;
    }
    const used = node.parent?.parent?.value('PaymentMethod');
    if (used && used !== method && context.first('CODE_PAYMENT_PAIR', `${used} ${node.text}`)) {
        context.error(node, 'CODE_PAYMENT_PAIR', `The mechanism ${node.text} belongs to the payment method ${method}, not ${quote(used)}.`);
    }
};

const iban: Rule = (node, context) => {
    const fault = ibanFault(node.text);
    if (fault && context.first(fault.code, node.text)) context.log.add(fault.severity, fault.code, context.pathOf(node), node.offset, fault.detail);
};

const analysis: Rule = (node, context) => {
    const key = `${node.value('AnalysisType') ?? ''} ${node.value('AnalysisID') ?? ''}`;
    if (!context.analyses.has(key) && context.first('DOUBT_ANALYSIS_NOT_LISTED', key)) {
        context.doubt(node, 'DOUBT_ANALYSIS_NOT_LISTED', `The analysis ${quote(key)} is used but not in the AnalysisTypeTable of this file.`);
    }
};

/** In euro both amounts are the same; the product with a foreign rate НАП does not check, and nor does this. */
const amount: Rule = (node, context) => {
    if (node.value('CurrencyCode') !== 'EUR') return;
    const [own, other] = [cents(node.value('Amount')), cents(node.value('CurrencyAmount'))];
    if (own !== other) context.error(node, 'AMOUNT_IN_EURO', `Amount is ${money(own)} and CurrencyAmount ${money(other)}, both in EUR: they must be equal.`);
};

const RULES: Readonly<Record<string, Rule>> = {
    Country: country(false),
    AddressCountry: country(false),
    BeneficialCountryForeign: country(true),
    BeneficialCountryForeignCode: country(true),
    CountryForeign: country(true),
    Region: region,
    AuditFileRegion: region,
    CurrencyCode: coded('CODE_CURRENCY', list(CURRENCY_CODES), 'currencies'),
    AccountID: account,
    CorrespondingAccountID: account,
    InvoiceType: coded('CODE_INVOICE_TYPE', list(INVOICE_TYPES), 'invoice types'),
    PaymentMethod: coded('CODE_PAYMENT_METHOD', new Set(Object.keys(PAYMENT_MECHANISMS)), 'payment methods'),
    PaymentMechanism: mechanism,
    MovementType: coded('CODE_MOVEMENT_TYPE', list(STOCK_MOVEMENT_TYPES), 'stock movements'),
    AssetTransactionType: coded('CODE_ASSET_TRANSACTION_TYPE', list(ASSET_TRANSACTION_TYPES), 'asset movements'),
    ProductType: coded('CODE_INVENTORY_TYPE', list(INVENTORY_TYPES), 'kinds of stock'),
    GoodsServicesID: coded('CODE_GOODS_SERVICES', new Set(['01', '02']), 'goods (01) and services (02)'),
    ProductCommodityCode: commodity,
    StockAccountCommodityCode: commodity,
    ProductCode: product,
    UOMStandard: unit,
    InvoiceUOM: unit,
    UnitOfMeasure: unit,
    UOMPhysicalStock: unit,
    IBANNumber: iban,
    CustomerID: partyId('customers'),
    SupplierID: partyId('suppliers'),
    SupplierCustomerID: partyId(null),
    OwnerID: partyId(null),
    TaxInformation: tax,
    TaxInformationTotals: tax,
    Tax: tax,
    Analysis: analysis,
    TaxRegistration: (node, context) => {
        const type = node.child('TaxType');
        if (type) vatStatus(type, context);
    },
};
const vatStatus = coded('CODE_VAT_STATUS', list(VAT_STATUS_TYPES), 'VAT statuses');

/** Applies the rules of every element inside a record. */
export function checkCodes(record: SaftNode, context: RuleContext): void {
    const stack: SaftNode[] = [record];
    for (let node = stack.pop(); node; node = stack.pop()) {
        if (context.blanks.has(node.offset)) continue;
        if (Object.hasOwn(RULES, node.name)) RULES[node.name](node, context);
        else if (node.children.length > 0 && node.child('CurrencyAmount')) amount(node, context);
        for (let i = node.children.length - 1; i >= 0; i -= 1) stack.push(node.children[i]);
    }
}
