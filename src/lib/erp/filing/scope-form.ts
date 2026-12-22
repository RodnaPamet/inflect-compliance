/**
 * The facts form behind a decision about what a company owes (Inflect
 * Business P19): what a person types, the facts the rules read, and the same
 * facts as the request carries them. Amounts are typed as decimal text and
 * only ever become cents through the ledger's own parser.
 *
 * Client-safe and pure.
 */
import { parseSignedMinor } from '../ledger';
import { taxAmountInput } from '../tax-ui';
import { FILING_SCOPE_RULES, type CitScopeFacts, type ErpCompanySize, type ErpSaftExemptKind, type FilingScopeFacts, type SaftScopeFacts, type ScopePosition } from './scope-rules';

export interface SaftYearDraft {
    readonly year: number;
    readonly size: ErpCompanySize | '';
    readonly netSales: string;
    readonly napReceipts: string;
}
export interface SaftDraft {
    readonly foundedYear: string;
    readonly vatRegistered: '' | 'yes' | 'no';
    readonly exemptKind: ErpSaftExemptKind | '';
    readonly leftScopeOn: string;
    readonly years: readonly SaftYearDraft[];
}
export type CitActivity = 'ACTIVE' | 'NONE_TAX_DUE' | 'NONE';
export interface CitYearDraft {
    readonly year: number;
    readonly activity: CitActivity | '';
}
export interface CitDraft {
    readonly years: readonly CitYearDraft[];
}

/** The years a SAF-T group is decided by that have ended: a size is read on 31 December. */
export function blankSaftDraft(today: string): SaftDraft {
    const now = Number(today.slice(0, 4));
    const years = FILING_SCOPE_RULES.saft.cohorts.map((c) => c.measuredYear).filter((y) => y < now);
    return { foundedYear: '', vatRegistered: '', exemptKind: '', leftScopeOn: '', years: years.map((year) => ({ year, size: '', netSales: '', napReceipts: '' })) };
}
export const blankCitDraft = (year: string): CitDraft => ({ years: [{ year: Number(year), activity: '' }] });

/** Turnover and what НАП received matter only for a group with a threshold, and only for a company of its size. */
export function asksTurnover(y: SaftYearDraft): boolean {
    const rule = FILING_SCOPE_RULES.saft.cohorts.find((c) => c.measuredYear === y.year);
    return Boolean(rule?.over) && y.size !== '' && Boolean(rule?.sizes.includes(y.size));
}

const amount = (text: string): number | null | undefined => {
    if (text.trim() === '') return null;
    const minor = parseSignedMinor(taxAmountInput(text));
    return minor === null || minor < 0 ? undefined : minor;
};
export const isFactAmount = (text: string) => amount(text) !== undefined;

const foundedOf = (text: string): number | null | undefined =>
    (text.trim() === '' ? null : /^\d{4}$/.test(text.trim()) && Number(text) >= 1850 && Number(text) <= 2100 ? Number(text) : undefined);
export const isFoundedYear = (text: string) => foundedOf(text) !== undefined;

/** The facts as the rules read them, or null while something typed cannot be read. */
export function saftFactsOf(d: SaftDraft): SaftScopeFacts | null {
    const foundedYear = foundedOf(d.foundedYear);
    if (foundedYear === undefined || d.vatRegistered === '') return null;
    const years: SaftScopeFacts['years'][number][] = [];
    for (const y of d.years) {
        if (y.size === '') continue;
        const asks = asksTurnover(y);
        const netSalesMinor = asks ? amount(y.netSales) : null;
        const napReceiptsMinor = asks ? amount(y.napReceipts) : null;
        if (netSalesMinor === undefined || napReceiptsMinor === undefined) return null;
        years.push({ year: y.year, size: y.size, netSalesMinor, napReceiptsMinor });
    }
    return { service: 'SAF_T', foundedYear, vatRegistered: d.vatRegistered === 'yes', exemptKind: d.exemptKind || null, leftScopeOn: d.leftScopeOn || null, years };
}
export function citFactsOf(d: CitDraft): CitScopeFacts | null {
    const known = d.years.filter((y) => y.activity !== '');
    if (known.length === 0 || known.length < d.years.length) return null;
    return { service: 'CIT_ANNUAL_RETURN', years: known.map((y) => ({ year: y.year, hadActivity: y.activity === 'ACTIVE', taxDue: y.activity !== 'NONE' })) };
}

/** The facts as the API takes them: amounts as text, in the words they were typed in. */
export function factsBody(facts: FilingScopeFacts, draft: SaftDraft): Record<string, unknown> {
    if (facts.service === 'CIT_ANNUAL_RETURN') return { ...facts };
    const typed = (year: number, key: 'netSales' | 'napReceipts', minor: number | null) =>
        (minor === null ? null : taxAmountInput(draft.years.find((y) => y.year === year)?.[key] ?? ''));
    return {
        ...facts,
        years: facts.years.map((y) => ({
            year: y.year, size: y.size, netSales: typed(y.year, 'netSales', y.netSalesMinor), napReceipts: typed(y.year, 'napReceipts', y.napReceiptsMinor),
        })),
    };
}

/** What names one proposed stretch of days while a person chooses among them. */
export const positionKey = (p: ScopePosition) => `${p.scopeDecision}|${p.basisCode}|${p.effectiveFrom}|${p.effectiveTo ?? ''}`;

/** A missing fact such as `NET_SALES_2024`, parted into what it is and its year. */
export function missingFact(code: string): { readonly fact: 'SIZE' | 'NET_SALES' | 'NAP_RECEIPTS' | 'ACTIVITY'; readonly year: string } {
    const found = /^(SIZE|NET_SALES|NAP_RECEIPTS)_(\d{4})$/.exec(code);
    return found ? { fact: found[1] as 'SIZE' | 'NET_SALES' | 'NAP_RECEIPTS', year: found[2] } : { fact: 'ACTIVITY', year: '' };
}
