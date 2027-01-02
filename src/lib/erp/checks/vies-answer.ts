/**
 * What is asked of VIES and how its answer is read (Inflect Business P30.1).
 * Pure and client-safe.
 *
 * VIES passes a question on to the member state's own register, and that
 * register may be down, busy or slow. So an answer counts only when it is a
 * plain yes or no about the very number that was asked. Everything else, an
 * error code, an empty page, a shape this file does not know, is UNKNOWN with
 * its reason: ask again later. It is never INVALID.
 *
 * The shapes follow the service's published description, and its live yes, no
 * and error answers were read against them on 2027-01-01. A consultation number
 * was not among them. An answer that differs reads as `UNEXPECTED_ANSWER`.
 *
 * @module lib/erp/checks/vies-answer
 */
import { erpNameKey } from '@/lib/erp/normalize';
import { EU_VAT_SHAPES, vatPrefixOfCountry } from '@/lib/erp/vat/ruleset';

export type VatCheckOutcome = 'VALID' | 'INVALID' | 'UNKNOWN';

/** A VAT number as VIES takes it: the prefix apart. */
export interface ViesNumber {
    readonly country: string;
    readonly number: string;
}

/** Why an answer is unknown, where the reason is ours and not a code of VIES. */
export const VIES_OWN_CODES = ['TIMEOUT', 'UNREACHABLE', 'TOO_LARGE', 'UNEXPECTED_ANSWER', 'NO_ANSWER_RECORDED'] as const;
/** VIES's own codes that have words of their own; any other is shown as it is. */
export const VIES_SERVICE_CODES = [
    'MS_UNAVAILABLE', 'SERVICE_UNAVAILABLE', 'MS_MAX_CONCURRENT_REQ', 'MS_MAX_CONCURRENT_REQ_TIME', 'GLOBAL_MAX_CONCURRENT_REQ',
    'GLOBAL_MAX_CONCURRENT_REQ_TIME', 'VAT_BLOCKED', 'IP_BLOCKED', 'INVALID_INPUT', 'INVALID_REQUESTER_INFO',
] as const;

/** The number VIES is asked about, or null for a country it does not cover. */
export function viesNumberOf(countryCode: string, registrationNumber: string): ViesNumber | null {
    const country = vatPrefixOfCountry(countryCode);
    if (country === 'BG') return /^[0-9]{9,10}$/.test(registrationNumber) ? { country, number: registrationNumber } : null;
    return EU_VAT_SHAPES[country]?.test(registrationNumber) ? { country, number: registrationNumber } : null;
}

/** A number written with its prefix (`BG123456789`), as a book and an invoice keep it. */
export function viesNumberOfText(vatNumber: string | null): ViesNumber | null {
    const text = vatNumber ?? '';
    return viesNumberOf(text.slice(0, 2) === 'EL' ? 'GR' : text.slice(0, 2), text.slice(2));
}

/** The whole of what leaves: two VAT numbers. No name, address, amount or document. */
export function viesRequestBody(asked: ViesNumber, requester: ViesNumber | null): Readonly<Record<string, string>> {
    return {
        countryCode: asked.country, vatNumber: asked.number,
        ...(requester ? { requesterMemberStateCode: requester.country, requesterNumber: requester.number } : {}),
    };
}

