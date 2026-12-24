/**
 * A deterministic XML writer for the SAF-T file (Inflect Business P19). Pure.
 *
 * It writes one element after another with the `nsSAFT:` prefix, no
 * indentation and no comments, so the same calls give the same characters. A
 * text longer than its element allows is never cut in silence: it is cut and
 * reported, because a file with a cut name is still the wrong file until a
 * person has seen it.
 */
import { minorAsText } from '../ledger';
import type { SaftStated } from './records';

export const SAFT_NAMESPACE = 'mf:nra:dgti:dxxxx:declaration:v1';
const PREFIX = 'nsSAFT:';

/** The lengths the schema gives its text types. */
export const SAFT_TEXT = { t9: 9, t18: 18, t35: 35, t70: 70, t256: 256 } as const;

/** What a write found wrong, told by the element and never by its text. */
export interface SaftTextProblem {
    readonly code: 'TEXT_TOO_LONG' | 'ILLEGAL_CHARACTER' | 'TEXT_EMPTY' | 'NESTING';
    readonly element: string;
}

/** XML 1.0 takes no other control character, and no half of a surrogate pair. */
const ILLEGAL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

export function hasIllegalXmlCharacter(text: string): boolean {
    ILLEGAL.lastIndex = 0;
    return ILLEGAL.test(text);
}

export function escapeXml(text: string): string {
    return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;').replace(/\r/g, '&#13;');
}

const ZERO = BigInt(0);

/** An unsigned amount as the file writes money: `1234.50`. A negative keeps its sign. */
export function moneyText(minor: number | bigint): string {
    return minorAsText(minor);
}

/** A quantity in millionths as the file writes it, at most six decimals. */
export function quantityText(micro: bigint): string {
    const negative = micro < ZERO;
    const digits = (negative ? -micro : micro).toString().padStart(7, '0');
    const parts = digits.slice(-6).replace(/0+$/, '');
    return `${negative ? '-' : ''}${digits.slice(0, -6)}${parts === '' ? '' : `.${parts}`}`;
}

/** The digits the format gives a rate. The ledger keeps up to nine. */
const RATE_DIGITS = 4;

/** A rate as the file writes it, or null when it is too small for four digits and would read as nothing. */
export function exchangeRateText(rate: string): string | null {
    const [whole, frac = ''] = rate.split('.');
    const digits = frac.padEnd(RATE_DIGITS + 1, '0');
    const kept = BigInt(whole + digits.slice(0, RATE_DIGITS)) + (digits[RATE_DIGITS] >= '5' ? BigInt(1) : ZERO);
    if (kept === ZERO) return null;
    const text = kept.toString().padStart(RATE_DIGITS + 1, '0');
    return `${text.slice(0, -RATE_DIGITS)}.${text.slice(-RATE_DIGITS)}`;
}

/** One element a line, so a check that names a line names a place. */
export class SaftXmlWriter {
    private readonly chunks: string[] = [];
    private readonly found: SaftTextProblem[] = [];

    private readonly stack: string[];

    /** `open` names the elements earlier pieces of the file left open, outermost first. */
    constructor(open: readonly string[] = []) {
        this.stack = [...open];
    }

    /** The declaration and the root. The first piece starts with it. */
    begin(): this {
        this.chunks.push(`<?xml version="1.0" encoding="UTF-8"?>\n<${PREFIX}AuditFile xmlns:nsSAFT="${SAFT_NAMESPACE}">\n`);
        this.stack.push('AuditFile');
        return this;
    }

    open(name: string): this {
        this.chunks.push(`<${PREFIX}${name}>\n`);
        this.stack.push(name);
        return this;
    }

    close(name: string): this {
        // Nesting is written by hand in the sections; a slip must not reach a file.
        if (this.stack.pop() !== name) this.found.push({ code: 'NESTING', element: name });
        this.chunks.push(`</${PREFIX}${name}>\n`);
        return this;
    }

    /** One element holding others. */
    group(name: string, body: () => void): this {
        this.open(name);
        body();
        return this.close(name);
    }

    /** A free text. Runs of white space become one space, and one over the limit is cut and reported. */
    text(name: string, value: string, max: number): this {
        let v = value.replace(/\s+/g, ' ').trim();
        if (hasIllegalXmlCharacter(v)) {
            this.found.push({ code: 'ILLEGAL_CHARACTER', element: name });
            v = v.replace(ILLEGAL, '');
        }
        const letters = [...v];
        if (letters.length > max) {
            this.found.push({ code: 'TEXT_TOO_LONG', element: name });
            v = letters.slice(0, max).join('').trimEnd();
        }
        if (v === '') this.found.push({ code: 'TEXT_EMPTY', element: name });
        return this.raw(name, v);
    }

    /** An optional text: absent when there is none. */
    optional(name: string, value: string | null | undefined, max: number): this {
        return value === null || value === undefined || value.trim() === '' ? this : this.text(name, value, max);
    }

    /** A code, a day or a number this product made itself, written as it is. */
    raw(name: string, value: string | number): this {
        this.chunks.push(`<${PREFIX}${name}>${escapeXml(String(value))}</${PREFIX}${name}>\n`);
        return this;
    }

    money(name: string, minor: number | bigint): this {
        return this.raw(name, moneyText(minor));
    }

    /**
     * The four-part amount. `Amount` is always in the book's currency; the
     * other three say what the document said, or the same again without one.
     */
    amount(name: string, minor: number | bigint, currency: string, stated: SaftStated | null = null): this {
        return this.group(name, () => {
            this.money('Amount', minor);
            this.raw('CurrencyCode', stated?.currency ?? currency);
            this.money('CurrencyAmount', stated?.amountMinor ?? minor);
            const rate = stated && exchangeRateText(stated.rate);
            if (rate) this.raw('ExchangeRate', rate);
        });
    }

    /** A balance on the side it stands. Zero stands on the side given. */
    balance(prefix: 'Opening' | 'Closing', signedDebitMinor: bigint, zeroSide: 'Debit' | 'Credit' = 'Debit'): this {
        const side = signedDebitMinor > ZERO ? 'Debit' : signedDebitMinor < ZERO ? 'Credit' : zeroSide;
        return this.money(`${prefix}${side}Balance`, signedDebitMinor < ZERO ? -signedDebitMinor : signedDebitMinor);
    }

    /** What is open now, for the piece that continues after this one. */
    openElements(): string[] {
        return [...this.stack];
    }

    problems(): readonly SaftTextProblem[] {
        return this.found;
    }

    /** The characters written since the last call. */
    take(): string {
        const out = this.chunks.join('');
        this.chunks.length = 0;
        return out;
    }
}
