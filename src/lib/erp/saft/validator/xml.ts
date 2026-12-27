/**
 * A small, strict XML reader for untrusted files.
 *
 * Its own, for three reasons: a SAF-T file can be 32 MB, so it reads once and
 * keeps nothing but the open elements; it must refuse what a general reader
 * would obey (a document type, an entity, an outside address); and the verdict
 * on a file must not depend on a library's options. It knows XML 1.0 in UTF-8
 * with namespaces, and stops at the first fault: after one, nothing that
 * follows can be trusted to mean what it says.
 */

export type XmlAttribute = { readonly prefix: string; readonly local: string; readonly ns: string; readonly value: string };
export type XmlName = { readonly prefix: string; readonly local: string; readonly ns: string };
export type XmlDeclaration = { readonly prefix: string; readonly ns: string };
export type XmlFault = { readonly code: string; readonly detail: string; readonly offset: number };

export interface XmlHandler {
    /** Return false to stop reading: the caller has seen enough. */
    open(name: XmlName, attributes: readonly XmlAttribute[], declared: readonly XmlDeclaration[], offset: number): boolean;
    text(value: string, offset: number): void;
    close(offset: number): void;
}

export const XML_MAX_DEPTH = 64;
const MAX_ATTRIBUTES = 64;
const DECODE_PIECE = 65_536;
/** The mark, twelve characters and the semicolon. */
const LONGEST_REFERENCE = 14;
const XML_NS = 'http://www.w3.org/XML/1998/namespace';
const XMLNS_NS = 'http://www.w3.org/2000/xmlns/';

const START = '_A-Za-z\\u00C0-\\u00D6\\u00D8-\\u00F6\\u00F8-\\u02FF\\u0370-\\u037D\\u037F-\\u1FFF\\u200C-\\u200D\\u2070-\\u218F\\u2C00-\\u2FEF\\u3001-\\uD7FF\\uF900-\\uFDCF\\uFDF0-\\uFFFD\\u{10000}-\\u{EFFFF}';
const PART = `[${START}][${START}\\-.0-9\\u00B7\\u0300-\\u036F\\u203F-\\u2040]*`;
const QNAME = new RegExp(`^(?:(${PART}):)?(${PART})$`, 'u');
const DECLARATION = /^<\?xml\s+version\s*=\s*(["'])(1\.[0-9]+)\1(?:\s+encoding\s*=\s*(["'])([A-Za-z][A-Za-z0-9._-]*)\3)?(?:\s+standalone\s*=\s*(["'])(?:yes|no)\5)?\s*\?>/;
const ENTITIES: Readonly<Record<string, string>> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

/** Carries a fault up to `readXml`, which is the only place that sees it. */
class Stop extends Error {
    constructor(readonly fault: XmlFault) {
        super(fault.code);
    }
}

const isSpace = (code: number) => code === 32 || code === 10 || code === 9 || code === 13;
const isXmlCharacter = (code: number) =>
    code >= 32 ? code < 0xd800 || (code > 0xdfff && code !== 0xfffe && code !== 0xffff && code <= 0x10ffff) : code === 9 || code === 10 || code === 13;

type Scope = { readonly prefixes: ReadonlyMap<string, string>; readonly names: Map<string, XmlName> };
type Open = { readonly raw: string; readonly scoped: boolean };

class Reader {
    private at = 0;
    private rootSeen = false;
    private readonly stack: Open[] = [];
    private readonly scopes: Scope[] = [{ prefixes: new Map([['xml', XML_NS], ['', '']]), names: new Map() }];
    /** Where each of these is found next, so that no search crosses the file twice. */
    private readonly ahead = new Map<string, number>();

    constructor(private readonly source: string, private readonly handler: XmlHandler) {}

    run(): void {
        this.checkCharacters();
        this.at = this.source.charCodeAt(0) === 0xfeff ? 1 : 0;
        this.readDeclaration();
        const { source } = this;
        while (this.at < source.length) {
            if (source.charCodeAt(this.at) !== 60) {
                this.readText();
                continue;
            }
            const next = source.charCodeAt(this.at + 1);
            if (next === 47) this.readClose();
            else if (next === 33) this.readMarkup();
            else if (next === 63) this.readInstruction();
            else if (!this.readOpen()) return;
        }
        if (this.stack.length > 0) {
            this.fail('XML_TRUNCATED', `The file ends inside ${this.stack[this.stack.length - 1].raw}: it was cut short.`, source.length);
        }
        if (!this.rootSeen) this.fail('XML_NO_ROOT', 'The file holds no element.', 0);
    }

