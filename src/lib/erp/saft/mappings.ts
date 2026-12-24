/**
 * How the company's own codes answer to НАП's (Inflect Business P19). Pure.
 *
 * A mapping is an accountant's decision. What stands here only SUGGESTS one,
 * and says why; a suggestion is never used in a file until a person has set
 * it. A code with no mapping blocks the packet, by name.
 */
import { nraAccountName } from './codes-accounts';
import { saftTaxCode } from './codes-tax';
import { SAFT_PIECE, SAFT_TAX_CATEGORIES, SAFT_VALUATION_CLASSES, SERVICE_COMMODITY_CODE, type SaftValuationClass } from './codes';

export const SAFT_MAPPING_KINDS = ['ACCOUNT', 'UNIT', 'VAT_TREATMENT', 'ITEM_COMMODITY', 'ASSET_CATEGORY'] as const;
export type SaftMappingKind = (typeof SAFT_MAPPING_KINDS)[number];

export const SAFT_ACCOUNT_TYPES = ['Active', 'Passive', 'Bifunctional'] as const;
export type SaftAccountType = (typeof SAFT_ACCOUNT_TYPES)[number];

/** `accountType` only for an account, `valuationClass` only for an asset class. */
export interface SaftMappingDetail {
    readonly accountType?: SaftAccountType;
    readonly valuationClass?: SaftValuationClass;
}

export type SaftSuggestionReason = 'SAME_CODE' | 'PARENT_CODE' | 'CONTROL_ACCOUNT' | 'SAME_NAME' | 'TAX_TREATMENT' | 'SERVICE' | 'TAX_CATEGORY';

export interface SaftSuggestion {
    readonly targetCode: string;
    readonly detail: SaftMappingDetail | null;
    readonly reason: SaftSuggestionReason;
}

/** One of our codes that a file has to translate. */
export type SaftMappingSubject =
    | { readonly kind: 'ACCOUNT'; readonly key: string; readonly label: string; readonly nature: string; readonly controlKind: string }
    | { readonly kind: 'UNIT'; readonly key: string; readonly label: string }
    | { readonly kind: 'VAT_TREATMENT'; readonly key: string; readonly label: string }
    | { readonly kind: 'ITEM_COMMODITY'; readonly key: string; readonly label: string; readonly itemKind: string }
    | { readonly kind: 'ASSET_CATEGORY'; readonly key: string; readonly label: string; readonly taxCategory: string; readonly costAccount: string };

/**
 * Our VAT treatment to НАП's tax code. A purchase is asked with how much of
 * its tax is deducted, because НАП has a code for each. `IN_…:SALE` is the
 * other half of a purchase the company taxes itself: it stands in the sales
 * register too.
 */
const VAT_TARGETS: Readonly<Record<string, string>> = {
    OUT_DOM_20: '100211', OUT_DOM_9: '100213', OUT_ZERO_EXPORT: '100214', OUT_EU_GOODS: '100215', OUT_ZERO_SPECIAL: '100216',
    OUT_EU_SERVICE: '100217', OUT_OUTSIDE_BG: '100218', OUT_EXEMPT: '100219',
    IN_NO_VAT: '100330', 'IN_EU_GOODS_RC:SALE': '100212', 'IN_SERVICE_RC:SALE': '100226', ADJ_ANNUAL_CREDIT: '100242',
    ...Object.fromEntries(['IN_DOM_20', 'IN_DOM_9', 'IN_EU_GOODS_RC', 'IN_SERVICE_RC', 'IN_IMPORT_20'].flatMap((code) => [
        [`${code}:FULL`, '100331'], [`${code}:PARTIAL`, '100332'], [`${code}:NONE`, '100330'],
    ])),
};

export const SAFT_VAT_KEYS: readonly string[] = Object.keys(VAT_TARGETS);

/** The treatments whose purchase is taxed by the buyer. */
export const SELF_ASSESSED: ReadonlySet<string> = new Set(['IN_EU_GOODS_RC', 'IN_SERVICE_RC']);

export function saftVatKey(taxCode: string, deduction: string | null): string {
    const keyed = `${taxCode}:${deduction ?? 'NONE'}`;
    return keyed in VAT_TARGETS ? keyed : taxCode;
}

const UNIT_WORDS: Readonly<Record<string, string>> = {
    'бр': SAFT_PIECE, 'брой': SAFT_PIECE, 'броя': SAFT_PIECE, pcs: SAFT_PIECE, pc: SAFT_PIECE, piece: SAFT_PIECE, ea: SAFT_PIECE,
    'кг': 'KGM', kg: 'KGM', 'г': 'GRM', 'гр': 'GRM', 'т': 'TNE', 'тон': 'TNE', 'л': 'LTR', 'литър': 'LTR', l: 'LTR',
    'м': 'MTR', 'метър': 'MTR', m: 'MTR', 'км': 'KMT', km: 'KMT', 'м2': 'MTK', 'кв.м': 'MTK', m2: 'MTK', 'м3': 'MTQ', 'куб.м': 'MTQ', m3: 'MTQ',
    'час': 'HUR', 'ч': 'HUR', hour: 'HUR', h: 'HUR', 'ден': 'DAY', day: 'DAY', 'месец': 'MON', 'мес': 'MON', month: 'MON', 'комплект': 'SET', 'к-т': 'SET', set: 'SET',
};

