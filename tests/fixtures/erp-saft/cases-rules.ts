/**
 * Files the schema accepts (`xmllint` too) and a published rule does not, or
 * that leave a doubt. Each is one small edit from a valid file, and `codes` is
 * everything the validator may say about it: an extra finding is a mistake too.
 */
import type { SaftExpected } from '@/lib/erp/saft/validator';
import { after, all, before, drop, set, swapText, twice } from './edit';
import type { Edit } from './edit';
import type { OWN } from './files';

export type RuleCase = {
    readonly name: string;
    readonly from: keyof typeof OWN;
    readonly edit: Edit;
    readonly expected?: Partial<SaftExpected>;
    readonly codes: readonly string[];
};
const same: Edit = (xml) => xml;
const c = (name: string, from: RuleCase['from'], edit: Edit, ...codes: string[]): RuleCase => ({ name, from, edit, codes });
const asked = (name: string, from: RuleCase['from'], expected: Partial<SaftExpected>, ...codes: string[]): RuleCase => ({ name, from, edit: same, expected, codes });

/** A value in its element as the file writes it. */
const everywhere = (name: string, from: string, to: string): Edit => swapText(`<nsSAFT:${name}>${from}</`, `<nsSAFT:${name}>${to}</`);
const empty = (name: string) => set(name, '');
/** The same amount twice, as a line in euro has it. */
const amount = (nth: number, value: string): Edit => all(set('Amount', value, nth), set('CurrencyAmount', value, nth));

/** The first element of one name under another name. */
const swapFirst = (from: string, to: string): Edit => (xml) => xml.replace(`<nsSAFT:${from}>`, `<nsSAFT:${to}>`).replace(`</nsSAFT:${from}>`, `</nsSAFT:${to}>`);
/** An edit counted from the sales on, so that a number says which element of the invoice is meant. */
const onInvoice = (edit: Edit): Edit => (xml) => {
    const at = xml.indexOf('<nsSAFT:SalesInvoices>');
    return xml.slice(0, at) + edit(xml.slice(at));
};

const IDENTITY: RuleCase[] = [
    asked('the file of another company', 'month', { taxpayerId: '999999988', fileName: '999999988_01_2027.xml' }, 'HEADER_EIK', 'REFERENCE_CUSTOMER', 'REFERENCE_SUPPLIER'),
    { ...c('the number of a branch', 'month', set('RegistrationNumber', '9999999950011'), 'DOUBT_EIK_LENGTH', 'REFERENCE_CUSTOMER', 'REFERENCE_SUPPLIER'), expected: { taxpayerId: '9999999950011', fileName: '9999999950011_01_2027.xml' } },
    c('the ЕИК written as a VAT number', 'month', set('RegistrationNumber', 'BG999999995'), 'HEADER_EIK'),
    asked('the file of another month', 'month', { periodLabel: '2027-02', fileName: '999999995_02_2027.xml' }, 'HEADER_PERIOD', 'TRANSACTION_PERIOD', 'DOUBT_POSTING_DATE', 'DOUBT_PAYMENT_DATE'),
    asked('a wrong file name', 'month', { fileName: '999999995_1_2027.xml' }, 'FILE_NAME'),
    asked('a monthly file where the annual one is due', 'month', { datasetKind: 'ANNUAL', periodLabel: '2027', fileName: '999999995_2027.xml' }, 'WRONG_KIND', 'HEADER_COMMENT', 'HEADER_PERIOD'),
    asked('an annual file where one on demand is due', 'year', { datasetKind: 'ON_DEMAND', periodLabel: '2026-01-01..2026-12-31', fileName: '999999995_01_01_2026_31_12_2026.xml' }, 'WRONG_KIND', 'HEADER_COMMENT'),
    c('another period in the header', 'month', set('PeriodEnd', '2'), 'HEADER_PERIOD'),
    c('a month that is not one', 'month', set('PeriodStart', '13'), 'HEADER_PERIOD'),
    c('the letter of another kind', 'month', set('HeaderComment', 'D'), 'HEADER_COMMENT'),
    c('the letter in Cyrillic', 'year', set('HeaderComment', 'А'), 'DOUBT_HEADER_COMMENT_CYRILLIC'),
    c('no letter at all', 'month', drop('HeaderComment')),
    c('another version', 'month', set('AuditFileVersion', '1.0.1'), 'HEADER_FILE_VERSION'),
    c('another prefix', 'month', all(swapText('nsSAFT:', 'n1:'), swapText('xmlns:nsSAFT', 'xmlns:n1')), 'NAMESPACE_PREFIX'),
    c('no prefix, the namespace by default', 'month', all(swapText('xmlns:nsSAFT', 'xmlns'), swapText('nsSAFT:', '')), 'NAMESPACE_PREFIX'),
    c('a byte order mark', 'month', (xml) => `\ufeff${xml}`, 'DOUBT_BYTE_ORDER_MARK'),
    c('no telephone', 'month', empty('Telephone'), 'HEADER_CONTACT'),
    c('a parent company where there is none', 'month', set('UltimateOwnerUICBG', '999999988'), 'HEADER_OWNERSHIP'),
    c('no parent company where there must be one', 'month', set('IsPartOfGroup', '3'), 'HEADER_OWNERSHIP'),
    c('segment number zero', 'month', after('HeaderComment', '<SegmentIndex>0</SegmentIndex><TotalSegmentsInsequence>1</TotalSegmentsInsequence>'), 'HEADER_SEGMENT'),
];

