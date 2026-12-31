/**
 * The XML of a spreadsheet, read in pieces.
 *
 * It reads what the parts of an .xlsx are made of (elements, attributes, text,
 * CDATA, comments) and refuses the rest. A document type or an entity
 * declaration is refused where it starts, before a byte of it is interpreted,
 * and the only entities that exist are the five XML names and numeric
 * characters: there is nothing here that could expand, fetch or include
 * anything. Every token is bounded, so a tag that never closes is refused
 * rather than collected.
 *
 * Written here rather than taken from a library for those bounds: `sax` and
 * `saxes` parse a document type and collect a token of any length.
 */
import { flatText } from './csv-text';
import { TabularRefusal } from './types';

export interface XmlHandler {
    /** `name` without its prefix; `tag` is everything between `<` and `>`, for `attribute`. */
    open(name: string, tag: string, depth: number): void;
    close(name: string, depth: number): void;
    /** Text inside the current element, possibly in several pieces. */
    text(piece: string): void;
}

const MAX_TAG_CHARS = 64 * 1024;
const MAX_DEPTH = 64;
/** The longest reference that is one: `&#x10FFFF;`. */
const MAX_REFERENCE_CHARS = 12;

const damaged = () => new TabularRefusal('TABULAR_WORKBOOK_DAMAGED');

const NAMED: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };

/** Text with its references replaced; refuses one that is not predefined or a character. */
export function decodeReferences(text: string): string {
    if (!text.includes('&')) return text;
    return text.replace(/&([^;&]*)(;?)/g, (_whole, body: string, semicolon: string) => {
        if (semicolon === '') throw damaged();
        const named = Object.hasOwn(NAMED, body) ? NAMED[body] : undefined;
        if (named !== undefined) return named;
        const numeric = /^#(?:x([0-9a-fA-F]{1,6})|([0-9]{1,7}))$/.exec(body);
        // An entity nothing declares, because a declaration is refused.
        if (!numeric) throw new TabularRefusal('TABULAR_XML_NOT_ALLOWED');
        const code = numeric[1] ? parseInt(numeric[1], 16) : parseInt(numeric[2]!, 10);
        if (code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) throw damaged();
        return String.fromCodePoint(code);
    });
}

const isSpace = (c: number) => c === 32 || c === 9 || c === 10 || c === 13;

/** Calls `each` with every attribute of a tag, value still encoded, until it answers true. */
function walkAttributes(tag: string, each: (name: string, raw: string) => boolean | void): void {
    let i = 0;
    const n = tag.length;
    while (i < n && !isSpace(tag.charCodeAt(i)) && tag.charCodeAt(i) !== 47) i++;
    for (;;) {
        while (i < n && (isSpace(tag.charCodeAt(i)) || tag.charCodeAt(i) === 47)) i++;
        if (i >= n) return;
        const eq = tag.indexOf('=', i);
        if (eq === -1) throw damaged();
        const name = tag.slice(i, eq).trimEnd();
        i = eq + 1;
        while (i < n && isSpace(tag.charCodeAt(i))) i++;
        const quote = tag[i];
        if (quote !== '"' && quote !== "'") throw damaged();
        const end = tag.indexOf(quote, i + 1);
        if (end === -1) throw damaged();
        if (each(name, tag.slice(i + 1, end))) return;
        i = end + 1;
    }
}

/** One attribute of a tag, by its full name (`r:id`), or undefined. */
export function attribute(tag: string, name: string): string | undefined {
    let found: string | undefined;
    walkAttributes(tag, (n, raw) => {
        if (n !== name) return false;
        found = decodeReferences(raw);
        return true;
    });
    return found;
}

/** The first attribute with a prefix and this local name: `r:id`, whatever `r` is called. */
export function prefixedAttribute(tag: string, local: string): string | undefined {
    let found: string | undefined;
    walkAttributes(tag, (n, raw) => {
        if (!n.endsWith(`:${local}`) || n.startsWith('xmlns:')) return false;
        found = decodeReferences(raw);
        return true;
    });
    return found;
}

const localName = (name: string) => name.slice(name.indexOf(':') + 1);