export interface ViesReading {
    readonly outcome: VatCheckOutcome;
    /** Set exactly when the outcome is unknown. */
    readonly serviceCode: string | null;
    readonly consultationNumber: string | null;
    /** The day VIES dates its answer. */
    readonly answeredOn: string | null;
    readonly traderName: string | null;
    readonly traderAddress: string | null;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const unknown = (serviceCode: string): ViesReading => ({ outcome: 'UNKNOWN', serviceCode, consultationNumber: null, answeredOn: null, traderName: null, traderAddress: null });
const code = (v: unknown): string | null => (typeof v === 'string' && /^[A-Z][A-Z0-9_]{1,59}$/.test(v) ? v : null);
/** A member state that discloses nothing answers with dashes. */
const told = (v: unknown): string | null => {
    const text = typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '';
    return /[\p{L}\p{N}]/u.test(text) ? text.slice(0, 500) : null;
};

function errorCodeOf(body: Record<string, unknown>): string | null {
    const wrapped = Array.isArray(body.errorWrappers) && isRecord(body.errorWrappers[0]) ? code(body.errorWrappers[0].error) : null;
    const user = code(body.userError);
    return wrapped ?? (user && user !== 'VALID' && user !== 'INVALID' ? user : null);
}

export function readViesAnswer(status: number, text: string, asked: ViesNumber, requested: boolean): ViesReading {
    let body: unknown;
    try {
        body = JSON.parse(text);
    } catch {
        return unknown(status >= 500 ? 'SERVICE_UNAVAILABLE' : 'UNEXPECTED_ANSWER');
    }
    if (!isRecord(body)) return unknown('UNEXPECTED_ANSWER');
    const failed = errorCodeOf(body);
    if (failed) return unknown(failed);
    if (body.actionSucceed === false || status !== 200 || typeof body.valid !== 'boolean') return unknown('UNEXPECTED_ANSWER');
    if (body.countryCode !== asked.country || typeof body.vatNumber !== 'string' || body.vatNumber.toUpperCase() !== asked.number) return unknown('UNEXPECTED_ANSWER');
    const day = typeof body.requestDate === 'string' ? /^(\d{4}-\d{2}-\d{2})(T|\+|Z|$)/.exec(body.requestDate)?.[1] : undefined;
    if (!day || Number.isNaN(Date.parse(day))) return unknown('UNEXPECTED_ANSWER');
    const id = typeof body.requestIdentifier === 'string' ? body.requestIdentifier.trim() : '';
    return {
        outcome: body.valid ? 'VALID' : 'INVALID', serviceCode: null, consultationNumber: requested && /^[\x21-\x7e]{1,60}$/.test(id) ? id : null,
        answeredOn: day, traderName: told(body.name), traderAddress: told(body.address),
    };
}

/** Whether VIES names another trader than the record does. Null when it names none. Said, never acted on. */
export function traderNameDiffers(recordName: string, traderName: string | null): boolean | null {
    if (traderName === null) return null;
    const key = (v: string) => erpNameKey(v).replace(/[^\p{L}\p{N}]+/gu, '');
    return key(recordName) !== key(traderName);
}

/** A check as a standing reads it. */
export interface VatCheckFacts {
    /** A `VatCheckOutcome` as the row holds it, null while the question is out. */
    readonly outcome: string | null;
    /** The day of the answer. A check written down by hand may be older than the day it was written. */
    readonly answeredOn: Date | null;
    readonly requestedAt: Date;
    readonly settledAt: Date | null;
}

export interface VatCheckStanding<T extends VatCheckFacts> {
    /** What the newest plain answer said. UNCHECKED when there is none. */
    readonly state: 'VALID' | 'INVALID' | 'UNCHECKED';
    readonly answer: T | null;
    /** A later question that got no answer, so the answer above is an older one. */
    readonly unanswered: T | null;
}

/** How a number stood at a moment: the yes or no of the latest day settled by then, and any question since that had no answer. */
export function vatCheckStanding<T extends VatCheckFacts>(checks: readonly T[], at: Date | null = null): VatCheckStanding<T> {
    const known = checks.filter((c) => at === null || c.requestedAt <= at).sort((a, b) => b.requestedAt.getTime() - a.requestedAt.getTime());
    const settled = (c: T) => c.settledAt !== null && (at === null || c.settledAt <= at);
    const dayOf = (c: T) => c.answeredOn?.getTime() ?? 0;
    const answer = known.filter((c) => settled(c) && (c.outcome === 'VALID' || c.outcome === 'INVALID')).sort((a, b) => dayOf(b) - dayOf(a) || b.requestedAt.getTime() - a.requestedAt.getTime())[0] ?? null;
    const newest = known.find((c) => !settled(c) || c.outcome === 'UNKNOWN') ?? null;
    return {
        state: answer ? (answer.outcome as 'VALID' | 'INVALID') : 'UNCHECKED', answer,
        unanswered: newest && (answer === null || newest.requestedAt > answer.requestedAt) ? newest : null,
    };
}

/** Whether a document's VAT rests on the other side's number (ЗДДС чл. 21 ал. 2): another member state's. */
export function restsOnNumber(number: ViesNumber | null): boolean {
    return number !== null && number.country !== 'BG';
}