const TOTALS: RuleCase[] = [
    c('a wrong debit total of the ledger', 'month', set('TotalDebit', '700.01'), 'SECTION_TOTAL'),
    c('a wrong credit total of the ledger', 'month', set('TotalCredit', '699.99'), 'SECTION_TOTAL'),
    c('a wrong total of the sales', 'month', set('TotalDebit', '240.00', 2), 'SECTION_TOTAL'),
    c('a wrong total of the payments', 'month', set('TotalDebit', '0.00', 3), 'SECTION_TOTAL'),
    c('a wrong total of the purchases', 'month', set('TotalCredit', '100.00', 4), 'SECTION_TOTAL'),
    c('a wrong count of transactions', 'month', set('NumberOfEntries', '10'), 'SECTION_COUNT'),
    c('a wrong count of sales', 'month', set('NumberOfEntries', '2', 2), 'SECTION_COUNT'),
    c('a wrong count of payment lines', 'month', set('NumberOfEntries', '0', 3), 'SECTION_COUNT'),
    c('a payment of two lines, counted by its lines', 'month', all(twice('PaymentLine'), set('NumberOfEntries', '2', 3), set('TotalDebit', '480.00', 3))),
    c('a payment of two lines, counted as one payment', 'month', all(twice('PaymentLine'), set('TotalDebit', '480.00', 3)), 'SECTION_COUNT'),
    c('a wrong count of asset transactions', 'year', set('NumberOfAssetTransactions', '6'), 'SECTION_COUNT'),
    c('a wrong count of movement lines', 'demand', set('NumberOfMovementLines', '3'), 'SECTION_COUNT'),
    c('a wrong quantity received', 'demand', set('TotalQuantityReceived', '2'), 'SECTION_TOTAL'),
    c('a wrong quantity issued', 'demand', set('TotalQuantityIssued', '-2'), 'SECTION_TOTAL'),
    c('the quantity issued without its sign', 'demand', set('TotalQuantityIssued', '1'), 'DOUBT_QUANTITY_ISSUED_SIGN'),
    c('the record of an empty section counted', 'empty', set('NumberOfEntries', '1'), 'SECTION_COUNT', 'DOUBT_PARTY_ACCOUNT_NOT_LISTED'),
    c('a transaction one cent out', 'month', amount(1, '100.01'), 'SECTION_TOTAL', 'TRANSACTION_UNBALANCED', 'ACCOUNT_BALANCE'),
    c('a balance that does not follow from the ledger', 'month', set('ClosingCreditBalance', '120.01', 2), 'ACCOUNT_BALANCE'),
    c('an amount in euro that is two amounts', 'month', set('CurrencyAmount', '100.01'), 'AMOUNT_IN_EURO'),
    c('a wrong net total', 'month', set('NetTotal', '199.99'), 'INVOICE_NET_TOTAL'),
    c('a wrong gross total', 'month', set('GrossTotal', '200.00'), 'INVOICE_GROSS_TOTAL'),
];

