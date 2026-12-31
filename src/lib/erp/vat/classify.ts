/**
 * How one document becomes register lines (Inflect Business P17.1). Pure.
 *
 * A person names a VAT code for each line of a document. The amounts are the
 * document's own, never typed: what a person decides is how they are treated.
 * A case the rules do not cover is BLOCKED with its reason and holds the
 * period's return until it is decided another way.
 */
import { bgnMinorToEurMinor } from '../books';
import { vatOf, type ErpVatGround } from '../pricing';
import { taxLineProblems, type TaxCounterparty, type TaxLine, type TaxLineProblem } from './registers';
import {
    ERP_TAX_UNSUPPORTED, isBulgarianVat, taxCodeOn,
    type ErpTaxDeduction, type ErpTaxRuleset,
} from './ruleset';

/** Why an entry is blocked: a case the rules do not cover, or something missing. */
export const ERP_TAX_BLOCK_CODES = [
    ...ERP_TAX_UNSUPPORTED, 'FOREIGN_CURRENCY', 'EVIDENCE_MISSING', 'EU_VAT_NUMBER_MISSING', 'SUPPLIER_VAT_NUMBER_MISSING',
] as const;
export type ErpTaxBlockCode = (typeof ERP_TAX_BLOCK_CODES)[number];

export const ERP_TAX_SOURCE_KINDS = ['SALES_DOCUMENT', 'SUPPLIER_BILL', 'MANUAL'] as const;
export type ErpTaxSourceKind = (typeof ERP_TAX_SOURCE_KINDS)[number];

/** A line of the document, in the document's currency, signed by its kind. */
export interface DocumentLine {
    readonly netMinor: number;
    readonly vatRateBp: number;
    /** Why the document charges no VAT on it, when it says. */
    readonly ground?: ErpVatGround;
}

export interface LineChoice {
    readonly lineNo: number;
    readonly taxCode: string;
    readonly deduction: ErpTaxDeduction | null;
}

export interface ClassifyInput {
    readonly ruleset: ErpTaxRuleset;
    readonly register: 'SALES' | 'PURCHASES';
    /** 1 for an invoice or a debit note, -1 for a credit note. */
    readonly sign: 1 | -1;
    readonly documentCurrency: string;
    readonly periodCurrency: string;
    readonly documentCode: string;
    readonly taxPointDay: string;
    readonly counterparty: TaxCounterparty;
    readonly lines: readonly DocumentLine[];
    readonly choices: readonly LineChoice[];
    readonly evidenceCodes: readonly string[];
    readonly supportRef: string | null;
}

export interface LineProblem {
    readonly lineNo: number;
    readonly problem: TaxLineProblem | 'LINE_NOT_CLASSIFIED' | 'LINE_UNKNOWN' | 'MIXED_PROTOCOL';
}

export type Classified =
    | { readonly kind: 'PROBLEMS'; readonly problems: readonly LineProblem[] }
    | { readonly kind: 'BLOCKED'; readonly blockCode: ErpTaxBlockCode; readonly lines: readonly TaxLine[] }
    | { readonly kind: 'LINES'; readonly lines: readonly TaxLine[] };

const EUR_TO_BGN_MICRO = 195583;

/** An amount in the period's currency at the fixed rate, or null for any other currency. */
export function inPeriodCurrency(minor: number, from: string, to: string): number | null {
    if (from === to) return minor;
    if (from === 'BGN' && to === 'EUR') return Number(bgnMinorToEurMinor(BigInt(minor)));
    if (from === 'EUR' && to === 'BGN') {
        const scaled = BigInt(Math.abs(minor)) * BigInt(EUR_TO_BGN_MICRO);
        const rounded = Number((scaled + BigInt(50000)) / BigInt(100000));
        return minor < 0 ? -rounded : rounded;
    }
    return null;
}

/** The code a document line suggests on its own; a zero rate suggests one only when the line says why. */
export function suggestedCode(register: 'SALES' | 'PURCHASES', vatRateBp: number, ground?: ErpVatGround): string | null {
    if (register === 'SALES' && ground === 'SERVICE_TO_EU') return 'OUT_EU_SERVICE';
    if (register === 'SALES' && ground === 'SERVICE_OUTSIDE_EU') return 'OUT_OUTSIDE_BG';
    if (register === 'SALES' && ground?.startsWith('EXEMPT_')) return 'OUT_EXEMPT';
    if (vatRateBp === 2000) return register === 'SALES' ? 'OUT_DOM_20' : 'IN_DOM_20';
    if (vatRateBp === 900) return register === 'SALES' ? 'OUT_DOM_9' : 'IN_DOM_9';
    return null;
}

