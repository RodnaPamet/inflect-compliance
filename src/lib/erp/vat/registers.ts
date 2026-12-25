/**
 * From tax entries to register rows and return boxes (Inflect Business P17.1,
 * P17.2). Pure: the crosswalk is the ruleset's, and this module only applies
 * it. Amounts are integers in the period's own currency.
 */
import { vatOf } from '../routing';
import {
    PURCHASE_AMOUNT_FIELDS, RETURN_BOXES, SALES_AMOUNT_FIELDS, isOtherMemberStateVat, taxCodeOn,
    type ErpTaxCodeRule, type ErpTaxDeduction, type ErpTaxRegister, type ErpTaxRuleset, type PurchaseField, type ReturnBox,
    type ReturnBoxes, type SalesField,
} from './ruleset';

/** One line of a tax entry: a base and its tax under one code. */
export interface TaxLine {
    readonly taxCode: string;
    readonly baseMinor: number;
    readonly vatMinor: number;
    readonly deduction: ErpTaxDeduction | null;
}

/** Who the other side is, as known on the tax point and never read again. */
export interface TaxCounterparty {
    /** The VAT number with its prefix, or null. */
    readonly vatNumber: string | null;
    /** A Bulgarian company number, for a local party that is not registered. */
    readonly companyNumber: string | null;
    readonly legalName: string;
    /** ISO country. */
    readonly countryCode: string;
}

/** An entry as the package builder reads it. */
export interface TaxEntryFacts {
    readonly id: string;
    readonly sourceKind: 'SALES_DOCUMENT' | 'SUPPLIER_BILL' | 'MANUAL';
    readonly sourceId: string;
    readonly register: ErpTaxRegister;
    readonly documentCode: string;
    readonly documentNumber: string;
    readonly documentDay: string;
    readonly taxPointDay: string;
    /** The period the document belongs to by its own dates. */
    readonly originPeriodCode: string;
    /** The period it is reported in. */
    readonly periodCode: string;
    readonly counterparty: TaxCounterparty;
    readonly subject: string;
    readonly lines: readonly TaxLine[];
}

export type SalesCells = Partial<Record<SalesField, number>>;
export type PurchaseCells = Partial<Record<PurchaseField, number>>;

/** One register row: the entry's identity and its amount columns. */
export interface RegisterRow<Cells> {
    readonly row: number;
    readonly entryId: string;
    readonly documentCode: string;
    readonly documentNumber: string;
    readonly documentDay: string;
    readonly counterpartyId: string;
    readonly counterpartyName: string;
    readonly subject: string;
    readonly cells: Cells;
}

/** The fixed id the file rules give a foreign party with no VAT number, or a person with none on the document. */
export const NO_IDENTIFIER = '999999999999999';

export function counterpartyIdOf(party: TaxCounterparty): string {
    if (party.vatNumber) return party.vatNumber;
    if (party.countryCode === 'BG' && party.companyNumber) return party.companyNumber;
    return NO_IDENTIFIER;
}

/** Why a line cannot be reported as written. */
export type TaxLineProblem =
    | 'CODE_NOT_IN_FORCE' | 'DOCUMENT_CODE_NOT_ALLOWED' | 'TAX_DOES_NOT_FOLLOW_RATE' | 'TAX_NOT_EXPECTED' | 'DEDUCTION_MISSING'
    | 'DEDUCTION_NOT_EXPECTED' | 'EU_VAT_NUMBER_MISSING' | 'WRONG_REGISTER' | 'BASE_NOT_EXPECTED';

/** At most one cent of rounding difference per line between the stated tax and the rate. */
export const TAX_ROUNDING_TOLERANCE_MINOR = 1;