const CODES: RuleCase[] = [
    c('an account of no list', 'month', everywhere('AccountID', '702', '888'), 'CODE_ACCOUNT'),
    c('the account of empty sections in a full one', 'month', set('AccountID', '998', 3), 'CODE_ACCOUNT', 'ACCOUNT_MAPPING', 'REFERENCE_ACCOUNT', 'DOUBT_PARTY_ACCOUNT_NOT_LISTED'),
    c('a tax code of no list', 'month', everywhere('TaxCode', '100211', '100999'), 'CODE_TAX'),
    c('a tax code of another type', 'month', set('TaxType', '110', 6), 'CODE_TAX'),
    c('a unit of no list', 'month', everywhere('InvoiceUOM', 'H87', 'БРОЙ'), 'CODE_UNIT'),
    c('a commodity code of another year', 'month', set('ProductCommodityCode', '84713010'), 'CODE_COMMODITY'),
    c('a commodity code on a service', 'month', set('GoodsServicesID', '02'), 'PRODUCT_SERVICE_COMMODITY'),
    c('neither goods nor service', 'month', set('GoodsServicesID', '03'), 'CODE_GOODS_SERVICES'),
    c('an invoice type of no list', 'month', set('InvoiceType', '99'), 'CODE_INVOICE_TYPE'),
    c('a currency of no list', 'month', set('CurrencyCode', 'XXA'), 'CODE_CURRENCY'),
    c('a country of no list', 'month', set('Country', 'ZZ'), 'CODE_COUNTRY'),
    c('an area of no list', 'month', before('Country', '<Region>BG-99</Region>'), 'CODE_REGION'),
    c('a VAT status of no list', 'month', set('TaxType', '999999'), 'CODE_VAT_STATUS'),
    c('a payment method of no list', 'month', set('PaymentMethod', '77'), 'CODE_PAYMENT_METHOD', 'CODE_PAYMENT_PAIR'),
    c('a payment mechanism of another method', 'month', set('PaymentMechanism', '10'), 'CODE_PAYMENT_PAIR'),
    c('a payment mechanism of no list', 'month', set('PaymentMechanism', '999'), 'CODE_PAYMENT_MECHANISM'),
    c('an IBAN too short', 'month', set('IBANNumber', 'BG92TEST9999101234567'), 'CODE_IBAN'),
    c('an IBAN with a wrong check', 'month', set('IBANNumber', 'BG93TEST99991012345678'), 'DOUBT_IBAN_CHECK_DIGITS'),
    c('a kind of stock of no list', 'demand', set('ProductType', '99'), 'CODE_INVENTORY_TYPE'),
    c('a stock movement of no list', 'demand', set('MovementType', '999', 3), 'CODE_MOVEMENT_TYPE', 'REFERENCE_MOVEMENT_TYPE'),
    c('an asset movement of no list', 'year', set('AssetTransactionType', '11'), 'CODE_ASSET_TRANSACTION_TYPE'),
    c('a valuation method in other words', 'month', after('ProductCommodityCode', '<ValuationMethod>Средна</ValuationMethod>'), 'CODE_VALUATION_METHOD'),
    c('a rate as a fraction', 'month', set('TaxPercentage', '0.2'), 'DOUBT_TAX_PERCENTAGE'),
];