const ROMAN: Readonly<Record<string, string>> = { I: '1', II: '2', III: '3', IV: '4', V: '5', VI: '6', VII: '7' };

function suggestAccount(s: Extract<SaftMappingSubject, { kind: 'ACCOUNT' }>): SaftSuggestion | null {
    if (nraAccountName(s.key)) return { targetCode: s.key, detail: null, reason: 'SAME_CODE' };
    const digits = /^[1-9][0-9]*/.exec(s.key)?.[0] ?? '';
    for (let n = Math.min(digits.length, 5); n >= 3; n -= 1) {
        const parent = digits.slice(0, n);
        if (nraAccountName(parent)) return { targetCode: parent, detail: null, reason: 'PARENT_CODE' };
    }
    const byControl: Readonly<Record<string, string>> = { RECEIVABLE: '411', PAYABLE: '401', BANK: '503', VAT: s.nature === 'CREDIT' ? '4532' : '4531' };
    const target = byControl[s.controlKind];
    return target ? { targetCode: target, detail: null, reason: 'CONTROL_ACCOUNT' } : null;
}

const unitWord = (text: string) => text.toLowerCase().replace(/\s+/g, '').replace(/\.$/, '');

/** What a plain rule would set for one of our codes, or null when no rule can say. */
export function suggestSaftMapping(subject: SaftMappingSubject, isUnit: (code: string) => boolean): SaftSuggestion | null {
    switch (subject.kind) {
        case 'ACCOUNT': return suggestAccount(subject);
        case 'UNIT': {
            const named = UNIT_WORDS[unitWord(subject.key)] ?? UNIT_WORDS[unitWord(subject.label)];
            if (named) return { targetCode: named, detail: null, reason: 'SAME_NAME' };
            return isUnit(subject.key.toUpperCase()) ? { targetCode: subject.key.toUpperCase(), detail: null, reason: 'SAME_CODE' } : null;
        }
        case 'VAT_TREATMENT': {
            const target = VAT_TARGETS[subject.key];
            return target ? { targetCode: target, detail: null, reason: 'TAX_TREATMENT' } : null;
        }
        // Goods need a customs classification, which no rule can give.
        case 'ITEM_COMMODITY': return subject.itemKind === 'SERVICE' ? { targetCode: SERVICE_COMMODITY_CODE, detail: null, reason: 'SERVICE' } : null;
        case 'ASSET_CATEGORY': {
            const target = ROMAN[subject.taxCategory];
            if (!target) return null;
            const valuationClass: SaftValuationClass = subject.costAccount.startsWith('21') ? 'Нематериални' : subject.costAccount.startsWith('22') ? 'Финансови' : 'Материални';
            return { targetCode: target, detail: { valuationClass }, reason: 'TAX_CATEGORY' };
        }
    }
}

export interface SaftCodeBooks {
    readonly isUnit: (code: string) => boolean;
    readonly isCommodity: (code: string) => boolean;
}

/** Whether НАП's list for this kind holds the code. */
export function isSaftTarget(kind: SaftMappingKind, target: string, books: SaftCodeBooks): boolean {
    switch (kind) {
        case 'ACCOUNT': return nraAccountName(target) !== null;
        case 'UNIT': return books.isUnit(target);
        case 'VAT_TREATMENT': return saftTaxCode(target)?.taxType === '100';
        case 'ITEM_COMMODITY': return target === SERVICE_COMMODITY_CODE || books.isCommodity(target);
        case 'ASSET_CATEGORY': return SAFT_TAX_CATEGORIES.some((c) => c === target);
    }
}

/** The detail as it is stored, or `false` when it does not belong to the kind. An asset class must say what it is. */
export function saftMappingDetail(kind: SaftMappingKind, input: unknown): SaftMappingDetail | null | false {
    const d = (typeof input === 'object' && input !== null ? input : {}) as { accountType?: unknown; valuationClass?: unknown };
    if (kind === 'ACCOUNT' && d.valuationClass === undefined) {
        if (d.accountType === undefined || d.accountType === null) return null;
        const accountType = SAFT_ACCOUNT_TYPES.find((t) => t === d.accountType);
        return accountType ? { accountType } : false;
    }
    if (kind === 'ASSET_CATEGORY' && d.accountType === undefined) {
        const valuationClass = SAFT_VALUATION_CLASSES.find((c) => c === d.valuationClass);
        return valuationClass ? { valuationClass } : false;
    }
    return d.accountType === undefined && d.valuationClass === undefined ? null : false;
}

/** What НАП calls the account: a control account may stand on either side. */
export function accountTypeOf(account: { readonly nature: string; readonly controlKind: string }, detail: SaftMappingDetail | null): SaftAccountType {
    if (detail?.accountType) return detail.accountType;
    if (['RECEIVABLE', 'PAYABLE', 'VAT'].includes(account.controlKind)) return 'Bifunctional';
    return account.nature === 'CREDIT' ? 'Passive' : 'Active';
}
