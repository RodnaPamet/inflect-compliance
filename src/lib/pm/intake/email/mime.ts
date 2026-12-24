/**
 * A bounded MIME parser for received intake email (Islestone module A9c;
 * Islestone's `src/lib/intake/email/mime.ts`, sub-phase 2.6c, same licensor;
 * its owner decision 122). It reads what intake needs and nothing else: the
 * headers (unfolded, RFC 2047 decoded on demand), the first `text/plain` and
 * first `text/html` body that are not attachments (transfer encodings and
 * charsets decoded), and a count of attachments, which are never kept
 * (Islestone keeps a verified sender's from its 4.4d, which comes here with
 * the files area).
 *
 * Bounded on purpose, because the message is untrusted input: at most
 * `MAX_DEPTH` levels of nesting and `MAX_PARTS` parts; anything past those is
 * counted as dropped rather than parsed; and at most `MAX_TEXT_PART_BYTES` of
 * a text part decoded. Every step is linear in the message's length
 * (tests/unit/pm/intake-email-fuzz.test.ts holds it, with the hostile messages
 * Islestone's Hardening H2f and its issues #194 and #221 found). No mail
 * library: the surface is small, and every byte of it is tested here
 * (tests/unit/pm/intake-email-parsing.test.ts).
 */
import { decodeCharset, decodeEncodedWords } from './rfc2047';

export const MAX_DEPTH = 8;
export const MAX_PARTS = 200;
/**
 * How much of a text part's encoded body is decoded (512 KB): far more than
 * the 10,000 characters a request keeps, even as quoted-printable or HTML.
 */
export const MAX_TEXT_PART_BYTES = 512 * 1024;

export interface ParsedHeaders {
    /** Every value of a header, in order (names lower-cased). */
    all(name: string): string[];
    /** The first value, or null. */
    get(name: string): string | null;
}

export interface ParsedEmail {
    headers: ParsedHeaders;
    text: string | null;
    html: string | null;
    /** Every attachment the walk counted, those past the part and depth caps included. */
    attachments: number;
    /** The top-level content type, lower-cased (`multipart/report` is a bounce). */
    contentType: string;
}

interface ContentType {
    type: string;
    params: Record<string, string>;
}

function headerMap(block: string): ParsedHeaders {
    const map = new Map<string, string[]>();
    let current: string | null = null;
    for (const line of block.split(/\r?\n/)) {
        if (/^[ \t]/.test(line) && current !== null) {
            const list = map.get(current)!;
            list[list.length - 1] += ` ${line.trim()}`;
            continue;
        }
        const colon = line.indexOf(':');
        if (colon <= 0) continue;
        current = line.slice(0, colon).trim().toLowerCase();
        const list = map.get(current) ?? [];
        list.push(line.slice(colon + 1).trim());
        map.set(current, list);
    }
    return {
        all: (name) => map.get(name.toLowerCase()) ?? [],
        get: (name) => map.get(name.toLowerCase())?.[0] ?? null,
    };
}

function parseParams(value: string): ContentType {
    const parts = value.split(';');
    const type = (parts.shift() ?? '').trim().toLowerCase() || 'text/plain';
    const params: Record<string, string> = {};
    for (const p of parts) {
        const eq = p.indexOf('=');
        if (eq < 0) continue;
        const key = p.slice(0, eq).trim().toLowerCase().replace(/\*$/, '');
        let val = p.slice(eq + 1).trim();
        if (val.startsWith('"') && val.endsWith('"')) val = val.slice(1, -1);
        params[key] = val;
    }
    return { type, params };
}

/** Split a raw message (as latin1, one char per byte) into its header block and body. */
function splitHead(raw: string): { head: string; body: string } {
    const m = /\r?\n\r?\n/.exec(raw);
    if (!m) return { head: raw, body: '' };
    return { head: raw.slice(0, m.index), body: raw.slice(m.index + m[0].length) };
}

/** A hexadecimal digit's value, or -1. */
function hexValue(code: number): number {
    if (code >= 48 && code <= 57) return code - 48;
    if (code >= 65 && code <= 70) return code - 55;
    if (code >= 97 && code <= 102) return code - 87;
    return -1;
}