const PARTIES: RuleCase[] = [
    c('a customer without a prefix', 'month', everywhere('CustomerID', '10999999970', '999999970'), 'PARTY_ID_FORM'),
    c('a customer as a VAT number', 'month', everywhere('CustomerID', '10999999970', '10BG999999970'), 'PARTY_ID_FORM'),
    c('a Greek customer as GR', 'month', everywhere('CustomerID', '10999999970', '11GR123456789'), 'PARTY_ID_FORM'),
    c('a Greek customer as EL', 'month', everywhere('CustomerID', '10999999970', '11EL123456789')),
    c('a customer of a third country', 'month', everywhere('CustomerID', '10999999970', '12GB123456789')),
    c('a German customer as a third country', 'month', everywhere('CustomerID', '10999999970', '12DE123456789'), 'PARTY_ID_FORM'),
    c('a private person', 'month', everywhere('CustomerID', '10999999970', '130000000000')),
    c('a private person with a wrong check digit', 'month', everywhere('CustomerID', '10999999970', '130000000001'), 'DOUBT_PERSONAL_NUMBER_CHECK_DIGIT'),
    c('a private person as a company', 'month', everywhere('CustomerID', '10999999970', '100000000000'), 'DOUBT_PARTY_ID_PERSON'),
    c('a company with a wrong check digit', 'month', everywhere('CustomerID', '10999999970', '10999999971'), 'DOUBT_EIK_CHECK_DIGIT'),
    c('a customer nobody listed', 'month', set('CustomerID', '10999999963'), 'REFERENCE_CUSTOMER'),
    c('a supplier nobody listed', 'month', set('SupplierID', '10999999963'), 'REFERENCE_SUPPLIER'),
    c('no party as two zeros', 'month', all(set('CustomerID', '0', 10), set('SupplierID', '0', 10)), 'DOUBT_NO_PARTY'),
    c('two parties on one line', 'month', set('CustomerID', '10999999970', 3), 'DOUBT_TWO_PARTIES'),
];

const REFERENCES: RuleCase[] = [
    c('an own account nobody listed', 'month', set('TaxpayerAccountID', '304/1', 9), 'REFERENCE_ACCOUNT', 'ACCOUNT_BALANCE'),
    c('an own account on another published one', 'month', set('AccountID', '401', 11), 'ACCOUNT_MAPPING'),
    c('an own account listed twice', 'month', twice('Account', 2), 'ACCOUNT_TWICE'),
    c('a product nobody listed', 'month', set('ProductCode', 'P-002', 2), 'REFERENCE_PRODUCT'),
    c('a product listed twice', 'month', twice('Product'), 'PRODUCT_TWICE'),
    c('a unit nobody listed', 'month', set('UnitOfMeasure', 'KGM'), 'REFERENCE_UNIT'),
    c('a unit listed twice', 'month', twice('UOMTableEntry'), 'UNIT_TWICE'),
    c('a factor between a unit and itself', 'month', set('UOMToUOMBaseConversionFactor', '2'), 'PRODUCT_UNIT_FACTOR'),
    c('a tax code nobody listed', 'month', set('TaxCode', '100213'), 'REFERENCE_TAX'),
    c('a tax code listed twice', 'month', twice('TaxCodeDetails'), 'TAX_TWICE'),
    c('an invoice of a transaction not in the ledger', 'month', set('TransactionID', 'T-9', 5), 'REFERENCE_TRANSACTION'),
    c('a payment of a transaction not in the ledger', 'month', set('TransactionID', 'T-9', 6), 'REFERENCE_TRANSACTION'),
    c('an analysis nobody listed', 'month', after('TaxpayerAccountID', '<Analysis><AnalysisType>CC</AnalysisType><AnalysisID>1</AnalysisID></Analysis>', 9), 'DOUBT_ANALYSIS_NOT_LISTED'),
    c('a tax on an invoice that is not VAT', 'month', all(
        after('TaxTableEntry', '<TaxTableEntry><TaxType>200</TaxType><Description>Акциз</Description><TaxCodeDetails><TaxCode>200010</TaxCode><Description>Акциз</Description><TaxPercentage>20</TaxPercentage><BaseRate>1.00</BaseRate><Country>BG</Country></TaxCodeDetails></TaxTableEntry>', 2),
        onInvoice(all(set('TaxType', '200'), set('TaxCode', '200010'))),
    ), 'INVOICE_TAX_NOT_VAT'),
    c('a movement type nobody listed', 'demand', drop('MovementTypeTableEntry', 2), 'REFERENCE_MOVEMENT_TYPE'),
    c('an asset nobody listed', 'year', set('AssetID', 'A-003', 3), 'REFERENCE_ASSET'),
    c('an asset listed twice', 'year', twice('Asset', 2), 'ASSET_TWICE'),
];

