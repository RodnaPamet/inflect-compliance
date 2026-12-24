/**
 * WEB BOT AUTH — a strict RFC 8941 structured-field PARSER for the three
 * headers a stranger's signed request carries (`Signature-Input`, `Signature`,
 * `Signature-Agent`).
 *
 * Pure, no I/O, never throws: a header that is not exactly the grammar is
 * `null`, whole. Every byte here was chosen by whoever sent the request, so:
 *
 *   - the caller names a length cap and it is checked first;
 *   - the counts of members, inner-list items and parameters are capped;
 *   - the scan is one left-to-right pass that never backtracks;
 *   - a duplicate dictionary key or parameter is REFUSED, where RFC 8941 keeps
 *     the last. Two readers of one header that keep different ones would judge
 *     two different signatures, and no signer needs to send one twice.
 *
 * Every value keeps its `raw` text. RFC 9421 signs the `@signature-params`
 * member and a dictionary member as they are SERIALISED, and a conformant
 * signer sends exactly that serialisation, so the text as received is the text
 * to verify. A sender that signs one spelling and sends another does not
 * verify, which is the safe direction.
 *
 * It is a parser and nothing else: what a signature must say is `verify.ts`.
 */

export type BareItem =
    | { readonly type: 'integer' | 'decimal'; readonly value: number }
    | { readonly type: 'string' | 'token'; readonly value: string }
    | { readonly type: 'bytes'; readonly value: Buffer }
    | { readonly type: 'boolean'; readonly value: boolean };

export type Parameters = ReadonlyMap<string, BareItem>;

export interface Item {
    readonly kind: 'item';
    readonly value: BareItem;
    readonly params: Parameters;
    /** The item as received, parameters included. */
    readonly raw: string;
}

export interface InnerList {
    readonly kind: 'inner-list';
    readonly items: readonly Item[];
    readonly params: Parameters;
    /** The list as received, parameters included. */
    readonly raw: string;
}

export type Member = Item | InnerList;

/** Far more than any known signer sends; past them the header is refused, not cut. */
export const MAX_DICTIONARY_MEMBERS = 8;
export const MAX_INNER_LIST_ITEMS = 16;
export const MAX_PARAMETERS = 16;

/** Thrown inside the scanner only; the two exported functions turn it into `null`. */
class Malformed extends Error {}