    private fail(code: string, detail: string, offset = this.at): never {
        throw new Stop({ code, detail, offset });
    }

    private find(needle: string, from: number): number {
        const known = this.ahead.get(needle);
        if (known !== undefined && known >= from) return known;
        const found = this.source.indexOf(needle, from);
        const place = found === -1 ? Infinity : found;
        this.ahead.set(needle, place);
        return place;
    }

    private checkCharacters(): void {
        const { source } = this;
        for (let i = 0; i < source.length; i += 1) {
            const code = source.charCodeAt(i);
            if ((code < 32 && !isSpace(code)) || code === 0xfffe || code === 0xffff) {
                this.fail('XML_CHARACTER', 'The file holds a character that XML does not allow.', i);
            }
        }
    }

    private readDeclaration(): void {
        const { source } = this;
        if (!source.startsWith('<?xml', this.at) || !isSpace(source.charCodeAt(this.at + 5))) return;
        const match = DECLARATION.exec(source.slice(this.at, this.at + 300));
        if (!match) return this.fail('XML_DECLARATION', 'The XML declaration on the first line is malformed.');
        if (match[2] !== '1.0') this.fail('XML_DECLARATION', 'The file must be XML 1.0.');
        if (match[4] && match[4].toUpperCase() !== 'UTF-8') this.fail('XML_ENCODING', 'The file must be in UTF-8.');
        this.at += match[0].length;
    }

    private readText(): void {
        const { source, at } = this;
        const lower = source.indexOf('<', at);
        const end = lower === -1 ? source.length : lower;
        if (this.stack.length === 0) {
            for (let i = at; i < end; i += 1) {
                if (!isSpace(source.charCodeAt(i))) this.fail('XML_TEXT_OUTSIDE_ROOT', 'There is text outside the root element.', i);
            }
            this.at = end;
            return;
        }
        if (this.find(']]>', at) < end) this.fail('XML_MALFORMED', 'The marks ]]> are not allowed in text.', this.find(']]>', at));
        this.handler.text(this.decode(at, end, false), at);
        this.at = end;
    }

    private decode(from: number, to: number, attribute: boolean): string {
        let value = this.source.slice(from, to);
        if (this.find('\r', from) < to) value = value.replace(/\r\n?/g, '\n');
        if (attribute) value = value.replace(/[\n\t]/g, ' ');
        if (this.find('&', from) >= to) return value;
        // In pieces: a text of nothing but references would otherwise hold a match for each at once.
        let plain = '';
        for (let start = 0; start < value.length;) {
            let end = Math.min(start + DECODE_PIECE, value.length);
            if (end < value.length) {
                const last = value.lastIndexOf('&', end - 1);
                if (last > end - LONGEST_REFERENCE) end = last;
            }
            plain += value.slice(start, end).replace(/&([^;&\s]{0,12};?)?/g, (_whole, name: string | undefined) => this.reference(name ?? '', from));
            start = end;
        }
        return plain;
    }

    private reference(written: string, offset: number): string {
        const name = written.endsWith(';') ? written.slice(0, -1) : '';
        const known = Object.hasOwn(ENTITIES, name) ? ENTITIES[name] : this.characterReference(name);
        return known ?? this.fail('XML_ENTITY', 'The file uses an entity other than the five XML defines.', offset);
    }

    private characterReference(name: string): string | null {
        const match = /^#(?:x([0-9a-fA-F]{1,6})|([0-9]{1,7}))$/.exec(name);
        if (!match) return null;
        const code = match[1] ? parseInt(match[1], 16) : parseInt(match[2], 10);
        return isXmlCharacter(code) ? String.fromCodePoint(code) : null;
    }

    private readMarkup(): void {
        const { source, at } = this;
        if (source.startsWith('<!--', at)) {
            const end = source.indexOf('--', at + 4);
            if (end === -1) this.fail('XML_TRUNCATED', 'A comment is never closed.');
            if (source.charCodeAt(end + 2) !== 62) this.fail('XML_MALFORMED', 'A comment holds two hyphens in a row.', end);
            this.at = end + 3;
            return;
        }
        if (source.startsWith('<![CDATA[', at)) {
            if (this.stack.length === 0) this.fail('XML_TEXT_OUTSIDE_ROOT', 'There is text outside the root element.');
            const end = source.indexOf(']]>', at + 9);
            if (end === -1) this.fail('XML_TRUNCATED', 'A CDATA section is never closed.');
            this.handler.text(source.slice(at + 9, end).replace(/\r\n?/g, '\n'), at + 9);
            this.at = end + 3;
            return;
        }
        if (/^<!DOCTYPE/i.test(source.slice(at, at + 9))) {
            this.fail('XML_DOCTYPE', 'The file declares a document type. It is refused unread: it could define entities or point outside the file.');
        }
        this.fail('XML_MALFORMED', 'There is a mark that is neither an element, a comment nor text.');
    }

