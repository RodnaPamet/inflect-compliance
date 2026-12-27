/**
 * Whether a company owes the annual corporate tax return (ЗКПО чл. 92) and
 * SAF-T files (ДОПК чл. 71з to 71к), read from facts a person states
 * (Inflect Business P19). Pure and client-safe.
 *
 * It PROPOSES and never decides: a person states the position with a document
 * behind it, and another approves it (`usecases/erp/filing/scope.ts`). Only
 * the first SAF-T group is confirmed by НАП; the later ones follow secondary
 * readings of §17 ПЗР ЗДБРБ 2025, so each proposal says how sure it is. A
 * missing fact is asked for, never assumed.
 */
import { addCalendarDays, isWorkingDay } from '@/lib/working-days';
import { datasetKindOf, type ErpPacketService, type ErpScopeDecision } from './contract';

export const ERP_COMPANY_SIZES = ['MICRO', 'SMALL', 'MEDIUM', 'LARGE'] as const;
export type ErpCompanySize = (typeof ERP_COMPANY_SIZES)[number];

/** Kinds of enterprise чл. 71з(2) leaves out. A public-interest status alone is not one. */
export const ERP_SAFT_EXEMPT_KINDS = [
    'BUDGET_ENTERPRISE', 'SOCIAL_INSURANCE_FUND', 'TRADE_REPRESENTATION', 'LOCAL_NON_MERCHANT', 'PENSION_FUND', 'INVESTMENT_FUND', 'FOREIGN_VAT_ONLY',
] as const;
export type ErpSaftExemptKind = (typeof ERP_SAFT_EXEMPT_KINDS)[number];

interface CohortRule {
    readonly cohort: 1 | 2 | 3 | 4 | 5;
    /** The first month a file is owed for. */
    readonly firstPeriod: string;
    /** The year whose last day decides the size, and whose turnover is measured. */
    readonly measuredYear: number;
    readonly sizes: readonly ErpCompanySize[];
    /** Either being passed is enough. Null: the size alone decides. In cents. */
    readonly over: { readonly netSalesMinor: number; readonly napReceiptsMinor: number } | null;
    readonly confirmed: boolean;
}

const ABOVE_MICRO = ['SMALL', 'MEDIUM', 'LARGE'] as const;

/** The dated rules. Their hash is stored with every decision that relied on them. */
export const FILING_SCOPE_RULES = {
    version: 'bg-filing-scope/1',
    saft: {
        basis: 'ДОПК чл. 71з–71к; §17 ал. 1 и 2 ПЗР ЗДБРБ 2025',
        firstDay: '2026-01-01',
        cohorts: [
            { cohort: 1, firstPeriod: '2026-01', measuredYear: 2023, sizes: ['LARGE'], over: { netSalesMinor: 15_338_756_436, napReceiptsMinor: 178_952_158 }, confirmed: true },
            { cohort: 2, firstPeriod: '2027-01', measuredYear: 2024, sizes: ABOVE_MICRO, over: { netSalesMinor: 15_338_756_436, napReceiptsMinor: 178_952_158 }, confirmed: false },
            { cohort: 3, firstPeriod: '2028-01', measuredYear: 2025, sizes: ABOVE_MICRO, over: { netSalesMinor: 766_937_822, napReceiptsMinor: 76_693_782 }, confirmed: false },
            { cohort: 4, firstPeriod: '2029-01', measuredYear: 2026, sizes: ABOVE_MICRO, over: null, confirmed: false },
        ] as readonly CohortRule[],
        /** Everybody else under чл. 71з(1), a micro company registered for VAT included. */
        rest: { cohort: 5, firstPeriod: '2030-01', confirmed: false },
        correctionDays: 7,
    },
    cit: { basis: 'ЗКПО чл. 92; ДОПК чл. 102 ал. 4', correctionDays: 7 },
} as const;

/** What a decision may rest on. `ADVISER_OPINION` is the only one a person states against the rules. */
export const ERP_SCOPE_BASIS_CODES = {
    CIT_ANNUAL_RETURN: ['CIT_COMPANY', 'CIT_NO_ACTIVITY', 'ADVISER_OPINION'],
    SAF_T: [
        'SAFT_COHORT_1', 'SAFT_COHORT_2', 'SAFT_COHORT_3', 'SAFT_COHORT_4', 'SAFT_COHORT_5',
        'SAFT_NOT_YET_DUE', 'SAFT_EXEMPT_KIND', 'SAFT_MICRO_NOT_VAT', 'SAFT_LEFT_SCOPE', 'ADVISER_OPINION',
    ],
} as const satisfies Record<ErpPacketService, readonly string[]>;
export type ErpScopeBasisCode = (typeof ERP_SCOPE_BASIS_CODES)[ErpPacketService][number];

