/**
 * The business rules, over the records of a file the schema accepts.
 *
 * The order of the format puts master files before the ledger and the ledger
 * before documents, so one pass is enough: whatever a record refers to has
 * already been read.
 */
import { amountOf, cents, money, quantity, ZERO } from './amounts';
import type { FindingLog } from './findings';
import type { SaftExpected, Period } from './expected';
import type { RecordSink, SaftNode } from './records';
import { checkCodes } from './rules-codes';
import { RuleContext } from './rules-context';
import { invoice, payment } from './rules-documents';
import { checkHeader, KIND_NAME } from './rules-header';
import { checkBalances, transaction } from './rules-ledger';
import { MASTER_RULES, unpublished } from './rules-masters';
import { asset, assetTransaction, stockEntry, stockMovement } from './rules-stock-assets';

const KIND_OF: Readonly<Record<string, SaftExpected['datasetKind']>> = {
    MasterFilesMonthly: 'MONTHLY', MasterFilesAnnual: 'ANNUAL', MasterFilesOnDemand: 'ON_DEMAND',
};

/** A section that states how many records it has, and what each side adds up to. */
type Counted = { readonly name: string; readonly unit: string; readonly total: string | null; readonly counts: readonly string[] };
const COUNTED: Readonly<Record<string, Counted>> = {
    GeneralLedgerEntries: { name: 'GeneralLedgerEntries', unit: 'transactions', total: 'ledger', counts: ['transactions', 'transactionLines'] },
    SalesInvoices: { name: 'SalesInvoices', unit: 'invoices', total: 'sales', counts: ['salesInvoices'] },
    PurchaseInvoices: { name: 'PurchaseInvoices', unit: 'invoices', total: 'purchases', counts: ['purchaseInvoices'] },
    Payments: { name: 'Payments', unit: 'payment lines', total: 'payments', counts: ['payments', 'paymentLines'] },
    MovementOfGoods: { name: 'MovementOfGoods', unit: 'movement lines', total: null, counts: ['stockMovements', 'stockMovementLines'] },
    AssetTransactions: { name: 'AssetTransactions', unit: 'asset transactions', total: null, counts: ['assetTransactions'] },
};
const COUNT_ELEMENTS = new Set(['NumberOfEntries', 'NumberOfMovementLines', 'NumberOfAssetTransactions']);
const TOTAL_ELEMENTS = new Set(['TotalDebit', 'TotalCredit', 'TotalQuantityReceived', 'TotalQuantityIssued']);

type Section = {
    readonly rule: Counted;
    readonly node: SaftNode;
    readonly path: string;
    readonly stated: Map<string, SaftNode>;
    records: number;
    empties: number;
    counted: number;
    plus: bigint;
    minus: bigint;
};
type Blank = { readonly path: string; readonly name: string; readonly offset: number };

const every = (record: SaftNode, name: string, test: (text: string) => boolean): boolean =>
    record.children.every((one) => (one.name === name ? test(one.text) : every(one, name, test)));
const isZero = (text: string) => cents(text) === ZERO;

/**
 * The one record of a section with nothing to report. НАП publishes it for the
 * ledger, invoices and payments: the account 998 and zeros. For movements and
 * asset transactions it publishes none, so what stands there is a guess.
 */
function isEmptyRecord(record: SaftNode): boolean {
    switch (record.name) {
        case 'Transaction':
        case 'Invoice':
        case 'Payment':
            return every(record, 'AccountID', (text) => text === '998') && every(record, 'Amount', isZero);
        case 'StockMovement':
            return every(record, 'ProductCode', (text) => text === '0') && every(record, 'Quantity', (text) => quantity(text) === ZERO);
        case 'AssetTransaction':
            return record.value('AssetID') === '0' && every(record, 'AssetTransactionAmount', isZero);
        default:
            return false;
    }
}

export class BusinessRules implements RecordSink {
    readonly context: RuleContext;
    private section: Section | null = null;
    private blanks: Blank[] = [];

    constructor(log: FindingLog, expected: SaftExpected, period: Period) {
        this.context = new RuleContext(log, expected.datasetKind, period, expected.taxpayerId);
    }

    blank(path: string, name: string, offset: number): void {
        this.blanks.push({ path, name, offset });
    }

    enter(node: SaftNode, path: string): void {
        const kind = Object.hasOwn(KIND_OF, node.name) ? KIND_OF[node.name] : null;
        if (kind && kind !== this.context.kind) {
            this.context.log.add('ERROR', 'WRONG_KIND', path, node.offset, `The file has the structure of the ${KIND_NAME[kind]} file; the ${KIND_NAME[this.context.kind]} one was asked for.`);
        }
        if (!Object.hasOwn(COUNTED, node.name)) return;
        const rule = COUNTED[node.name];
        for (const name of rule.counts) this.context.count(name, 0);
        this.section = { rule, node, path, stated: new Map(), records: 0, empties: 0, counted: 0, plus: ZERO, minus: ZERO };
    }