    private readInstruction(): void {
        const end = this.source.indexOf('?>', this.at + 2);
        if (end === -1) this.fail('XML_TRUNCATED', 'A processing instruction is never closed.');
        const target = /^[^\s?]*/.exec(this.source.slice(this.at + 2, Math.min(end, this.at + 80)))?.[0] ?? '';
        if (!QNAME.test(target) || target.includes(':')) this.fail('XML_MALFORMED', 'A processing instruction has no valid name.');
        if (target.toLowerCase() === 'xml') this.fail('XML_DECLARATION', 'The XML declaration must be the very first thing in the file.');
        this.at = end + 2;
    }

    private readClose(): void {
        const { source, at } = this;
        const open = this.stack.pop();
        if (!open) return this.fail('XML_MALFORMED', 'A closing tag has no opening one.');
        let end = at + 2 + open.raw.length;
        const same = source.startsWith(open.raw, at + 2);
        while (same && isSpace(source.charCodeAt(end))) end += 1;
        if (!same || source.charCodeAt(end) !== 62) {
            if (end >= source.length || source.indexOf('>', at) === -1) {
                this.fail('XML_TRUNCATED', `The file ends inside ${open.raw}: it was cut short.`);
            }
            this.fail('XML_MALFORMED', `The tag that closes here should close ${open.raw}.`);
        }
        if (open.scoped) this.scopes.pop();
        this.at = end + 1;
        this.handler.close(at);
    }

    /** False when the handler wants no more. */
    private readOpen(): boolean {
        const { source, at } = this;
        if (this.stack.length === 0 && this.rootSeen) this.fail('XML_MALFORMED', 'There is a second root element.');
        if (this.stack.length >= XML_MAX_DEPTH) this.fail('XML_TOO_DEEP', `Elements are nested more than ${XML_MAX_DEPTH} deep.`);
        this.rootSeen = true;
        const raw = this.word(at + 1);
        this.at = at + 1 + raw.length;
        const code = source.charCodeAt(this.at);
        const { attributes, declared } = code === 62 ? NOTHING : this.readAttributes();
        const empty = source.charCodeAt(this.at) === 47;
        this.at += empty ? 2 : 1;

        if (declared.length > 0) {
            const prefixes = new Map(this.scope().prefixes);
            for (const one of declared) prefixes.set(one.prefix, one.ns);
            this.scopes.push({ prefixes, names: new Map() });
        }
        const name = this.resolve(raw, at);
        const resolved = attributes.map((one) => this.resolveAttribute(one, at));
        for (let i = 1; i < resolved.length; i += 1) {
            for (let k = 0; k < i; k += 1) {
                if (resolved[i].local === resolved[k].local && resolved[i].ns === resolved[k].ns) {
                    this.fail('XML_MALFORMED', 'An element carries the same attribute twice.', at);
                }
            }
        }
        if (!this.handler.open(name, resolved, declared, at)) return false;
        if (!empty) {
            this.stack.push({ raw, scoped: declared.length > 0 });
            return true;
        }
        if (declared.length > 0) this.scopes.pop();
        this.handler.close(at);
        return true;
    }

    private scope(): Scope {
        return this.scopes[this.scopes.length - 1];
    }

    private word(from: number): string {
        const { source } = this;
        let end = from;
        for (; end < source.length; end += 1) {
            const code = source.charCodeAt(end);
            if (code === 62 || code === 47 || code === 61 || code === 60 || isSpace(code)) break;
        }
        return source.slice(from, end);
    }

    private split(raw: string, at: number): { prefix: string; local: string } {
        const match = raw.length <= 200 ? QNAME.exec(raw) : null;
        if (!match) {
            if (at + 1 + raw.length >= this.source.length) this.fail('XML_TRUNCATED', 'The file ends inside a tag: it was cut short.', at);
            return this.fail('XML_MALFORMED', 'An element or attribute has no valid name.', at);
        }
        return { prefix: match[1] ?? '', local: match[2] };
    }