export interface SaftYearFacts {
    readonly year: number;
    /** The size on 31 December of the year (ЗСч чл. 19). */
    readonly size: ErpCompanySize;
    readonly netSalesMinor: number | null;
    /** What НАП received less what it refunded. VAT on imports is not counted. */
    readonly napReceiptsMinor: number | null;
}

export interface SaftScopeFacts {
    readonly service: 'SAF_T';
    readonly foundedYear: number | null;
    readonly vatRegistered: boolean;
    readonly exemptKind: ErpSaftExemptKind | null;
    /** The day it stopped being a company чл. 71з(1) names, if it did. */
    readonly leftScopeOn: string | null;
    readonly years: readonly SaftYearFacts[];
}

export interface CitScopeFacts {
    readonly service: 'CIT_ANNUAL_RETURN';
    readonly years: readonly {
        readonly year: number;
        readonly hadActivity: boolean;
        /** Corporate tax or a tax on expenses is owed for the year. */
        readonly taxDue: boolean;
    }[];
}
export type FilingScopeFacts = SaftScopeFacts | CitScopeFacts;

/** One stretch of days the rules give an answer for, as a person may state it. */
export interface ScopePosition {
    readonly scopeDecision: ErpScopeDecision;
    readonly effectiveFrom: string;
    readonly effectiveTo: string | null;
    readonly basisCode: ErpScopeBasisCode;
}

export interface ScopeProposal {
    readonly service: ErpPacketService;
    readonly positions: readonly ScopePosition[];
    /** `CONFIRMED`: НАП or the law's own text says so. `UNCONFIRMED`: a reading an accountant checks. */
    readonly confidence: 'CONFIRMED' | 'UNCONFIRMED';
    readonly cohort: 1 | 2 | 3 | 4 | 5 | null;
    readonly firstPeriod: string | null;
    /** Facts still missing, such as `SIZE_2024`, `NET_SALES_2024` or `NAP_RECEIPTS_2024`. */
    readonly missing: readonly string[];
    /** What an accountant should look at before anybody approves it. */
    readonly questions: readonly ('LATER_GROUP_NOT_CONFIRMED' | 'EXIT_FOLLOWS_THE_LAW_NOT_TURNOVER' | 'LEFT_SCOPE_BY_SIZE')[];
}

type Test = { readonly answer: 'IN' | 'OUT' } | { readonly answer: 'UNKNOWN'; readonly missing: readonly string[] };

function inCohort(rule: CohortRule, facts: SaftScopeFacts): Test {
    // A company that did not exist then was not of any size then.
    if (facts.foundedYear !== null && facts.foundedYear > rule.measuredYear) return { answer: 'OUT' };
    const year = facts.years.find((y) => y.year === rule.measuredYear);
    if (!year) return { answer: 'UNKNOWN', missing: [`SIZE_${rule.measuredYear}`] };
    if (!rule.sizes.includes(year.size)) return { answer: 'OUT' };
    if (!rule.over) return { answer: 'IN' };
    if ((year.netSalesMinor ?? -1) > rule.over.netSalesMinor || (year.napReceiptsMinor ?? -1) > rule.over.napReceiptsMinor) return { answer: 'IN' };
    const missing = [
        ...(year.netSalesMinor === null ? [`NET_SALES_${rule.measuredYear}`] : []), ...(year.napReceiptsMinor === null ? [`NAP_RECEIPTS_${rule.measuredYear}`] : []),
    ];
    return missing.length > 0 ? { answer: 'UNKNOWN', missing } : { answer: 'OUT' };
}