/** Whether every line takes a self-charge protocol (document code 09). */
export function takesProtocol(ruleset: ErpTaxRuleset, choices: readonly LineChoice[], taxPointDay: string): boolean {
    return choices.length > 0 && choices.every((c) => taxCodeOn(ruleset, c.taxCode, taxPointDay)?.family === 'REVERSE_CHARGE');
}

function evidenceMissing(input: ClassifyInput): boolean {
    return input.choices.some((choice) => {
        const wanted = (taxCodeOn(input.ruleset, choice.taxCode, input.taxPointDay)?.evidence ?? []).filter((e) => e !== 'NONE');
        if (wanted.length === 0) return false;
        return !input.supportRef || !wanted.some((e) => input.evidenceCodes.includes(e));
    });
}

export function classifyDocument(input: ClassifyInput): Classified {
    const problems: LineProblem[] = [];
    const chosen = new Map<number, LineChoice>();
    for (const choice of input.choices) {
        if (choice.lineNo < 1 || choice.lineNo > input.lines.length || chosen.has(choice.lineNo)) {
            problems.push({ lineNo: choice.lineNo, problem: 'LINE_UNKNOWN' });
        }
        chosen.set(choice.lineNo, choice);
    }
    input.lines.forEach((_, index) => {
        if (!chosen.has(index + 1)) problems.push({ lineNo: index + 1, problem: 'LINE_NOT_CLASSIFIED' });
    });
    const families = new Set([...chosen.values()].map((c) => taxCodeOn(input.ruleset, c.taxCode, input.taxPointDay)?.family === 'REVERSE_CHARGE'));
    if (families.size > 1) problems.push({ lineNo: 0, problem: 'MIXED_PROTOCOL' });
    if (problems.length > 0) return { kind: 'PROBLEMS', problems };

    if (inPeriodCurrency(0, input.documentCurrency, input.periodCurrency) === null) {
        return { kind: 'BLOCKED', blockCode: 'FOREIGN_CURRENCY', lines: [] };
    }
    let blockCode: ErpTaxBlockCode | null = evidenceMissing(input) ? 'EVIDENCE_MISSING' : null;
    const lines = input.lines.map((line, index): TaxLine => {
        const choice = chosen.get(index + 1) as LineChoice;
        const rule = taxCodeOn(input.ruleset, choice.taxCode, input.taxPointDay);
        const net = line.netMinor * input.sign;
        const baseMinor = inPeriodCurrency(net, input.documentCurrency, input.periodCurrency) as number;
        // A self-charged tax is ours to compute; every other is the document's.
        const vatMinor = rule?.family === 'REVERSE_CHARGE' && rule.rateBp !== null
            ? vatOf(baseMinor, rule.rateBp)
            : inPeriodCurrency(vatOf(net, line.vatRateBp), input.documentCurrency, input.periodCurrency) as number;
        const taxLine: TaxLine = { taxCode: choice.taxCode, baseMinor, vatMinor, deduction: choice.deduction };
        for (const problem of taxLineProblems(input.ruleset, taxLine, {
            taxPointDay: input.taxPointDay, documentCode: input.documentCode, register: input.register, vatNumber: input.counterparty.vatNumber,
        })) {
            if (problem === 'EU_VAT_NUMBER_MISSING') blockCode = blockCode ?? 'EU_VAT_NUMBER_MISSING';
            else problems.push({ lineNo: index + 1, problem });
        }
        if (rule?.family === 'REVERSE_CHARGE' && line.vatRateBp !== 0) problems.push({ lineNo: index + 1, problem: 'TAX_NOT_EXPECTED' });
        if (rule && rule.register === 'PURCHASES' && rule.family === 'DOMESTIC' && !isBulgarianVat(input.counterparty.vatNumber)) {
            blockCode = blockCode ?? 'SUPPLIER_VAT_NUMBER_MISSING';
        }
        return taxLine;
    });
    if (problems.length > 0) return { kind: 'PROBLEMS', problems };
    return blockCode ? { kind: 'BLOCKED', blockCode, lines } : { kind: 'LINES', lines };
}

/** The line of a voided document: its number is listed and every amount is zero. */
export const VOIDED_LINES: readonly TaxLine[] = [{ taxCode: 'OUT_VOIDED', baseMinor: 0, vatMinor: 0, deduction: null }];