/**
 * Quoted-printable to bytes: soft line breaks removed, `=XX` read as a byte,
 * any other character as its low byte. Written into one array of bytes
 * (issue #221): the version that pushed each byte onto a list, testing a
 * slice with a pattern at each `=`, took 9 ms for a 350 KB part; a property
 * holds the two equal.
 */
function decodeQuotedPrintable(body: string): Uint8Array {
    const soft = body.replace(/=\r?\n/g, '');
    const bytes = new Uint8Array(soft.length);
    let n = 0;
    for (let i = 0; i < soft.length; i++) {
        const c = soft.charCodeAt(i);
        if (c === 61 && i + 2 < soft.length) {
            const hi = hexValue(soft.charCodeAt(i + 1));
            const lo = hi < 0 ? -1 : hexValue(soft.charCodeAt(i + 2));
            if (lo >= 0) {
                bytes[n++] = hi * 16 + lo;
                i += 2;
                continue;
            }
        }
        bytes[n++] = c & 0xff;
    }
    return bytes.slice(0, n);
}

function decodeTransfer(body: string, encoding: string | null): Uint8Array {
    switch ((encoding ?? '').trim().toLowerCase()) {
        case 'base64':
            return Uint8Array.from(Buffer.from(body.replace(/[^A-Za-z0-9+/=]/g, ''), 'base64'));
        case 'quoted-printable':
            return decodeQuotedPrintable(body);
        default:
            return Uint8Array.from(Buffer.from(body, 'latin1'));
    }
}

/** A LF with no CR before it. One character of lookbehind: nothing to backtrack over. */
const BARE_LF = /(?<!\r)\n/;
const BARE_LF_ALL = /(?<!\r)\n/g;
/** A character past one byte: the text is not a message's bytes as latin1. */
const NOT_LATIN1 = /[^\u0000-\u00ff]/;

/**
 * `text` with every line break written as CRLF, as `text.replace(/\r?\n/g,
 * '\r\n')` makes it: a LF with no CR before it gains one. A text already in
 * CRLF is returned as it is; a message's bytes (latin1, one character a byte)
 * are rewritten as bytes, in one pass (issue #221).
 */
function withCrlf(text: string): string {
    if (!BARE_LF.test(text)) return text;
    if (NOT_LATIN1.test(text)) return text.replace(BARE_LF_ALL, '\r\n');
    const bytes = Buffer.from(text, 'latin1');
    let bare = 0;
    for (let i = 0; i < bytes.length; i++) if (bytes[i] === 10 && (i === 0 || bytes[i - 1] !== 13)) bare++;
    const out = Buffer.allocUnsafe(bytes.length + bare);
    let n = 0;
    for (let i = 0; i < bytes.length; i++) {
        const c = bytes[i]!;
        if (c === 10 && (i === 0 || bytes[i - 1] !== 13)) out[n++] = 13;
        out[n++] = c;
    }
    return out.toString('latin1');
}

/**
 * A multipart body's parts, each with its line breaks written as CRLF: the
 * lines between one delimiter line (`--boundary`, trailing whitespace allowed)
 * and the next, the close delimiter (`--boundary--`) ending the walk; the
 * preamble and the epilogue are not parts. A line ends at LF or CRLF.
 *
 * One walk over the body, with no array of lines (issue #221, decision 683):
 * only the lines that start with the delimiter are found (by searching for the
 * delimiter and skipping to the next line from any match that does not start
 * one), and a part is one slice of the body with its line breaks rewritten.
 * The version that split the whole body into lines and joined each part's
 * again took 47 ms for a 240 KB message of line breaks; a property holds the
 * two equal.
 *
 * Exported for that property (tests/unit/pm/intake-email-fuzz.test.ts).
 */