function proposeSaft(facts: SaftScopeFacts): ScopeProposal {
    const { firstDay, cohorts, rest } = FILING_SCOPE_RULES.saft;
    const base = { service: 'SAF_T' as const, cohort: null, firstPeriod: null, missing: [], questions: [] };
    const out = (basisCode: ErpScopeBasisCode, effectiveTo: string | null): ScopePosition => ({ scopeDecision: 'OUT_OF_SCOPE', effectiveFrom: firstDay, effectiveTo, basisCode });
    if (facts.exemptKind) return { ...base, positions: [out('SAFT_EXEMPT_KIND', null)], confidence: 'CONFIRMED' };

    const missing: string[] = [];
    let found: { cohort: 1 | 2 | 3 | 4 | 5; firstPeriod: string; confirmed: boolean } | null = null;
    // The day before the first group nobody could rule out.
    let clearUntil: string | null = null;
    for (const rule of cohorts) {
        const test = inCohort(rule, facts);
        if (test.answer === 'IN') { found = rule; break; }
        if (test.answer === 'UNKNOWN') {
            clearUntil ??= addCalendarDays(`${rule.firstPeriod}-01`, -1);
            missing.push(...test.missing);
        }
    }
    const latest = [...facts.years].sort((a, b) => b.year - a.year)[0];
    if (missing.length > 0) {
        // A later group cannot be proposed while an earlier one is open.
        const positions = clearUntil && clearUntil >= firstDay ? [out('SAFT_NOT_YET_DUE', clearUntil)] : [];
        return { ...base, positions, confidence: 'UNCONFIRMED', missing, questions: ['LATER_GROUP_NOT_CONFIRMED'] };
    }
    if (!found) {
        if (latest?.size === 'MICRO' && !facts.vatRegistered) return { ...base, positions: [out('SAFT_MICRO_NOT_VAT', null)], confidence: 'CONFIRMED' };
        found = rest;
    }
    const startsOn = `${found.firstPeriod}-01`;
    const endsOn = facts.leftScopeOn ? `${facts.leftScopeOn.slice(0, 4)}-12-31` : null;
    const questions: ScopeProposal['questions'][number][] = found.confirmed ? [] : ['LATER_GROUP_NOT_CONFIRMED'];
    if (latest?.size === 'MICRO' && !facts.vatRegistered && !facts.leftScopeOn) questions.push('LEFT_SCOPE_BY_SIZE');
    if (facts.leftScopeOn) questions.push('EXIT_FOLLOWS_THE_LAW_NOT_TURNOVER');
    const basisCode = `SAFT_COHORT_${found.cohort}` as const;
    const before = startsOn > firstDay ? [out('SAFT_NOT_YET_DUE', addCalendarDays(startsOn, -1))] : [];
    // It left before its group began, so nothing was ever owed.
    if (endsOn && endsOn < startsOn) return { ...base, positions: [out('SAFT_LEFT_SCOPE', null)], confidence: 'UNCONFIRMED', questions };
    return {
        service: 'SAF_T', cohort: found.cohort, firstPeriod: found.firstPeriod, confidence: found.confirmed && !endsOn ? 'CONFIRMED' : 'UNCONFIRMED', missing: [], questions,
        positions: [
            ...before,
            { scopeDecision: 'IN_SCOPE', effectiveFrom: startsOn, effectiveTo: endsOn, basisCode },
            ...(endsOn ? [{ scopeDecision: 'OUT_OF_SCOPE' as const, effectiveFrom: addCalendarDays(endsOn, 1), effectiveTo: null, basisCode: 'SAFT_LEFT_SCOPE' as const }] : []),
        ],
    };
}

/**
 * Every company files, a year without activity excepted when no tax is owed
 * for it either (чл. 92 ал. 4). An excepted year stands on its own: the year
 * after is owed again until somebody shows otherwise.
 */
