/**
 * The codes an electronic employment record states (Inflect Business P32.2).
 * Pure and client-safe.
 *
 * They are appendix 1 to the ordinance on the Employment Register (Наредба за
 * вписване в регистъра на заетостта, ДВ 65/2024, amended ДВ 45/2025), fields
 * 12, 23 and 27, for an employment contract. The civil service's own codes are
 * not here: no record of a civil servant is made. Code 007 of field 12 was
 * repealed and is not offered.
 *
 * НКПД, КИД and ЕКАТТЕ are checked by their form alone: their lists are not
 * held here, and НАП checks each code against them.
 *
 * @module lib/erp/hr/register-codes
 */
import type { TerminationGround } from './wire';

/** Field 12: what the contract, or its change, rests on. */
export const REGISTER_BASES = [
    '001', '002', '003', '004', '005', '006', '008', '009', '010', '011', '012', '013', '014', '015', '016', '017', '018', '019', '020', '021',
] as const;

/** Grounds only a change has: the contract keeps the one it was made on. */
export const CHANGE_ONLY_BASES: readonly string[] = ['008', '009', '018', '019', '020', '021'];

export const isRegisterBasis = (code: string): boolean => (REGISTER_BASES as readonly string[]).includes(code);

/** A posting abroad: the record then names no settlement (note to field 22). */
export const POSTING_BASES: readonly string[] = ['017', '018'];
export const NO_SINGLE_SETTLEMENT = '00000';

/** Field 23: whether the contract sets working time by the day or by the week. */
export const HOURS_BASES = ['DAY', 'WEEK'] as const;
export type HoursBasis = (typeof HOURS_BASES)[number];

/** Field 27, as the Labour Code's articles; `OTHER` is code 064. */
const END_ARTICLES = [
    '71.1', '325.1.1', '325.1.2', '325.1.3', '325.1.4', '325.1.5', '325.1.6', '325.1.8', '325.1.9', '325.1.10', '325.1.11', '325.1.12', '325.2', '326.1',
    '327.1.1', '327.1.2', '327.1.3', '327.1.3а', '327.1.4', '327.1.6', '327.1.7', '327.1.7а', '327.1.8', '327.1.9', '327.1.10', '327.1.11', '327.1.12',
    '328.1.1', '328.1.2', '328.1.3', '328.1.4', '328.1.5', '328.1.6', '328.1.7', '328.1.8', '328.1.10', '328.1.10а', '328.1.10б', '328.1.10в', '328.1.11', '328.1.12', '328.2',
    '330.1', '330.2.1', '330.2.2', '330.2.3', '330.2.5', '330.2.6', '330.2.7', '330.2.8', '330.2.9', '330.2.10', '330.2.11',
    '331', '334.1', '337', '338',
    'ZA19а.2', 'ZA19а.3', 'ZSV340а.5.1', 'ZSV340а.5.2', 'ZSV340а.5.3', 'ZSV340а.6', 'OTHER',
] as const;

export interface EndReason {
    /** Three digits, as the record states it. */
    readonly code: string;
    readonly article: (typeof END_ARTICLES)[number];
}
export const END_REASONS: readonly EndReason[] = END_ARTICLES.map((article, i) => ({ code: String(i + 1).padStart(3, '0'), article }));
const articleOf = new Map(END_REASONS.map((r) => [r.code, r.article]));
export const isEndReason = (code: string): boolean => articleOf.has(code);

/**
 * The reference as Bulgarian law is cited. The same in both languages: it is
 * the name of a place in a Bulgarian statute.
 */
export function endReasonCitation(article: EndReason['article']): string | null {
    if (article === 'OTHER') return null;
    const [, act, rest] = /^(ZA|ZSV)?(.*)$/.exec(article) as RegExpExecArray;
    const [number, paragraph, point] = rest.split('.');
    const law = act === 'ZA' ? 'Закона за администрацията' : act === 'ZSV' ? 'Закона за съдебната власт' : 'КТ';
    return [`чл. ${number}`, paragraph && `ал. ${paragraph}`, point && `т. ${point}`].filter(Boolean).join(', ') + ` ${act ? 'от ' : ''}${law}`;
}

/**
 * The reasons that agree with the ground already recorded for an employment's
 * end. A ground whose article the recorded word leaves open admits every
 * article it could mean; `OTHER_STATUTORY` admits all of them.
 */
const GROUND_ARTICLES: Readonly<Record<TerminationGround, (article: string) => boolean>> = {
    MUTUAL_AGREEMENT: (a) => a === '325.1.1',
    EMPLOYEE_NOTICE: (a) => a === '326.1' || a === '334.1',
    EMPLOYER_NOTICE: (a) => a.startsWith('328.') || a === '334.1',
    TERM_EXPIRED: (a) => a === '325.1.3' || a === '325.1.4' || a === '325.1.5',
    PROBATION_ENDED: (a) => a === '71.1',
    DISCIPLINARY: (a) => a === '330.2.6',
    OTHER_STATUTORY: () => true,
};
export function endReasonsFor(ground: TerminationGround): EndReason[] {
    return END_REASONS.filter((r) => GROUND_ARTICLES[ground](r.article));
}
export const endReasonFits = (code: string, ground: TerminationGround): boolean => {
    const article = articleOf.get(code);
    return article !== undefined && GROUND_ARTICLES[ground](article);
};

/** Years, months and days as the record writes them: `ггммдд`. */
export const isServiceTime = (value: string): boolean => /^\d{2}(0\d|1[01])([0-2]\d|30)$/.test(value);