    private resolve(raw: string, at: number): XmlName {
        const scope = this.scope();
        const known = scope.names.get(raw);
        if (known) return known;
        const { prefix, local } = this.split(raw, at);
        const ns = scope.prefixes.get(prefix);
        if (ns === undefined || prefix === 'xmlns') return this.fail('XML_PREFIX', `The prefix ${prefix} is not declared.`, at);
        const name = { prefix, local, ns };
        scope.names.set(raw, name);
        return name;
    }

    private resolveAttribute(one: { prefix: string; local: string; value: string }, at: number): XmlAttribute {
        if (one.prefix === '') return { ...one, ns: '' };
        const ns = this.scope().prefixes.get(one.prefix);
        if (ns === undefined) return this.fail('XML_PREFIX', `The prefix ${one.prefix} is not declared.`, at);
        return { ...one, ns };
    }

    private readAttributes() {
        const { source, at: tag } = this;
        const attributes: { prefix: string; local: string; value: string }[] = [];
        const declared: XmlDeclaration[] = [];
        for (;;) {
            const before = this.at;
            this.skipSpace();
            const code = source.charCodeAt(this.at);
            if (code === 62 || (code === 47 && source.charCodeAt(this.at + 1) === 62)) return { attributes, declared };
            if (Number.isNaN(code)) this.fail('XML_TRUNCATED', 'The file ends inside a tag: it was cut short.', tag);
            if (before === this.at) this.fail('XML_MALFORMED', 'A tag is malformed.');
            if (attributes.length + declared.length >= MAX_ATTRIBUTES) this.fail('XML_MALFORMED', 'A tag carries too many attributes.');
            const { prefix, local, value } = this.readAttribute();
            if (prefix === 'xmlns' || (prefix === '' && local === 'xmlns')) this.declare(declared, prefix === '' ? '' : local, value);
            else attributes.push({ prefix, local, value });
        }
    }

    private readAttribute() {
        const { source } = this;
        const start = this.at;
        const raw = this.word(start);
        const { prefix, local } = this.split(raw, start);
        this.at += raw.length;
        this.skipSpace();
        if (source.charCodeAt(this.at) !== 61) this.fail('XML_MALFORMED', 'An attribute has no value.');
        this.at += 1;
        this.skipSpace();
        const quote = source.charAt(this.at);
        if (quote !== '"' && quote !== "'") this.fail('XML_MALFORMED', 'The value of an attribute is not in quotation marks.');
        const end = source.indexOf(quote, this.at + 1);
        if (end === -1) this.fail('XML_TRUNCATED', 'The file ends inside an attribute: it was cut short.');
        const lower = source.indexOf('<', this.at);
        if (lower !== -1 && lower < end) this.fail('XML_MALFORMED', 'The value of an attribute holds a < mark.', lower);
        const value = this.decode(this.at + 1, end, true);
        this.at = end + 1;
        return { prefix, local, value };
    }

    private declare(declared: XmlDeclaration[], prefix: string, ns: string): void {
        const reserved = prefix === 'xmlns' || ns === XMLNS_NS || (prefix === 'xml') !== (ns === XML_NS);
        if (reserved || (prefix !== '' && ns === '')) this.fail('XML_PREFIX', 'A namespace declaration is not allowed.');
        if (declared.some((one) => one.prefix === prefix)) this.fail('XML_MALFORMED', 'An element declares the same prefix twice.');
        declared.push({ prefix, ns });
    }

    private skipSpace(): void {
        while (isSpace(this.source.charCodeAt(this.at))) this.at += 1;
    }
}

const NOTHING: { attributes: { prefix: string; local: string; value: string }[]; declared: XmlDeclaration[] } = { attributes: [], declared: [] };

/** Reads the whole text into the handler. Null when it is well formed (or the handler stopped it). */
export function readXml(source: string, handler: XmlHandler): XmlFault | null {
    try {
        new Reader(source, handler).run();
        return null;
    } catch (error) {
        if (error instanceof Stop) return error.fault;
        throw error;
    }
}

/** Turns offsets into line numbers. Built on the first question: a clean file never asks. */
export class LineIndex {
    private starts: number[] | null = null;

    constructor(private readonly source: string) {}

    lineOf(offset: number): number {
        if (!this.starts) {
            this.starts = [0];
            for (let i = this.source.indexOf('\n'); i !== -1; i = this.source.indexOf('\n', i + 1)) this.starts.push(i + 1);
        }
        let low = 0;
        let high = this.starts.length - 1;
        while (low < high) {
            const middle = (low + high + 1) >> 1;
            if (this.starts[middle] <= offset) low = middle;
            else high = middle - 1;
        }
        return low + 1;
    }
}
