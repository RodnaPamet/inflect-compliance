/**
 * Stock quantities as pure arithmetic (Inflect Business P25.1a).
 *
 * A quantity is written as decimal TEXT and held in memory as a `bigint` of
 * MILLIONTHS of a unit; it is never a JavaScript number, whose arithmetic
 * would make 0.1 + 0.2 kg something other than 0.3 kg. The database keeps
 * `Decimal(20, 6)`, always in the item's base unit.
 *
 * The CANONICAL text has no leading or trailing zeros, no plus sign and no
 * negative zero, so two equal quantities are the same string: a journal line's
 * hash and a replay's comparison both rely on that. Only canonical text goes
 * into JSON, an audit row or an outbox payload; a `bigint` never does.
 */

/** Decimals a stock quantity keeps. */
export const QUANTITY_DECIMALS = 6;
/** One unit, in millionths. */
export const QUANTITY_SCALE = BigInt(1_000_000);
/** The largest magnitude `Decimal(20, 6)` holds, in millionths. */
export const QUANTITY_MAX = BigInt(10) ** BigInt(20) - BigInt(1);

const ZERO = BigInt(0);
const TEN = BigInt(10);
const TEXT = /^(-?)(\d{1,14})(?:\.(\d{1,6}))?$/;

export type QuantityFailure = 'INVALID' | 'NEGATIVE' | 'NOT_POSITIVE' | 'DECIMALS' | 'NOT_EXACT' | 'OUT_OF_RANGE';
export type QuantityResult = { ok: true; micro: bigint; text: string } | { ok: false; failure: QuantityFailure };

/** What `Decimal(20, 6)` reads back as: only its text is used. */
export interface DecimalLike {
    toFixed(decimals: number): string;
}

function absolute(micro: bigint): bigint {
    return micro < ZERO ? -micro : micro;
}

/** Whether a figure fits the column. */
export function quantityInRange(micro: bigint): boolean {
    return absolute(micro) <= QUANTITY_MAX;
}

function result(micro: bigint): QuantityResult {
    return quantityInRange(micro) ? { ok: true, micro, text: formatQuantity(micro) } : { ok: false, failure: 'OUT_OF_RANGE' };
}

/** Millionths as canonical text: `1500000` is "1.5", `-250000` is "-0.25". */
export function formatQuantity(micro: bigint): string {
    const magnitude = absolute(micro);
    const whole = magnitude / QUANTITY_SCALE;
    const fraction = (magnitude % QUANTITY_SCALE).toString().padStart(QUANTITY_DECIMALS, '0').replace(/0+$/, '');
    return `${micro < ZERO ? '-' : ''}${whole.toString()}${fraction === '' ? '' : `.${fraction}`}`;
}

/** Any quantity, a negative delta included, in millionths; `null` where it is not one. */
export function tryQuantity(text: string): bigint | null {
    const match = TEXT.exec(text);
    if (!match) return null;
    const micro = BigInt(match[2]) * QUANTITY_SCALE + BigInt((match[3] ?? '').padEnd(QUANTITY_DECIMALS, '0'));
    return match[1] === '-' ? -micro : micro;
}

/**
 * A stored quantity in millionths: canonical text, or the `Decimal` the
 * database client returns. Throws on anything else, because a stored figure
 * that does not read is a fault, never a zero.
 */
export function quantityOf(stored: string | DecimalLike): bigint {
    const text = typeof stored === 'string' ? stored : stored.toFixed(QUANTITY_DECIMALS);
    const micro = tryQuantity(text);
    if (micro === null) throw new Error('A stored quantity is not a decimal of at most six places.');
    return micro;
}

/** Whether a figure has at most `decimals` decimals: 1.5 fits 1, not 0. */
export function quantityFitsDecimals(micro: bigint, decimals: number): boolean {
    if (!Number.isInteger(decimals) || decimals < 0) return false;
    if (decimals >= QUANTITY_DECIMALS) return true;
    return micro % TEN ** BigInt(QUANTITY_DECIMALS - decimals) === ZERO;
}