/** What is wrong with one line, under the rule in force on the tax point. */
export function taxLineProblems(
    ruleset: ErpTaxRuleset, line: TaxLine,
    at: { readonly taxPointDay: string; readonly documentCode: string; readonly register: ErpTaxRegister; readonly vatNumber: string | null },
): TaxLineProblem[] {
    const rule = taxCodeOn(ruleset, line.taxCode, at.taxPointDay);
    if (!rule) return ['CODE_NOT_IN_FORCE'];
    const problems: TaxLineProblem[] = [];
    if (rule.register !== at.register) problems.push('WRONG_REGISTER');
    if (!rule.documentCodes.includes(at.documentCode)) problems.push('DOCUMENT_CODE_NOT_ALLOWED');
    if (rule.code === 'ADJ_ANNUAL_CREDIT') {
        if (line.baseMinor !== 0) problems.push('BASE_NOT_EXPECTED');
    } else if (rule.code === 'OUT_VOIDED') {
        if (line.baseMinor !== 0 || line.vatMinor !== 0) problems.push('BASE_NOT_EXPECTED');
    } else if (rule.rateBp === null) {
        if (line.vatMinor !== 0) problems.push('TAX_NOT_EXPECTED');
    } else if (Math.abs(vatOf(line.baseMinor, rule.rateBp) - line.vatMinor) > TAX_ROUNDING_TOLERANCE_MINOR) {
        problems.push('TAX_DOES_NOT_FOLLOW_RATE');
    }
    if (rule.deductions.length > 0 && (line.deduction === null || !rule.deductions.includes(line.deduction))) problems.push('DEDUCTION_MISSING');
    if (rule.deductions.length === 0 && line.deduction !== null) problems.push('DEDUCTION_NOT_EXPECTED');
    if (rule.needsEuVat && !isOtherMemberStateVat(at.vatNumber)) problems.push('EU_VAT_NUMBER_MISSING');
    return problems;
}

function add<K extends string>(cells: Partial<Record<K, number>>, field: K, amount: number): void {
    cells[field] = (cells[field] ?? 0) + amount;
}

/** The base columns inside the register's own total of taxable bases (column 9). */
const TAXABLE_BASES: ReadonlySet<SalesField> = new Set(['02-11', '02-12', '02-13', '02-14', '02-15', '02-16', '02-26']);

function addSales(cells: SalesCells, rule: ErpTaxCodeRule, line: TaxLine): void {
    if (!rule.sales) return;
    if (rule.code === 'OUT_VOIDED') {
        add(cells, '02-10', 0);
        return;
    }
    add(cells, rule.sales.base, line.baseMinor);
    if (TAXABLE_BASES.has(rule.sales.base)) add(cells, '02-10', line.baseMinor);
    if (rule.sales.vat) {
        add(cells, rule.sales.vat, line.vatMinor);
        add(cells, '02-20', line.vatMinor);
    }
}

function addPurchases(cells: PurchaseCells, rule: ErpTaxCodeRule, line: TaxLine): void {
    if (!rule.purchases) return;
    if (rule.code === 'ADJ_ANNUAL_CREDIT') {
        add(cells, '03-43', line.vatMinor);
    } else if (line.deduction === 'FULL') {
        add(cells, '03-31', line.baseMinor);
        add(cells, '03-41', line.vatMinor);
    } else if (line.deduction === 'PARTIAL') {
        add(cells, '03-32', line.baseMinor);
        add(cells, '03-42', line.vatMinor);
    } else {
        add(cells, '03-30', line.baseMinor + line.vatMinor);
    }
}

export interface Registers {
    readonly sales: readonly RegisterRow<SalesCells>[];
    readonly purchases: readonly RegisterRow<PurchaseCells>[];
}

/** One order for the same entries, whatever order they were read in. */
export function sortEntries(entries: readonly TaxEntryFacts[]): TaxEntryFacts[] {
    const key = (e: TaxEntryFacts) => [e.documentDay, e.documentCode, e.documentNumber, e.id].join('\u0001');
    return [...entries].sort((a, b) => (key(a) < key(b) ? -1 : 1));
}