const DATES_AND_EMPTY: RuleCase[] = [
    c('a transaction of another month', 'month', set('Period', '2'), 'TRANSACTION_PERIOD'),
    c('a posting of another month', 'month', set('GLPostingDate', '2027-02-01'), 'DOUBT_POSTING_DATE'),
    c('an invoice of an earlier month', 'month', set('InvoiceDate', '2026-12-30')),
    c('an invoice of a later month', 'month', set('InvoiceDate', '2027-02-01'), 'DOUBT_INVOICE_DATE'),
    c('a payment of another month', 'month', set('TransactionDate', '2027-02-01', 5), 'DOUBT_PAYMENT_DATE'),
    c('a stock movement of another month', 'demand', set('MovementDate', '2027-02-01'), 'DOUBT_MOVEMENT_DATE'),
    c('an asset movement of another year', 'year', set('AssetTransactionDate', '2025-12-31'), 'DOUBT_ASSET_DATE'),
    c('one transaction number twice', 'month', set('TransactionID', 'T-1', 3), 'DOUBT_TRANSACTION_TWICE'),
    c('a mandatory text that is empty', 'month', set('AccountDescription', ''), 'EMPTY_TEXT'),
    c('a mandatory text of spaces', 'month', set('Description', '  ', 6), 'EMPTY_TEXT'),
    c('an asset in use without a plan', 'year', drop('StartUpDate'), 'ASSET_START_DATE'),
    c('category 0 beside a tax plan that is not zero', 'year', set('CategoryTaxDepreciable', '0'), 'ASSET_TAX_PLAN_NOT_ZERO'),
    c('the record of an empty section twice', 'empty', twice('Invoice'), 'EMPTY_RECORD_AMONG_OTHERS', 'DOUBT_PARTY_ACCOUNT_NOT_LISTED'),
    c('a customer that stands for none', 'empty', set('CustomerID', '0'), 'DOUBT_EMPTY_RECORD_NOT_PUBLISHED', 'DOUBT_PARTY_ACCOUNT_NOT_LISTED'),
    c('an invoice with the period of another month', 'month', onInvoice(before('InvoiceDate', '<Period>2</Period><PeriodYear>2027</PeriodYear>')), 'DOUBT_INVOICE_PERIOD'),
    c('a sale to a supplier', 'month', onInvoice(all(swapFirst('CustomerInfo', 'SupplierInfo'), swapFirst('CustomerID', 'SupplierID'), set('SupplierID', '10999999988'))), 'DOUBT_INVOICE_PARTY'),
    c('an invoice to nobody', 'month', onInvoice(set('CustomerID', '0')), 'DOUBT_INVOICE_NO_PARTY'),
    c('a total right only with signs', 'month', onInvoice(all(set('DebitCreditIndicator', 'C'), set('NetTotal', '-200.00'))), 'DOUBT_TOTAL_SIGNS', 'SECTION_TOTAL'),
    c('a place to fetch the schema from', 'month', swapText('<nsSAFT:AuditFile ', '<nsSAFT:AuditFile xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="mf:nra:dgti:dxxxx:declaration:v1 saft.xsd" '), 'DOUBT_SCHEMA_LOCATION'),
    c('a tax class in other words', 'year', set('ValuationClass', 'ДМА', 2), 'CODE_ASSET_TAX_CLASS'),
];

export const RULE_CASES: readonly RuleCase[] = [...IDENTITY, ...TOTALS, ...CODES, ...PARTIES, ...REFERENCES, ...DATES_AND_EMPTY];