export interface ParseQuantityOptions {
    /** The unit's own decimals (`ErpUnit.quantityDecimals`); more is refused. */
    decimals?: number;
    /** What the caller may say: more than zero (the default), zero too, or any delta. */
    allow?: 'POSITIVE' | 'NOT_NEGATIVE' | 'ANY';
}

/** A quantity somebody typed or scanned, checked for its sign and its unit's decimals. */
export function parseQuantity(text: unknown, options: ParseQuantityOptions = {}): QuantityResult {
    const allow = options.allow ?? 'POSITIVE';
    const micro = typeof text === 'string' ? tryQuantity(text.trim()) : null;
    if (micro === null) return { ok: false, failure: 'INVALID' };
    if (micro < ZERO && allow !== 'ANY') return { ok: false, failure: 'NEGATIVE' };
    if (micro === ZERO && allow === 'POSITIVE') return { ok: false, failure: 'NOT_POSITIVE' };
    if (options.decimals !== undefined && !quantityFitsDecimals(micro, options.decimals)) return { ok: false, failure: 'DECIMALS' };
    return result(micro);
}

/** The sum of canonical texts, as canonical text. Throws where one does not read or the sum does not fit. */
export function addQuantities(...texts: readonly string[]): string {
    const sum = texts.reduce((total, text) => total + quantityOf(text), ZERO);
    if (!quantityInRange(sum)) throw new Error('The quantity is larger than the database keeps.');
    return formatQuantity(sum);
}

/** The opposite movement: "3" is "-3", and zero stays "0". */
export function negateQuantity(text: string): string {
    return formatQuantity(-quantityOf(text));
}

/** -1, 0 or 1 as `a` is below, equal to or above `b`. */
export function compareQuantities(a: string, b: string): -1 | 0 | 1 {
    const left = quantityOf(a);
    const right = quantityOf(b);
    return left < right ? -1 : left > right ? 1 : 0;
}

/** One unit is `numerator / denominator` base units: a box of 12 pieces is 12 / 1. */
export interface UnitRatio {
    numerator: number;
    denominator: number;
}

/** The ratio of an item's own base unit. */
export const BASE_RATIO: UnitRatio = { numerator: 1, denominator: 1 };

function gcd(a: number, b: number): number {
    return b === 0 ? a : gcd(b, a % b);
}

/** A ratio in lowest terms, or `null` outside 1..`max` whole numbers. */
export function reduceRatio(numerator: number, denominator: number, max = 1_000_000): UnitRatio | null {
    for (const part of [numerator, denominator]) if (!Number.isInteger(part) || part < 1 || part > max) return null;
    const divisor = gcd(numerator, denominator);
    return { numerator: numerator / divisor, denominator: denominator / divisor };
}

function convert(micro: bigint, multiply: number, divide: number, decimals: number): QuantityResult {
    const product = micro * BigInt(multiply);
    const divisor = BigInt(divide);
    if (product % divisor !== ZERO) return { ok: false, failure: 'NOT_EXACT' };
    const converted = product / divisor;
    if (!quantityFitsDecimals(converted, decimals)) return { ok: false, failure: 'NOT_EXACT' };
    return result(converted);
}

/**
 * A quantity in another unit as base units. EXACT or refused: a result that
 * needs a seventh decimal, or more decimals than the base unit keeps (half a
 * piece), is `NOT_EXACT`, never rounded, because a rounded receipt is stock
 * nobody received.
 */
export function toBaseQuantity(micro: bigint, ratio: UnitRatio, baseDecimals: number): QuantityResult {
    return convert(micro, ratio.numerator, ratio.denominator, baseDecimals);
}

/** The reverse, under the same rule: 24 pieces are 2 boxes, 25 are `NOT_EXACT`. */
export function fromBaseQuantity(micro: bigint, ratio: UnitRatio, unitDecimals: number): QuantityResult {
    return convert(micro, ratio.denominator, ratio.numerator, unitDecimals);
}