    record(record: SaftNode, path: string): void {
        const { context, section } = this;
        context.at(path);
        if (section && (COUNT_ELEMENTS.has(record.name) || TOTAL_ELEMENTS.has(record.name))) {
            section.stated.set(record.name, record);
            return;
        }
        const empty = section !== null && isEmptyRecord(record);
        if (!empty) for (const one of this.blanks) context.log.add('ERROR', 'EMPTY_TEXT', one.path, one.offset, `${one.name} is mandatory and holds no text.`);
        context.blanks = new Set(this.blanks.map((one) => one.offset));
        this.blanks = [];
        if (section) section.records += 1;
        if (section && empty) {
            section.empties += 1;
            if (record.name === 'StockMovement' || record.name === 'AssetTransaction') unpublished(record, context);
            return;
        }
        if (Object.hasOwn(MASTER_RULES, record.name)) MASTER_RULES[record.name](record, context);
        else if (section) this.counted(record, section);
        else if (record.name === 'Header') checkHeader(record, context);
        else if (record.name === 'Asset') asset(record, context);
        else if (record.name === 'PhysicalStockEntry') stockEntry(record, context);
        checkCodes(record, context);
    }

    private counted(record: SaftNode, section: Section): void {
        const { context } = this;
        if (record.name === 'AssetTransaction') {
            assetTransaction(record, context);
            section.counted += 1;
        } else if (record.name === 'StockMovement') {
            const { received, issued, lines } = stockMovement(record, context);
            section.counted += lines;
            section.plus += received;
            section.minus += issued;
        } else {
            const sides = record.name === 'Transaction' ? transaction(record, context)
                : record.name === 'Payment' ? payment(record, context)
                    : invoice(record, context, section.rule.name === 'SalesInvoices');
            section.counted += record.name === 'Payment' ? record.all('PaymentLine').length : 1;
            section.plus += sides.debit;
            section.minus += sides.credit;
        }
    }

    leave(node: SaftNode): void {
        const { section, context } = this;
        if (!section || section.node !== node) return;
        this.section = null;
        const { rule, stated } = section;
        const wrong = (element: SaftNode, code: string, detail: string) =>
            context.log.add('ERROR', code, `${section.path}${element.step()}`, element.offset, detail);

        for (const name of COUNT_ELEMENTS) {
            const element = stated.get(name);
            if (element && BigInt(element.text.trim()) !== BigInt(section.counted)) {
                wrong(element, 'SECTION_COUNT', `${name} is ${element.text.trim()}; ${rule.name} holds ${section.counted} ${rule.unit}.`);
            }
        }
        if (section.empties > 0 && section.records > 1) {
            context.log.add('ERROR', 'EMPTY_RECORD_AMONG_OTHERS', section.path, node.offset, `${rule.name} holds the record of an empty section beside others.`);
        }
        if (rule.total) {
            context.totals[`${rule.total}Debit`] = section.plus.toString();
            context.totals[`${rule.total}Credit`] = section.minus.toString();
            for (const [name, sum] of [['TotalDebit', section.plus], ['TotalCredit', section.minus]] as const) {
                const element = stated.get(name);
                if (element && cents(element.text) !== sum) wrong(element, 'SECTION_TOTAL', `${name} is ${money(cents(element.text))}; the lines of ${rule.name} add up to ${money(sum)}.`);
            }
        }
        this.checkQuantities(section, wrong);
    }

    private checkQuantities(section: Section, wrong: (element: SaftNode, code: string, detail: string) => void): void {
        const received = section.stated.get('TotalQuantityReceived');
        if (received && quantity(received.text) !== section.plus) {
            wrong(received, 'SECTION_TOTAL', `TotalQuantityReceived is ${amountOf(quantity(received.text))}; the incoming lines add up to ${amountOf(section.plus)}.`);
        }
        const issued = section.stated.get('TotalQuantityIssued');
        if (!issued || quantity(issued.text) === section.minus) return;
        if (quantity(issued.text) === -section.minus) {
            this.context.log.add('WARNING', 'DOUBT_QUANTITY_ISSUED_SIGN', `${section.path}/TotalQuantityIssued`, issued.offset, 'TotalQuantityIssued is positive beside outgoing lines that are negative. The published rules can be read either way.');
        } else {
            wrong(issued, 'SECTION_TOTAL', `TotalQuantityIssued is ${amountOf(quantity(issued.text))}; the outgoing lines add up to ${amountOf(section.minus)}.`);
        }
    }

    finish(): void {
        if (this.context.kind === 'MONTHLY') checkBalances(this.context);
    }
}
