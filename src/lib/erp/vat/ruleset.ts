/**
 * The dated Bulgarian VAT ruleset (Inflect Business P17.1): which VAT codes
 * exist, when each applies, which register column and return box it reaches,
 * and where each rule comes from.
 *
 * Pure and client-safe: no database, no network, no hashing (`hash.ts`).
 *
 * Every rule function takes the ruleset as a parameter, so a rule change is
 * tested by passing two dated codes rather than by editing this file. A code is
 * chosen by the document's TAX POINT; a ruleset is chosen by the PERIOD. A
 * period outside `periodsFrom`..`periodsTo` has no ruleset and nothing is
 * prepared for it: a new year is a reviewed change here, never a guess.
 *
 * The rules are the published ones as read on `retrievedOn`, with the
 * confidence of each source stated. They are not an accountant's opinion: a
 * book prepares drafts only, until a person who may approve accounting records
 * a review of this exact ruleset (U10).
 */

/** The sales register's amount columns, by their file field code. */
export const SALES_AMOUNT_FIELDS = [
    '02-10', '02-20', '02-11', '02-21', '02-12', '02-26', '02-22', '02-23', '02-13',
    '02-24', '02-14', '02-15', '02-16', '02-17', '02-18', '02-19', '02-25',
] as const;
export type SalesField = (typeof SALES_AMOUNT_FIELDS)[number];

/** The purchase register's amount columns, by their file field code. */
export const PURCHASE_AMOUNT_FIELDS = ['03-30', '03-31', '03-41', '03-32', '03-42', '03-43', '03-44'] as const;
export type PurchaseField = (typeof PURCHASE_AMOUNT_FIELDS)[number];

export const ERP_TAX_REGISTERS = ['SALES', 'PURCHASES'] as const;
export type ErpTaxRegister = (typeof ERP_TAX_REGISTERS)[number];

export const ERP_TAX_DEDUCTIONS = ['FULL', 'PARTIAL', 'NONE'] as const;
export type ErpTaxDeduction = (typeof ERP_TAX_DEDUCTIONS)[number];

export const ERP_TAX_FAMILIES = [
    'DOMESTIC', 'EXEMPT', 'ZERO_RATED', 'REVERSE_CHARGE', 'INTRA_EU', 'IMPORT', 'ADJUSTMENT',
] as const;
export type ErpTaxFamily = (typeof ERP_TAX_FAMILIES)[number];

/** What a row must be able to show before it may be reported. */
export const ERP_TAX_EVIDENCE = [
    'NONE', 'TRANSPORT', 'EXPORT_DECLARATION', 'CONTRACT', 'CUSTOMS_DECLARATION', 'PROTOCOL', 'ANNUAL_CALCULATION',
] as const;
export type ErpTaxEvidence = (typeof ERP_TAX_EVIDENCE)[number];

export type ErpTaxCodeId =
    | 'OUT_DOM_20' | 'OUT_DOM_9' | 'OUT_EXEMPT' | 'OUT_ZERO_EXPORT' | 'OUT_ZERO_SPECIAL' | 'OUT_EU_GOODS'
    | 'OUT_EU_SERVICE' | 'OUT_OUTSIDE_BG' | 'OUT_VOIDED'
    | 'IN_DOM_20' | 'IN_DOM_9' | 'IN_NO_VAT' | 'IN_EU_GOODS_RC' | 'IN_SERVICE_RC' | 'IN_IMPORT_20'
    | 'ADJ_ANNUAL_CREDIT';