/** The two registers of a period. A reverse-charge entry gives a row in each. */
export function buildRegisters(ruleset: ErpTaxRuleset, entries: readonly TaxEntryFacts[]): Registers {
    const sales: RegisterRow<SalesCells>[] = [];
    const purchases: RegisterRow<PurchaseCells>[] = [];
    for (const entry of sortEntries(entries)) {
        const salesCells: SalesCells = {};
        const purchaseCells: PurchaseCells = {};
        for (const line of entry.lines) {
            const rule = taxCodeOn(ruleset, line.taxCode, entry.taxPointDay);
            if (!rule) continue;
            addSales(salesCells, rule, line);
            addPurchases(purchaseCells, rule, line);
        }
        const identity = {
            entryId: entry.id, documentCode: entry.documentCode, documentNumber: entry.documentNumber, documentDay: entry.documentDay,
            counterpartyId: counterpartyIdOf(entry.counterparty), counterpartyName: entry.counterparty.legalName, subject: entry.subject,
        };
        if (Object.keys(salesCells).length > 0) sales.push({ row: sales.length + 1, ...identity, cells: salesCells });
        if (Object.keys(purchaseCells).length > 0) purchases.push({ row: purchases.length + 1, ...identity, cells: purchaseCells });
    }
    return { sales, purchases };
}

/** How the period's result is settled, chosen by the preparer. */
export interface TaxSettlement {
    /** The part of the tax due that is set off (box 70). */
    readonly offsetMinor: number;
    /** Which box a refund goes to. */
    readonly refundRoute: '80' | '81' | '82';
}
export const DEFAULT_SETTLEMENT: TaxSettlement = { offsetMinor: 0, refundRoute: '80' };

/** An amount times a coefficient in basis points, rounded half away from zero to the cent. */
export function partialCreditOf(vatMinor: number, coefficientBp: number): number {
    return vatOf(vatMinor, coefficientBp);
}

function columnTotal(registers: Registers, field: SalesField | PurchaseField): number {
    let total = 0;
    for (const row of registers.sales) total += row.cells[field as SalesField] ?? 0;
    for (const row of registers.purchases) total += row.cells[field as PurchaseField] ?? 0;
    return total;
}

/** Every box of the return, summed from the registers. */
export function buildBoxes(registers: Registers, coefficientBp: number, settlement: TaxSettlement): ReturnBoxes {
    const summed = Object.fromEntries(
        RETURN_BOXES.map(({ box, from }) => [box, from.reduce((sum, field) => sum + columnTotal(registers, field), 0)]),
    ) as Record<ReturnBox, number>;
    const credit = summed['41'] + partialCreditOf(summed['42'], coefficientBp) + summed['43'];
    const result = summed['20'] - credit;
    const due = result >= 0 ? result : 0;
    const refund = result < 0 ? -result : 0;
    return {
        ...summed,
        '40': credit,
        '50': due,
        '60': refund,
        '70': due === 0 ? 0 : settlement.offsetMinor,
        '71': due === 0 ? 0 : due - settlement.offsetMinor,
        '80': settlement.refundRoute === '80' ? refund : 0,
        '81': settlement.refundRoute === '81' ? refund : 0,
        '82': settlement.refundRoute === '82' ? refund : 0,
        coefficientBp,
    };
}

/** The entries behind one box, so a figure always opens to its documents. */
export function entriesOfBox(registers: Registers, box: string): { entryId: string; amountMinor: number }[] {
    const spec = RETURN_BOXES.find((b) => b.box === box);
    if (!spec) return [];
    const out: { entryId: string; amountMinor: number }[] = [];
    for (const row of [...registers.sales, ...registers.purchases]) {
        const cells = row.cells as Partial<Record<string, number>>;
        const amount = spec.from.reduce((sum, field) => sum + (cells[field] ?? 0), 0);
        if (amount !== 0) out.push({ entryId: row.entryId, amountMinor: amount });
    }
    return out;
}

/** Whether all of a row's non-zero amounts carry one sign, as the file rules require. */
export function oneSign(cells: Partial<Record<string, number>>): boolean {
    const values = Object.values(cells).filter((v): v is number => v !== undefined && v !== 0);
    return values.every((v) => v > 0) || values.every((v) => v < 0);
}

export { PURCHASE_AMOUNT_FIELDS, SALES_AMOUNT_FIELDS };