export class XmlStream {
    private carry = '';
    /** Inside a construct that ends with this string. */
    private until: '-->' | '?>' | ']]>' | null = null;
    private readonly stack: string[] = [];
    private rootSeen = false;

    constructor(private readonly handler: XmlHandler) {}

    push(piece: string): void {
        const text = flatText(this.carry, piece);
        this.carry = '';
        let i = 0;
        while (i < text.length) {
            if (this.until !== null) {
                const end = text.indexOf(this.until, i);
                const stop = end === -1 ? Math.max(i, text.length - this.until.length + 1) : end;
                if (this.until === ']]>' && stop > i) this.handler.text(text.slice(i, stop));
                if (end === -1) {
                    this.carry = text.slice(stop);
                    return;
                }
                i = end + this.until.length;
                this.until = null;
                continue;
            }
            const lt = text.indexOf('<', i);
            if (lt !== i) {
                let to = lt === -1 ? text.length : lt;
                if (lt === -1) {
                    // A reference may go on in the next piece.
                    const amp = text.lastIndexOf('&');
                    if (amp >= i && text.indexOf(';', amp) === -1) {
                        if (text.length - amp > MAX_REFERENCE_CHARS) throw damaged();
                        to = amp;
                    }
                }
                if (to > i && this.stack.length > 0) this.handler.text(decodeReferences(text.slice(i, to)));
                if (lt === -1) {
                    this.carry = text.slice(to);
                    return;
                }
                i = lt;
            }
            const next = text.charCodeAt(i + 1);
            if (next === 33 /* ! */) {
                if (text.startsWith('<!--', i)) {
                    this.until = '-->';
                    i += 4;
                } else if (text.startsWith('<![CDATA[', i)) {
                    if (this.stack.length === 0) throw damaged();
                    this.until = ']]>';
                    i += 9;
                } else if (text.length - i < 9 && ('<!--'.startsWith(text.slice(i)) || '<![CDATA['.startsWith(text.slice(i)))) {
                    this.carry = text.slice(i);
                    return;
                } else {
                    // `<!DOCTYPE`, `<!ENTITY` and every other declaration.
                    throw new TabularRefusal('TABULAR_XML_NOT_ALLOWED');
                }
                continue;
            }
            if (next === 63 /* ? */) {
                this.until = '?>';
                i += 2;
                continue;
            }
            const gt = this.tagEnd(text, i + 1);
            if (gt === -1) {
                if (text.length - i > MAX_TAG_CHARS) throw damaged();
                this.carry = text.slice(i);
                return;
            }
            this.tag(text.slice(i + 1, gt));
            i = gt + 1;
        }
    }

    /** Refuse a document that stopped part way. */
    end(): void {
        if (this.carry !== '' || this.until !== null || this.stack.length > 0 || !this.rootSeen) throw damaged();
    }

    /** The `>` that ends a tag, past any inside an attribute's quotes. */
    private tagEnd(text: string, from: number): number {
        let quote = 0;
        for (let i = from; i < text.length; i++) {
            const c = text.charCodeAt(i);
            if (quote !== 0) {
                if (c === quote) quote = 0;
            } else if (c === 34 || c === 39) quote = c;
            else if (c === 62) return i;
        }
        return -1;
    }

    private tag(tag: string): void {
        if (tag.charCodeAt(0) === 47 /* / */) {
            const name = tag.slice(1).trimEnd();
            if (this.stack.pop() !== name) throw damaged();
            this.handler.close(localName(name), this.stack.length + 1);
            return;
        }
        const empty = tag.endsWith('/');
        let end = 0;
        while (end < tag.length && !isSpace(tag.charCodeAt(end)) && tag.charCodeAt(end) !== 47) end++;
        const name = tag.slice(0, end);
        if (name === '') throw damaged();
        if (this.stack.length === 0) {
            if (this.rootSeen) throw damaged();
            this.rootSeen = true;
        }
        if (this.stack.length >= MAX_DEPTH) throw damaged();
        const local = localName(name);
        this.handler.open(local, tag, this.stack.length + 1);
        if (empty) this.handler.close(local, this.stack.length + 1);
        else this.stack.push(name);
    }
}