/** A dated tax code. */
export interface ErpTaxCodeRule {
    readonly code: ErpTaxCodeId;
    readonly family: ErpTaxFamily;
    readonly register: ErpTaxRegister;
    /** First and last tax point the code applies to. */
    readonly validFrom: string;
    readonly validTo: string | null;
    /** The rate the tax must follow, in basis points; null when the code carries no computed tax. */
    readonly rateBp: number | null;
    /** The sales register columns the base and tax are written to. */
    readonly sales: { readonly base: SalesField; readonly vat: SalesField | null } | null;
    /** Whether the row is also (or only) in the purchase register, by its deduction right. */
    readonly purchases: boolean;
    /** The deduction rights a person may choose. Empty: the code has none to choose. */
    readonly deductions: readonly ErpTaxDeduction[];
    /** The VIES column the base goes to. */
    readonly vies: 'GOODS' | 'SERVICES' | null;
    /** The document codes the row may carry. */
    readonly documentCodes: readonly string[];
    /** The counterparty must hold a VAT number of another member state on the tax point. */
    readonly needsEuVat: boolean;
    readonly evidence: readonly ErpTaxEvidence[];
    readonly basis: string;
}

const INVOICES = ['01', '02', '03'] as const;

function salesCode(
    code: ErpTaxCodeId, family: ErpTaxFamily, rateBp: number | null, base: SalesField, vat: SalesField | null, basis: string,
    extra: Partial<Pick<ErpTaxCodeRule, 'vies' | 'needsEuVat' | 'evidence' | 'documentCodes'>> = {},
): ErpTaxCodeRule {
    return {
        code, family, register: 'SALES', validFrom: '2025-12-01', validTo: null, rateBp, sales: { base, vat }, purchases: false,
        deductions: [], vies: null, documentCodes: INVOICES, needsEuVat: false, evidence: ['NONE'], basis, ...extra,
    };
}

function purchaseCode(
    code: ErpTaxCodeId, family: ErpTaxFamily, rateBp: number | null, sales: ErpTaxCodeRule['sales'], deductions: readonly ErpTaxDeduction[],
    basis: string, extra: Partial<Pick<ErpTaxCodeRule, 'needsEuVat' | 'evidence' | 'documentCodes'>> = {},
): ErpTaxCodeRule {
    return {
        code, family, register: 'PURCHASES', validFrom: '2025-12-01', validTo: null, rateBp, sales, purchases: true,
        deductions, vies: null, documentCodes: INVOICES, needsEuVat: false, evidence: ['NONE'], basis, ...extra,
    };
}

export interface ErpTaxRuleSource {
    readonly title: string;
    readonly confidence: 'PRIMARY' | 'SECONDARY';
    readonly sha256: string | null;
}

export interface ErpTaxRuleset {
    readonly version: string;
    readonly periodsFrom: string;
    readonly periodsTo: string;
    readonly retrievedOn: string;
    readonly deadlineDay: number;
    readonly rounding: string;
    readonly codes: readonly ErpTaxCodeRule[];
    readonly sources: readonly ErpTaxRuleSource[];
    /** What no official source read could settle, shown to the reviewer. */
    readonly openQuestions: readonly string[];
}

const ALL_DEDUCTIONS: readonly ErpTaxDeduction[] = ['FULL', 'PARTIAL', 'NONE'];