const KEY_START = /[a-z*]/;
const KEY_CHAR = /[a-z0-9_.*-]/;
const TOKEN_START = /[A-Za-z*]/;
const TOKEN_CHAR = /[A-Za-z0-9!#$%&'*+.^_`|~:/-]/;
const DIGIT = /[0-9]/;
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

class Scanner {
    private pos = 0;

    constructor(private readonly text: string) {}

    get done(): boolean {
        return this.pos >= this.text.length;
    }

    private peek(): string {
        return this.text.charAt(this.pos);
    }

    private take(expected: string): void {
        if (this.peek() !== expected) throw new Malformed();
        this.pos += 1;
    }

    private run(allowed: RegExp): string {
        const start = this.pos;
        while (!this.done && allowed.test(this.peek())) this.pos += 1;
        return this.text.slice(start, this.pos);
    }

    skipSpaces(): void {
        while (this.peek() === ' ') this.pos += 1;
    }

    private skipOptionalWhitespace(): void {
        while (this.peek() === ' ' || this.peek() === '\t') this.pos += 1;
    }

    private key(): string {
        if (!KEY_START.test(this.peek())) throw new Malformed();
        return this.run(KEY_CHAR);
    }

    private number(): BareItem {
        let sign = 1;
        if (this.peek() === '-') {
            sign = -1;
            this.pos += 1;
        }
        const whole = this.run(DIGIT);
        if (whole.length === 0 || whole.length > 15) throw new Malformed();
        if (this.peek() !== '.') return { type: 'integer', value: sign * Number(whole) };
        this.pos += 1;
        const fraction = this.run(DIGIT);
        if (whole.length > 12 || fraction.length === 0 || fraction.length > 3) throw new Malformed();
        return { type: 'decimal', value: sign * Number(`${whole}.${fraction}`) };
    }

    private string(): BareItem {
        this.take('"');
        let out = '';
        for (;;) {
            if (this.done) throw new Malformed();
            const c = this.peek();
            this.pos += 1;
            if (c === '"') return { type: 'string', value: out };
            if (c === '\\') {
                const escaped = this.peek();
                if (escaped !== '"' && escaped !== '\\') throw new Malformed();
                this.pos += 1;
                out += escaped;
            } else if (c < ' ' || c > '~') {
                throw new Malformed();
            } else {
                out += c;
            }
        }
    }

    private bytes(): BareItem {
        this.take(':');
        const end = this.text.indexOf(':', this.pos);
        if (end < 0) throw new Malformed();
        const encoded = this.text.slice(this.pos, end);
        if (encoded.length % 4 !== 0 || !BASE64.test(encoded)) throw new Malformed();
        this.pos = end + 1;
        return { type: 'bytes', value: Buffer.from(encoded, 'base64') };
    }

    private boolean(): BareItem {
        this.take('?');
        const c = this.peek();
        if (c !== '0' && c !== '1') throw new Malformed();
        this.pos += 1;
        return { type: 'boolean', value: c === '1' };
    }

    private bareItem(): BareItem {
        const c = this.peek();
        if (c === '"') return this.string();
        if (c === ':') return this.bytes();
        if (c === '?') return this.boolean();
        if (c === '-' || DIGIT.test(c)) return this.number();
        if (TOKEN_START.test(c)) return { type: 'token', value: this.run(TOKEN_CHAR) };
        throw new Malformed();
    }

    private parameters(): Parameters {
        const params = new Map<string, BareItem>();
        while (this.peek() === ';') {
            this.pos += 1;
            this.skipSpaces();
            const key = this.key();
            if (params.has(key) || params.size >= MAX_PARAMETERS) throw new Malformed();
            if (this.peek() === '=') {
                this.pos += 1;
                params.set(key, this.bareItem());
            } else {
                params.set(key, { type: 'boolean', value: true });
            }
        }
        return params;
    }

    item(): Item {
        const start = this.pos;
        const value = this.bareItem();
        const params = this.parameters();
        return { kind: 'item', value, params, raw: this.text.slice(start, this.pos) };
    }

    private innerList(): InnerList {
        const start = this.pos;
        this.take('(');
        const items: Item[] = [];
        for (;;) {
            this.skipSpaces();
            if (this.peek() === ')') {
                this.pos += 1;
                break;
            }
            if (items.length >= MAX_INNER_LIST_ITEMS) throw new Malformed();
            items.push(this.item());
            if (this.peek() !== ' ' && this.peek() !== ')') throw new Malformed();
        }
        const params = this.parameters();
        return { kind: 'inner-list', items, params, raw: this.text.slice(start, this.pos) };
    }

    dictionary(): ReadonlyMap<string, Member> {
        const out = new Map<string, Member>();
        while (!this.done) {
            const key = this.key();
            if (out.has(key) || out.size >= MAX_DICTIONARY_MEMBERS) throw new Malformed();
            if (this.peek() === '=') {
                this.pos += 1;
                out.set(key, this.peek() === '(' ? this.innerList() : this.item());
            } else {
                const start = this.pos;
                const params = this.parameters();
                out.set(key, {
                    kind: 'item',
                    value: { type: 'boolean', value: true },
                    params,
                    raw: `?1${this.text.slice(start, this.pos)}`,
                });
            }
            this.skipOptionalWhitespace();
            if (this.done) break;
            this.take(',');
            this.skipOptionalWhitespace();
            if (this.done) throw new Malformed(); // a trailing comma
        }
        return out;
    }
}

function scan<T>(input: string, maxLength: number, read: (s: Scanner) => T): T | null {
    if (input.length > maxLength) return null;
    const scanner = new Scanner(input);
    try {
        scanner.skipSpaces();
        const value = read(scanner);
        scanner.skipSpaces();
        return scanner.done ? value : null;
    } catch (err) {
        if (err instanceof Malformed) return null;
        throw err;
    }
}

/** RFC 8941 §4.2.2, strict; `null` when the header is longer than `maxLength` or not a dictionary. */
export function parseDictionary(input: string, maxLength: number): ReadonlyMap<string, Member> | null {
    return scan(input, maxLength, (s) => s.dictionary());
}

/** RFC 8941 §4.2.3, strict; `null` when the header is longer than `maxLength` or not one item. */
export function parseItem(input: string, maxLength: number): Item | null {
    return scan(input, maxLength, (s) => s.item());
}