export function splitMultipart(body: string, boundary: string): string[] {
    const delimiter = `--${boundary}`;
    const close = `${delimiter}--`;
    const parts: string[] = [];
    /** Where the current part's first line starts, or -1 before the first delimiter. */
    let partStart = -1;
    /** The part from `partStart` up to the line break before `lineStart`. */
    const partBefore = (lineStart: number): string => {
        if (lineStart <= partStart) return '';
        // The break before this line is LF, or CRLF when a CR precedes it within the part.
        const end = lineStart - 1 > partStart && body.charCodeAt(lineStart - 2) === 13 ? lineStart - 2 : lineStart - 1;
        return withCrlf(body.slice(partStart, end));
    };
    let from = 0;
    for (;;) {
        const at = body.indexOf(delimiter, from);
        if (at < 0) break;
        const lf = body.indexOf('\n', at);
        if (at === 0 || body.charCodeAt(at - 1) === 10) {
            // The line as split at LF or CRLF: a CR before the LF belongs to the break.
            const contentEnd = lf < 0 ? body.length : lf > at && body.charCodeAt(lf - 1) === 13 ? lf - 1 : lf;
            const trimmed = body.slice(at, contentEnd).trimEnd();
            if (trimmed === close) {
                if (partStart >= 0) parts.push(partBefore(at));
                return parts;
            }
            if (trimmed === delimiter) {
                if (partStart >= 0) parts.push(partBefore(at));
                partStart = lf < 0 ? body.length : lf + 1;
            }
        }
        // No line before the next one can start with the delimiter.
        if (lf < 0) break;
        from = lf + 1;
    }
    if (partStart >= 0) parts.push(withCrlf(body.slice(partStart)));
    return parts;
}

/** Parse `raw` (the message's bytes). */
export function parseEmail(raw: Uint8Array | string): ParsedEmail {
    const latin1 = typeof raw === 'string' ? Buffer.from(raw, 'utf8').toString('latin1') : Buffer.from(raw).toString('latin1');
    const { head, body } = splitHead(latin1);
    // Header bytes may be raw UTF-8 (RFC 6532); decode them as UTF-8.
    const headers = headerMap(Buffer.from(head, 'latin1').toString('utf8'));
    const out: ParsedEmail = {
        headers,
        text: null,
        html: null,
        attachments: 0,
        contentType: parseParams(headers.get('content-type') ?? 'text/plain').type,
    };
    let parts = 0;

    const walk = (h: ParsedHeaders, b: string, depth: number): void => {
        parts++;
        if (parts > MAX_PARTS || depth > MAX_DEPTH) {
            out.attachments++;
            return;
        }
        const ct = parseParams(h.get('content-type') ?? 'text/plain; charset=us-ascii');
        const disposition = parseParams(h.get('content-disposition') ?? 'inline');
        if (ct.type.startsWith('multipart/') && ct.params.boundary) {
            for (const part of splitMultipart(b, ct.params.boundary)) {
                // Past the cap a part is only counted: its headers are not read
                // (what `walk` would do with it, without the work; H2f).
                if (parts >= MAX_PARTS) {
                    parts++;
                    out.attachments++;
                    continue;
                }
                const split = splitHead(part.startsWith('\r\n') || part.startsWith('\n') ? `\r\n${part}` : part);
                walk(headerMap(Buffer.from(split.head, 'latin1').toString('utf8')), split.body, depth + 1);
            }
            return;
        }
        const named = Boolean(disposition.params.filename || ct.params.name);
        const isAttachment = disposition.type === 'attachment' || named;
        if (!isAttachment && (ct.type === 'text/plain' || ct.type === 'text/html')) {
            // Only the first `MAX_TEXT_PART_BYTES` of a text part are decoded:
            // the request keeps 10,000 characters of it, so decoding the rest
            // of a 10 MB part is work for nothing (H2f).
            const text = decodeCharset(decodeTransfer(b.slice(0, MAX_TEXT_PART_BYTES), h.get('content-transfer-encoding')), ct.params.charset);
            if (ct.type === 'text/plain' && out.text === null) out.text = text;
            else if (ct.type === 'text/html' && out.html === null) out.html = text;
            return;
        }
        out.attachments++;
    };
    walk(headers, body, 0);
    return out;
}

/** A header decoded for display: encoded words decoded, CR, LF and other controls removed. */
export function displayHeader(value: string | null): string {
    if (!value) return '';
    return decodeEncodedWords(value).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
}