/** The codes of 2026 and 2027: no act in force on 1 January 2027 changes one (see the later ruleset's sources). */
const CODES: readonly ErpTaxCodeRule[] = [
    salesCode('OUT_DOM_20', 'DOMESTIC', 2000, '02-11', '02-21', 'ЗДДС чл. 66 ал. 1'),
    salesCode('OUT_DOM_9', 'DOMESTIC', 900, '02-13', '02-24', 'ЗДДС чл. 66 ал. 2, чл. 66а'),
    salesCode('OUT_EXEMPT', 'EXEMPT', null, '02-19', null, 'ЗДДС глава четвърта'),
    salesCode('OUT_ZERO_EXPORT', 'ZERO_RATED', null, '02-14', null, 'ЗДДС чл. 28 до 37', { evidence: ['EXPORT_DECLARATION', 'TRANSPORT', 'CONTRACT'] }),
    salesCode('OUT_ZERO_SPECIAL', 'ZERO_RATED', null, '02-16', null, 'ЗДДС чл. 140, 146, 173', { evidence: ['CONTRACT'] }),
    salesCode('OUT_EU_GOODS', 'INTRA_EU', null, '02-15', null, 'ЗДДС чл. 7, чл. 53', { vies: 'GOODS', needsEuVat: true, evidence: ['TRANSPORT'] }),
    salesCode('OUT_EU_SERVICE', 'INTRA_EU', null, '02-17', null, 'ЗДДС чл. 21 ал. 2, чл. 125 ал. 2', { vies: 'SERVICES', needsEuVat: true, evidence: ['CONTRACT'] }),
    salesCode('OUT_OUTSIDE_BG', 'ZERO_RATED', null, '02-18', null, 'ЗДДС чл. 69 ал. 2', { evidence: ['CONTRACT'] }),
    salesCode('OUT_VOIDED', 'ADJUSTMENT', null, '02-10', null, 'ППЗДДС чл. 113'),
    purchaseCode('IN_DOM_20', 'DOMESTIC', 2000, null, ALL_DEDUCTIONS, 'ЗДДС чл. 68 до 73'),
    purchaseCode('IN_DOM_9', 'DOMESTIC', 900, null, ALL_DEDUCTIONS, 'ЗДДС чл. 68 до 73'),
    purchaseCode('IN_NO_VAT', 'EXEMPT', null, null, ['NONE'], 'ППЗДДС чл. 113 ал. 1'),
    purchaseCode('IN_EU_GOODS_RC', 'REVERSE_CHARGE', 2000, { base: '02-12', vat: '02-22' }, ALL_DEDUCTIONS, 'ЗДДС чл. 84, чл. 117', { documentCodes: ['09'], needsEuVat: true, evidence: ['PROTOCOL'] }),
    purchaseCode('IN_SERVICE_RC', 'REVERSE_CHARGE', 2000, { base: '02-26', vat: '02-22' }, ALL_DEDUCTIONS, 'ЗДДС чл. 82 ал. 2, чл. 117', { documentCodes: ['09'], evidence: ['PROTOCOL'] }),
    purchaseCode('IN_IMPORT_20', 'IMPORT', 2000, null, ALL_DEDUCTIONS, 'ЗДДС чл. 90, чл. 71 т. 3', { documentCodes: ['07'], evidence: ['CUSTOMS_DECLARATION'] }),
    purchaseCode('ADJ_ANNUAL_CREDIT', 'ADJUSTMENT', null, null, [], 'ЗДДС чл. 73 ал. 8', { documentCodes: ['09'], evidence: ['ANNUAL_CALCULATION'] }),
];

export const BG_VAT_RULESET: ErpTaxRuleset = {
    version: 'BG-VAT/2026.1',
    periodsFrom: '2025-12',
    periodsTo: '2026-12',
    retrievedOn: '2026-12-22',
    deadlineDay: 14,
    rounding: 'HALF_AWAY_FROM_ZERO_PER_AMOUNT/1',
    codes: CODES,
    sources: [
        { title: 'ППЗДДС, ДВ 101/2006, 6/2010, 110/2013, 25/2020 и 11/2021 (приложения 10 до 15)', confidence: 'PRIMARY', sha256: null },
        { title: 'ППЗДДС приложение 12, дължини на полетата (преглед на lex.bg от 2026-11-24)', confidence: 'SECONDARY', sha256: null },
        { title: 'ЗДДС чл. 124 до 126; ДОПК чл. 22 ал. 7', confidence: 'PRIMARY', sha256: null },
    ],
    openQuestions: [
        'PURCHASE_COLUMN_15_IN_BOX_30',
        'ROUNDING_OF_PARTIAL_CREDIT',
        'VIES_CENTS',
        'CURRENCY_OF_A_2026_CORRECTION_TO_2025',
        'OFFICIAL_SAMPLE_FILES_NOT_AVAILABLE',
    ],
};

/**
 * 2027. The VAT Act's amendment of December 2026 leaves the codes, the
 * columns, the four files and the 14th as they were: the ledgers go and the
 * return is drafted by НАП only from July 2028. The rules' own amendment
 * reworded two fields (01-18 and 02-18), whose place and width are unchanged:
 * both now name every supply made with the right to deduct under чл. 69 ал. 2.
 */