function proposeCit(facts: CitScopeFacts): ScopeProposal {
    const years = [...facts.years].sort((a, b) => a.year - b.year);
    const positions: ScopePosition[] = [];
    for (const { year, hadActivity, taxDue } of years) {
        const none = !hadActivity && !taxDue;
        const last = positions[positions.length - 1];
        const from = `${year}-01-01`;
        if (!none && last?.scopeDecision === 'IN_SCOPE') { positions[positions.length - 1] = { ...last, effectiveTo: `${year}-12-31` }; continue; }
        // Years nobody stated a fact about keep the rule: they are owed.
        if (last && last.effectiveTo && addCalendarDays(last.effectiveTo, 1) < from) {
            positions.push({ scopeDecision: 'IN_SCOPE', effectiveFrom: addCalendarDays(last.effectiveTo, 1), effectiveTo: addCalendarDays(from, -1), basisCode: 'CIT_COMPANY' });
        }
        positions.push({ scopeDecision: none ? 'OUT_OF_SCOPE' : 'IN_SCOPE', effectiveFrom: from, effectiveTo: `${year}-12-31`, basisCode: none ? 'CIT_NO_ACTIVITY' : 'CIT_COMPANY' });
    }
    const last = positions[positions.length - 1];
    if (last?.scopeDecision === 'IN_SCOPE') positions[positions.length - 1] = { ...last, effectiveTo: null };
    else if (last?.effectiveTo) positions.push({ scopeDecision: 'IN_SCOPE', effectiveFrom: addCalendarDays(last.effectiveTo, 1), effectiveTo: null, basisCode: 'CIT_COMPANY' });
    return {
        service: 'CIT_ANNUAL_RETURN', positions, confidence: 'CONFIRMED', cohort: null, firstPeriod: null, missing: years.length === 0 ? ['ACTIVITY'] : [], questions: [],
    };
}

/** What the dated rules say about these facts. A person states the position; this only prepares it. */
export function proposeFilingScope(facts: FilingScopeFacts): ScopeProposal {
    return facts.service === 'SAF_T' ? proposeSaft(facts) : proposeCit(facts);
}

/** Whether a stated position lies inside one the rules gave, on the same basis. */
export function positionFollowsRules(stated: ScopePosition, proposal: ScopeProposal): boolean {
    return proposal.positions.some((p) => p.scopeDecision === stated.scopeDecision && p.basisCode === stated.basisCode && p.effectiveFrom <= stated.effectiveFrom
        && (p.effectiveTo === null || (stated.effectiveTo !== null && stated.effectiveTo <= p.effectiveTo)));
}

function toWorkingDay(day: string): string {
    let at = day;
    while (!isWorkingDay(at)) at = addCalendarDays(at, 1);
    return at;
}

/** The first year of a SAF-T duty by the basis it was decided on, or null when that does not say. */
export function saftDutyYear(basisCode: string | null): number | null {
    const cohort = /^SAFT_COHORT_([1-5])$/.exec(basisCode ?? '')?.[1];
    if (!cohort) return null;
    const rule = [...FILING_SCOPE_RULES.saft.cohorts, FILING_SCOPE_RULES.saft.rest].find((r) => String(r.cohort) === cohort);
    return rule ? Number(rule.firstPeriod.slice(0, 4)) : null;
}

/**
 * The last day to replace a rejected filing. Seven days, except a monthly
 * SAF-T file of the duty's first year, which stays replaceable until the end
 * of the following February (§17 ал. 2). Whether the annual file has such a
 * window is not stated anywhere, so it is held to seven days, the earlier day.
 */
export function rejectionCorrectionDay(service: ErpPacketService, periodLabel: string, rejectedOn: string, basisCode: string | null): string {
    const days = service === 'SAF_T' ? FILING_SCOPE_RULES.saft.correctionDays : FILING_SCOPE_RULES.cit.correctionDays;
    const inDays = toWorkingDay(addCalendarDays(rejectedOn, days));
    const dutyYear = saftDutyYear(basisCode);
    if (service === 'SAF_T' && dutyYear !== null && datasetKindOf(service, periodLabel) === 'MONTHLY' && Number(periodLabel.slice(0, 4)) === dutyYear) {
        const windowEnds = toWorkingDay(addCalendarDays(`${dutyYear + 1}-03-01`, -1));
        if (rejectedOn <= windowEnds) return windowEnds;
    }
    return inDays;
}

/** The most a stated turnover or a year's receipts may be, in cents: far above the largest company's. */
export const SCOPE_FACT_MAX_MINOR = 1_000_000_000_000_00;

/**
 * A stated turnover or a year's receipts, written like 1234.56, as cents.
 * Not the ledger's own reading, which stops at what one entry may hold: the
 * first SAF-T group starts above EUR 153 million.
 */
export function parseFactMinor(text: string): number | null {
    if (!/^(0|[1-9]\d{0,12})(\.\d{1,2})?$/.test(text)) return null;
    const [whole, cents = ''] = text.split('.');
    const minor = Number(whole) * 100 + Number(cents.padEnd(2, '0'));
    return minor <= SCOPE_FACT_MAX_MINOR ? minor : null;
}