export const BG_VAT_RULESET_2027: ErpTaxRuleset = {
    version: 'BG-VAT/2027.1',
    periodsFrom: '2027-01',
    periodsTo: '2027-12',
    retrievedOn: '2026-12-31',
    deadlineDay: 14,
    rounding: BG_VAT_RULESET.rounding,
    codes: CODES,
    sources: [
        ...BG_VAT_RULESET.sources,
        { title: 'ЗИД на ЗДДС, ДВ 110/2026, § 106: в сила от 1.1.2027, а § 32, § 42 и § 43 от 1.7.2028', confidence: 'PRIMARY', sha256: null },
        { title: 'ЗИД на ППЗДДС, ДВ 116/2026, § 28 до 30: нова формулировка на полета 01-18 и 02-18', confidence: 'PRIMARY', sha256: null },
    ],
    openQuestions: [
        'PURCHASE_COLUMN_15_IN_BOX_30',
        'ROUNDING_OF_PARTIAL_CREDIT',
        'VIES_CENTS',
        'OFFICIAL_SAMPLE_FILES_NOT_AVAILABLE',
        'RULES_AMENDMENT_START_DATE',
        'GROUND_WORDING_ABROAD',
    ],
};

/** The rulesets this build knows, newest last. */
export const ERP_TAX_RULESETS: readonly ErpTaxRuleset[] = [BG_VAT_RULESET, BG_VAT_RULESET_2027];

/** The ruleset that covers a period, or null. */
export function rulesetForPeriod(periodCode: string, rulesets: readonly ErpTaxRuleset[] = ERP_TAX_RULESETS): ErpTaxRuleset | null {
    return [...rulesets].reverse().find((r) => r.periodsFrom <= periodCode && periodCode <= r.periodsTo) ?? null;
}

/** The rule of a code in force on a tax point, or null. */
export function taxCodeOn(ruleset: ErpTaxRuleset, code: string, taxPointDay: string): ErpTaxCodeRule | null {
    return ruleset.codes.find((c) => c.code === code && c.validFrom <= taxPointDay && (c.validTo === null || taxPointDay <= c.validTo)) ?? null;
}

/** The member states whose VAT numbers VIES takes, with each number's shape (without the prefix). */
export const EU_VAT_SHAPES: Readonly<Record<string, RegExp>> = {
    AT: /^U[0-9]{8}$/, BE: /^[01][0-9]{9}$/, CY: /^[0-9]{8}[A-Z]$/, CZ: /^[0-9]{8,10}$/, DE: /^[0-9]{9}$/, DK: /^[0-9]{8}$/,
    EE: /^[0-9]{9}$/, EL: /^[0-9]{9}$/, ES: /^[A-Z0-9][0-9]{7}[A-Z0-9]$/, FI: /^[0-9]{8}$/, FR: /^[A-HJ-NP-Z0-9]{2}[0-9]{9}$/,
    HR: /^[0-9]{11}$/, HU: /^[0-9]{8}$/, IE: /^([0-9][A-Z0-9+*][0-9]{5}[A-Z]{1,2}|[0-9]{7}[A-W][A-I])$/, IT: /^[0-9]{11}$/,
    LT: /^([0-9]{9}|[0-9]{12})$/, LU: /^[0-9]{8}$/, LV: /^[0-9]{11}$/, MT: /^[0-9]{8}$/, NL: /^[0-9]{9}B[0-9]{2}$/, PL: /^[0-9]{10}$/,
    PT: /^[0-9]{9}$/, RO: /^[0-9]{2,10}$/, SE: /^[0-9]{12}$/, SI: /^[0-9]{8}$/, SK: /^[0-9]{10}$/, XI: /^([0-9]{9}|[0-9]{12}|GD[0-9]{3}|HA[0-9]{3})$/,
};

/** The VAT prefix of an ISO country: Greece is `EL`, every other its own code. */
export function vatPrefixOfCountry(countryCode: string): string {
    return countryCode === 'GR' ? 'EL' : countryCode;
}

/** The ISO country of a VAT prefix. Northern Ireland's `XI` is `GB`. */
export function countryOfVatPrefix(prefix: string): string {
    if (prefix === 'EL') return 'GR';
    return prefix === 'XI' ? 'GB' : prefix;
}

/** Whether a prefixed VAT number has the shape of another member state's. */
export function isOtherMemberStateVat(vatNumber: string | null): boolean {
    if (!vatNumber) return false;
    const shape = EU_VAT_SHAPES[vatNumber.slice(0, 2)];
    return shape !== undefined && shape.test(vatNumber.slice(2));
}

/** A Bulgarian VAT number: `BG` and 9 or 10 digits. No official checksum source was read. */
export function isBulgarianVat(vatNumber: string | null): boolean {
    return vatNumber !== null && /^BG[0-9]{9,10}$/.test(vatNumber);
}

/** The treatments this phase does not prepare, each a named refusal. */
export const ERP_TAX_UNSUPPORTED = [
    'TRIANGULATION', 'CALL_OFF_STOCK', 'CASH_ACCOUNTING', 'MARGIN_SCHEME', 'ONE_STOP_SHOP', 'DOMESTIC_REVERSE_CHARGE',
    'PRIVATE_USE', 'BAD_DEBT', 'SPECIAL_SCHEME', 'OTHER',
] as const;
export type ErpTaxUnsupported = (typeof ERP_TAX_UNSUPPORTED)[number];

/** Why a document is not reported, a closed list; a second person confirms each. */
export const ERP_TAX_EXCLUSIONS = ['NOT_A_SUPPLY', 'OUTSIDE_SCOPE', 'DUPLICATE', 'REPORTED_ELSEWHERE', 'BOOKKEEPING_ONLY'] as const;
export type ErpTaxExclusion = (typeof ERP_TAX_EXCLUSIONS)[number];

/** How an entry that reaches a filed period is corrected (ЗДДС чл. 126). */
export const ERP_TAX_CORRECTIONS = ['DISCOVERY_PERIOD', 'REPLACE_BEFORE_DEADLINE', 'WRITTEN_NOTICE'] as const;
export type ErpTaxCorrection = (typeof ERP_TAX_CORRECTIONS)[number];

/** The return's own boxes, in the order the file writes them, with the register columns each sums. */
export const RETURN_BOXES = [
    { box: '01', from: ['02-10'] }, { box: '20', from: ['02-20'] }, { box: '11', from: ['02-11'] }, { box: '21', from: ['02-21'] },
    { box: '12', from: ['02-12', '02-26'] }, { box: '22', from: ['02-22'] }, { box: '23', from: ['02-23'] }, { box: '13', from: ['02-13'] },
    { box: '24', from: ['02-24'] }, { box: '14', from: ['02-14'] }, { box: '15', from: ['02-15'] }, { box: '16', from: ['02-16'] },
    { box: '17', from: ['02-17'] }, { box: '18', from: ['02-18', '02-25'] }, { box: '19', from: ['02-19'] }, { box: '30', from: ['03-30'] },
    { box: '31', from: ['03-31'] }, { box: '41', from: ['03-41'] }, { box: '32', from: ['03-32'] }, { box: '42', from: ['03-42'] },
    { box: '43', from: ['03-43'] },
] as const;
export type SummedBox = (typeof RETURN_BOXES)[number]['box'];
export type ReturnBox = SummedBox | '40' | '50' | '60' | '70' | '71' | '80' | '81' | '82';

/** The return's figures in minor units, and the coefficient in basis points. */
export type ReturnBoxes = Readonly<Record<ReturnBox, number>> & { readonly coefficientBp: number };

/** The document codes, with the registers НАП refuses each in. */
export const DOCUMENT_CODES: Readonly<Record<string, { readonly sales: boolean; readonly purchases: boolean }>> = {
    '01': { sales: true, purchases: true }, '02': { sales: true, purchases: true }, '03': { sales: true, purchases: true },
    '07': { sales: false, purchases: true }, '09': { sales: true, purchases: true },
};
