/**
 * Property tests of the PM module's inbound email parsers (Islestone module
 * A9c; Islestone's `tests/unit/intake/fuzz/email-parsers.test.ts`, its
 * Hardening H2f and its issues #194 and #221, same licensor): `mime.ts`,
 * `rfc2047.ts`, `text.ts` and `content.ts` under `src/lib/pm/intake/email/`,
 * over messages mutated from the seed corpus (`tests/helpers/pm-email-fuzz.ts`).
 *
 * For any message mutated from the corpus, up to `MESSAGE_MAX_BYTES`:
 *   - parsing never throws;
 *   - it finishes in under 50 ms (a pattern that backtracks shows as a
 *     timeout, not as a slow night);
 *   - the output is bounded: a title of 1 to 200 characters with no control
 *     character, a body of at most 10,000, an address with no whitespace,
 *     an attachment count no larger than the message's lines;
 *   - no markup re-forms in what is stored (`<scr<script>ipt>`): the title and
 *     body as the usecase sanitises them hold no element when read as HTML.
 * And at the raw message's own cap, 10 MB (`RAW_EMAIL_MAX_BYTES`), every
 * hostile shape finishes within two seconds: linear time, where a quadratic
 * step takes minutes. Each linear rewrite is held equal to the version it
 * replaced. An attachment's name and bytes (4.4d) come with the files area.
 */
import sanitizeHtml from 'sanitize-html';

import { contentFromRaw, MAX_BODY, MAX_HEADER_SCAN, MAX_HTML_SCAN, MAX_TEXT_SCAN, MAX_TITLE } from '@/lib/pm/intake/email/content';
import { displayHeader, MAX_DEPTH, parseEmail, splitMultipart } from '@/lib/pm/intake/email/mime';
import { RAW_EMAIL_MAX_BYTES } from '@/lib/pm/intake/email/resend-download';
import { decodeEncodedWords } from '@/lib/pm/intake/email/rfc2047';
import { decodeEntities, htmlToText, stripQuotedHistory } from '@/lib/pm/intake/email/text';
import { sanitizePlainText } from '@/lib/security/sanitize';

import { anyText, bestTimeMs, hostileRun, listOf, loadEmailCorpus, pieces } from '../../helpers/pm-email-fuzz';
import { holds, type Draw } from '../../helpers/pm-seeded-random';

/** The largest message a mutation makes. */
const MESSAGE_MAX_BYTES = 256 * 1024;
const PER_MESSAGE_MS = 50;
const AT_CAP_MS = 2_000;
const AUTHSERV = 'mx.inbound.test';

const corpus = loadEmailCorpus();
const latin1 = (b: Uint8Array) => Buffer.from(b).toString('latin1');
/** A string's UTF-8 bytes, one latin1 character each, so it splices into a raw message. */
const utf8 = (s: string) => Buffer.from(s, 'utf8').toString('latin1');

/** Pieces that matter to a MIME, header, HTML or quoting parser. */
const TOKENS = [
    '\r\n',
    '\n',
    '\r',
    '\r\n\r\n',
    '\r\n ',
    '--',
    '--p\r\n',
    '--p--',
    'Content-Type: multipart/mixed; boundary="p"\r\n',
    'Content-Type: text/html; charset=utf-8\r\n',
    'Content-Type: message/rfc822\r\n',
    'Content-Transfer-Encoding: base64\r\n',
    'Content-Transfer-Encoding: quoted-printable\r\n',
    'Content-Disposition: attachment; filename="x.bin"\r\n',
    "Content-Disposition: attachment; filename*=UTF-8''%E2%82%AC%2F..%5C.txt\r\n",
    '; filename="',
    '\\"',
    '%',
    '=?utf-8?B?',
    '=?x-unknown?Q?',
    '?=',
    '=',
    '=\r\n',
    '=ZZ',
    '<',
    '>',
    '<blockquote>',
    '</blockquote>',
    '<blockquote',
    '<li',
    '<p ',
    '<br',
    '<scr<script>ipt>',
    '<script>alert(1)</script>',
    '<img src=x onerror=alert(1)>',
    '&#x',
    '&lt;script&gt;',
    '&#60;svg onload=alert(1)&#62;',
    '\u0000',
    utf8('\u202e'),
    utf8('\u2066'),
    utf8('\u200b'),
    utf8('Принтер'),
    'ÿþ',
    'On Mon, 2 Feb 2026 at 09:00, A <a@b.c> wrote:',
    '> ',
    '-- ',
    'From: x\r\nSent: y\r\n',
    'Subject: ',
    'From: ',
    `Authentication-Results: ${AUTHSERV}; dmarc=pass header.from=example.com\r\n`,
    '(',
    ')',
    '"',
    '@',
    'a',
    ' ',
];

/** A corpus message with up to six random edits. */
function mutated(d: Draw): Buffer {
    let m = latin1(d.pick(corpus).bytes);
    const token = () => (d.chance(0.8) ? d.pick(TOKENS) : utf8(`${anyText(d, 11)}x`));
    for (let left = d.int(0, 6); left > 0; left--) {
        const at = d.int(0, m.length);
        switch (d.pick(['insert', 'delete', 'repeat', 'pad', 'byte', 'truncate'])) {
            case 'insert':
                m = m.slice(0, at) + token() + m.slice(at);
                break;
            case 'delete':
                m = m.slice(0, at) + m.slice(at + d.int(1, 200));
                break;
            case 'repeat': {
                const len = d.int(1, 80);
                m = m.slice(0, at) + m.slice(at, at + len).repeat(d.int(2, 2_000)) + m.slice(at + len);
                break;
            }
            case 'pad': {
                const t = token();
                m = m.slice(0, at) + t.repeat(Math.ceil(d.int(1_000, 200_000) / t.length)) + m.slice(at);
                break;
            }
            case 'byte':
                m = m.slice(0, at) + String.fromCharCode(d.int(0, 255)) + m.slice(at + 1);
                break;
            default:
                m = m.slice(0, at);
        }
        m = m.slice(0, MESSAGE_MAX_BYTES);
    }
    return Buffer.from(m, 'latin1');
}

/** The number of elements an HTML reading of `text` holds. */
function elementsIn(text: string): number {
    let n = 0;
    sanitizeHtml(text, {
        allowedTags: false,
        allowedAttributes: false,
        allowVulnerableTags: true,
        transformTags: {
            '*': (tagName, attribs) => {
                n++;
                return { tagName, attribs };
            },
        },
    });
    return n;
}

/** The stored title, as `cleanTitle` (`src/app-layer/usecases/pm/intake-request.ts`) makes it. */
const storedTitle = (t: string) =>
    sanitizePlainText(t)
        .replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 200);

function checkContent(raw: Uint8Array): void {
    const c = contentFromRaw(raw, { emailId: 'em_fuzz', authservId: AUTHSERV });
    expect(c.title.length).toBeGreaterThanOrEqual(1);
    expect(c.title.length).toBeLessThanOrEqual(MAX_TITLE);
    expect(c.title).not.toMatch(/[\u0000-\u001f\u007f]/);
    if (c.body !== null) {
        expect(c.body.length).toBeGreaterThanOrEqual(1);
        expect(c.body.length).toBeLessThanOrEqual(MAX_BODY);
        expect(elementsIn(sanitizePlainText(c.body))).toBe(0);
    }
    expect(elementsIn(storedTitle(c.title))).toBe(0);
    if (c.fromAddress !== null) {
        expect(c.fromAddress).toMatch(/^[^\s<>]+$/);
        expect(c.fromAddress).toContain('@');
    }
    if (c.fromName !== null) expect(c.fromName).not.toMatch(/[\u0000-\u001f\u007f]/);
    expect(Number.isInteger(c.attachmentsDropped)).toBe(true);
    expect(c.attachmentsDropped).toBeGreaterThanOrEqual(0);
    expect(c.attachmentsDropped).toBeLessThanOrEqual(latin1(raw).split('\n').length + 1);
    expect(c.dedupeHash).toMatch(/^[0-9a-f]{64}$/);
    // Decoding never grows text past its bytes; a part's lines are rejoined with
    // CRLF, so a part written with bare LFs can at most double.
    const parsed = parseEmail(raw);
    expect((parsed.text ?? '').length).toBeLessThanOrEqual(2 * raw.byteLength);
    expect((parsed.html ?? '').length).toBeLessThanOrEqual(2 * raw.byteLength);
}

const inside = (f: () => unknown, ms = PER_MESSAGE_MS) => expect(bestTimeMs(f, ms)).toBeLessThanOrEqual(ms);

describe('the inbound email parsers (seeded, from the corpus)', () => {
    it('reads every corpus message as it is', () => {
        expect(corpus.length).toBeGreaterThanOrEqual(11);
        for (const m of corpus) checkContent(m.bytes);
    });

    it('never throws, finishes in under 50 ms and bounds its output, for any mutated message', () => {
        holds(1_000, (d) => {
            const raw = mutated(d);
            checkContent(raw);
            inside(() => contentFromRaw(raw, { emailId: 'em_fuzz', authservId: AUTHSERV }));
        });
    }, 180_000);

    it('decodes encoded words without throwing, never longer than the input, and a display header holds no control character', () => {
        const from = ['=?', '?=', 'utf-8', 'iso-8859-1', 'x-bogus', '?B?', '?Q?', '?b?', 'QUJD', '=4', '=41', '_', ' ', '\r\n', '\t', '\u0000', '*', 'a'];
        holds(3_000, (d) => {
            const value = d.chance(0.7) ? pieces(d, from, 0, 40) : anyText(d, 200);
            expect(decodeEncodedWords(value).length).toBeLessThanOrEqual(value.length);
            expect(displayHeader(value)).not.toMatch(/[\u0000-\u001f\u007f]/);
        });
    });

    it('turns any long hostile run into text in linear time, and what is stored holds no element', () => {
        const from = ['<', '>', '<li', '<p ', '<br', '<i>', '<b>x', '<div>', '<blockquote', '</blockquote', '&#x', '&lt;', '(', '"', 'a', ' ', '\n', 'On x wrote:', '> ', '=?a?B?', '?=', '<scr<script>ipt>'];
        // Each at the most the content code hands it: `MAX_HTML_SCAN` of HTML,
        // `MAX_TEXT_SCAN` of text, `MAX_HEADER_SCAN` of a header.
        const run = (d: Draw, max: number) => hostileRun(d, from, Math.floor(max / 4), max).slice(0, max);
        holds(300, (d) => {
            const [html, text, header] = [run(d, MAX_HTML_SCAN), run(d, MAX_TEXT_SCAN), run(d, MAX_HEADER_SCAN)];
            inside(() => htmlToText(html));
            inside(() => stripQuotedHistory(text));
            inside(() => displayHeader(header));
            expect(elementsIn(sanitizePlainText(htmlToText(html).slice(0, MAX_BODY)))).toBe(0);
        });
    }, 180_000);
});

/** The hostile shapes at the raw message's cap, each a header or a part made of one unit repeated to 10 MB. */
const AT_CAP_SHAPES: Array<{ name: string; message: (fill: (unit: string) => string) => string }> = [
    // Issue #221: each nested multipart split the whole body into lines and joined it again (2.4 s at the cap).
    { name: 'a run of line breaks in a nested part', message: (f) => `Content-Type: multipart/mixed; boundary=o\r\n\r\n--o\r\nContent-Type: multipart/alternative; boundary=a\r\n\r\n--a${f('\n')}\r\n\r\nhi\r\n--a--\r\n--o--` },
    { name: 'unclosed blockquotes in HTML', message: (f) => `Content-Type: text/html\r\n\r\n${f('<blockquote')}` },
    { name: 'unclosed list items in HTML', message: (f) => `Content-Type: text/html\r\n\r\n${f('<li')}` },
    { name: 'unclosed paragraphs in HTML', message: (f) => `Content-Type: text/html\r\n\r\n${f('<p ')}` },
    { name: 'balanced HTML', message: (f) => `Content-Type: text/html\r\n\r\n${f('<div><b>x</b></div>')}` },
    // The HTML sanitiser's time grows with the square of unclosed nesting: the
    // whole part was converted before, so `<i>` to 10 MB held the worker for minutes.
    { name: 'unclosed nested tags in HTML', message: (f) => `Content-Type: text/html\r\n\r\n${f('<i>')}` },
    { name: 'unclosed nested tags with text in HTML', message: (f) => `Content-Type: text/html\r\n\r\n${f('<b>x')}` },
    { name: 'a From display name of nested tags', message: (f) => `From: "${f('<i>')}" <a@b.c>\r\n\r\nx` },
    { name: 'a From with no @', message: (f) => `From: ${f('a')}\r\n\r\nx` },
    { name: 'a From of unclosed brackets and @', message: (f) => `From: <${f('a@')}\r\n\r\nx` },
    { name: 'an Authentication-Results of open comments', message: (f) => `Authentication-Results: ${AUTHSERV}; ${f('(')}\r\nFrom: a@b.c\r\n\r\nx` },
    { name: 'an Authentication-Results of one long word', message: (f) => `Authentication-Results: ${AUTHSERV}; dkim=pass ${f('a')}\r\nFrom: a@b.c\r\n\r\nx` },
    { name: 'tiny parts past the cap', message: (f) => `Content-Type: multipart/mixed; boundary=b\r\n\r\n${f('--b\r\n\r\n')}` },
    { name: 'long plain lines', message: (f) => `From: a@b.c\r\n\r\n${f('hello world\r\n')}` },
    { name: 'quoted history lines', message: (f) => `From: a@b.c\r\n\r\n${f('> On x wrote:\r\n')}` },
    { name: 'quoted-printable soft breaks', message: (f) => `Content-Transfer-Encoding: quoted-printable\r\n\r\n${f('=41=\r\n')}` },
    { name: 'a folded subject', message: (f) => `Subject: ${f('word\r\n ')}\r\n\r\nx` },
    { name: 'encoded words', message: (f) => `Subject: ${f('=?utf-8?B?QUJD?= ')}\r\n\r\nx` },
    { name: 'a filename of one long word', message: (f) => `Content-Type: multipart/mixed; boundary=b\r\n\r\n--b\r\nContent-Disposition: attachment; filename="${f('a')}"\r\n\r\nx\r\n--b--` },
    { name: 'a disposition of continuations', message: (f) => `Content-Type: multipart/mixed; boundary=b\r\n\r\n--b\r\nContent-Disposition: attachment${f('; filename*0*=%41')}\r\n\r\nx\r\n--b--` },
    { name: 'a disposition of escaped quotes', message: (f) => `Content-Type: multipart/mixed; boundary=b\r\n\r\n--b\r\nContent-Disposition: attachment; filename="${f('\\"')}\r\n\r\nx\r\n--b--` },
    { name: 'tiny named attachments past the part cap', message: (f) => `Content-Type: multipart/mixed; boundary=b\r\n\r\n${f('--b\r\nContent-Disposition: attachment; filename=a\r\n\r\nx\r\n')}` },
];

describe('the inbound email parsers at the raw message cap (10 MB)', () => {
    it.each(AT_CAP_SHAPES.map((s) => [s.name, s] as const))(
        'reads %s in linear time',
        (_name, shape) => {
            const room = RAW_EMAIL_MAX_BYTES - 200;
            const raw = Buffer.from(shape.message((unit) => unit.repeat(Math.floor(room / unit.length))), 'latin1');
            expect(raw.byteLength).toBeLessThanOrEqual(RAW_EMAIL_MAX_BYTES);
            inside(() => contentFromRaw(raw, { emailId: 'em_cap', authservId: AUTHSERV }), AT_CAP_MS);
        },
        60_000,
    );
});

const SANITISE = { allowedTags: [], allowedAttributes: {}, nonTextTags: ['script', 'style', 'head', 'title', 'noscript', 'textarea', 'option'] };
const linesOf = (text: string) =>
    text
        .split('\n')
        .map((l) => l.replace(/[ \t\u00a0]+/g, ' ').trim())
        .join('\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();

/** `htmlToText` before H2f, whole, kept as the reference on inputs too short to blow up. */
function patternHtmlToText(html: string): string {
    const blocks = html
        .replace(/<blockquote\b[\s\S]*?<\/blockquote\s*>/gi, '\n')
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<li\b[^>]*>/gi, '\n- ')
        .replace(/<\/(p|div|tr|h[1-6]|table|ul|ol|section|article|header|footer)\s*>/gi, '\n')
        .replace(/<(p|div|tr|h[1-6]|table|ul|ol)\b[^>]*>/gi, '\n');
    return linesOf(decodeEntities(sanitizeHtml(blocks, SANITISE)));
}

/**
 * `htmlToText` before issue #194, whole, kept as the reference: each `<` that
 * cannot open a tag written as `&lt;`, which the sanitiser decodes one by one.
 */
function entityLtHtmlToText(html: string): string {
    const withoutQuoteBlocks = (s: string): string => {
        const open = /<blockquote\b/gi;
        const close = /<\/blockquote\s*>/gi;
        let out = '';
        let from = 0;
        for (;;) {
            open.lastIndex = from;
            const o = open.exec(s);
            if (!o) break;
            close.lastIndex = o.index + o[0].length;
            const c = close.exec(s);
            if (!c) break;
            out += `${s.slice(from, o.index)}\n`;
            from = c.index + c[0].length;
        }
        return out + s.slice(from);
    };
    const replaceBeforeLastGt = (s: string, pattern: RegExp, replacement: string): string => {
        const end = s.lastIndexOf('>') + 1;
        return s.slice(0, end).replace(pattern, replacement) + s.slice(end);
    };
    let blocks = replaceBeforeLastGt(withoutQuoteBlocks(html), /<br\s*\/?>/gi, '\n');
    blocks = replaceBeforeLastGt(blocks, /<li\b[^>]*>/gi, '\n- ');
    blocks = replaceBeforeLastGt(blocks, /<\/(p|div|tr|h[1-6]|table|ul|ol|section|article|header|footer)\s*>/gi, '\n');
    blocks = replaceBeforeLastGt(blocks, /<(p|div|tr|h[1-6]|table|ul|ol)\b[^>]*>/gi, '\n').replace(/<(?![A-Za-z/!?])/g, '&lt;');
    return linesOf(decodeEntities(sanitizeHtml(blocks, SANITISE)));
}

/** The C1 controls, among them every stand-in `htmlToText` may write for a `<`. */
const C1_CONTROLS = Array.from({ length: 32 }, (_, i) => String.fromCharCode(0x80 + i)).join('');

describe('the inbound email parsers: HTML to text answers as the versions it replaced', () => {
    it('gives the same text for any short HTML as the patterns before H2f', () => {
        const from = ['<blockquote>', '<BLOCKQUOTE x>', '</blockquote>', '</blockquote >', '<blockquote', '<li>', '<li', '<LI class=a>', '<p>', '<p ', '</p>', '<br>', '<br/>', '<br', '<div>', '</div >', '>', '<', 'a', ' ', '\n', 'x', '&amp;'];
        holds(3_000, (d) => {
            const html = pieces(d, from, 0, 24);
            expect(htmlToText(html)).toBe(patternHtmlToText(html));
        });
    });

    it("gives the same text as the entity escape before issue #194, hostile entities and raw-text elements included", () => {
        const from = [
            // Runs of `<` that cannot open a tag, and what sits next to them.
            '<', '<', '<>', '<<', '< ', '<=', '<3', '<-', '<.', '<;', '>', '&', ';', '#', 'x', '0', 'a', ' ', '\n', '\t', '\r',
            // References: the escape's own, the decoder's named ones, invalid and out-of-range code points, the C1 remap.
            '&lt;', '&lt', '&LT;', '&#60;', '&#x3c;', '&#x3C', '&amp;', '&amp', '&amp;lt;', '&gt;', '&quot;', '&nbsp;', '&not', '&notin;', '&Afr;',
            '&#xE000;', '\uE000', '\u0000', '&#0;', '&#x0;', '&#x110000;', '&#1114112;', '&#xD800;', '&#xDFFF;', '\uD800', '\uDFFF', '&#x1D7FF;',
            '&#128;', '&#x80;', '&#x9F;', '&#129;', '&#x8D;', '&#x85', '&#133;', '\u0080', '\u0081', '\u0082', '\u009f', C1_CONTROLS,
            // Tags, attributes, comments, declarations.
            '<p>', '</p>', '<p ', '<br>', '<li>', '<li', '<div>', '</div>', '<i>', '<b>', '</b>', '<a href="<">', '<a <>', 'title="', '"', "'", '=', '/>',
            '<blockquote>', '</blockquote>', '<!--', '-->', '<!x', '<?x', '<!doctype html>', '<scr<script>ipt>', '<script<>', '<xmp<>',
            // Elements whose text is dropped, or kept without decoding references.
            '<script>', '</script>', '<style>', '</style>', '<title>', '</title>', '<textarea>', '</textarea>', '<option>', '<head>',
            '<xmp>', '</xmp>', '<XMP>', '<iframe>', '</iframe>', '<noembed>', '</noembed>', '<noframes>', '<plaintext>', '<noscript>', '</noscript>',
            '<svg>', '</svg>', '<math>', '<![CDATA[', ']]>',
        ];
        const small = ['<', '>', '&', 'l', 't', ';', '#', 'x', '8', '0', '\u0080', 'a', ' '];
        holds(5_000, (d) => {
            const kind = d.int(1, 6);
            const html = kind <= 4 ? pieces(d, from, 0, 40) : kind === 5 ? listOf(d, 0, 30, () => (d.chance(0.5) ? d.pick(from) : anyText(d, 6))).join('') : pieces(d, small, 0, 60);
            expect(htmlToText(html)).toBe(entityLtHtmlToText(html));
        });
    }, 60_000);

    it('keeps the escape where a reference is read as text or a stand-in could be read back from the input', () => {
        // `<xmp>`, `<noembed>`, `<noframes>` and `<plaintext>` keep `&lt;` as written; so does an iframe nested past the sanitiser's depth.
        expect(htmlToText('<xmp>1 < 2</xmp>')).toBe('1 &lt; 2');
        expect(htmlToText('<plaintext><<>')).toBe('&lt;&lt;>');
        const nested = `${'<iframe>'.repeat(10)}a < b`;
        expect(htmlToText(nested)).toBe(entityLtHtmlToText(nested));
        expect(htmlToText(nested)).toContain('a &lt; b');
        // The input's own C1 controls: the stand-in is another one, or the escape when all are present.
        for (const h of ['\u0080 < \u0082 <<', `${C1_CONTROLS} < x`, '&#128; < &#x80;']) expect(htmlToText(h)).toBe(entityLtHtmlToText(h));
        expect(htmlToText('&#128;<')).toBe('€<');
    });

    it("turns a 32 KB run of '<>' or '<' into text inside the bound (issue #194)", () => {
        // The sanitiser decoded one `&lt;` per `<`: 50.24 ms on a loaded runner, against 50.
        for (const unit of ['<>', '<']) {
            const html = unit.repeat(MAX_HTML_SCAN / unit.length);
            inside(() => htmlToText(html));
            expect(htmlToText(html)).toBe(entityLtHtmlToText(html));
        }
    });
});

/** `splitMultipart` before issue #221, whole, kept as the reference: the body split into lines, each part's joined again. */
function linesSplitMultipart(body: string, boundary: string): string[] {
    const delimiter = `--${boundary}`;
    const parts: string[] = [];
    let current: string[] | null = null;
    for (const line of body.split(/\r?\n/)) {
        const trimmed = line.trimEnd();
        if (trimmed === `${delimiter}--`) {
            if (current) parts.push(current.join('\r\n'));
            current = null;
            break;
        }
        if (trimmed === delimiter) {
            if (current) parts.push(current.join('\r\n'));
            current = [];
            continue;
        }
        if (current) current.push(line);
    }
    if (current) parts.push(current.join('\r\n'));
    return parts;
}

const LINES_CUT_AT = [/^On .{1,300}wrote:\s*$/i, /^-{2,}\s*Original Message\s*-{2,}/i, /^-{2,}\s*Forwarded message\s*-{2,}/i, /^Le .{1,300} a écrit\s*:\s*$/i, /^Am .{1,300} schrieb .{1,200}:\s*$/i, /^_{10,}\s*$/];

/** `stripQuotedHistory` before issue #221, whole, kept as the reference: the text split into lines. */
function linesStripQuotedHistory(text: string): string {
    const lines = text.replace(/\r\n?/g, '\n').split('\n');
    const kept: string[] = [];
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i]!;
        const t = line.trim();
        if (LINES_CUT_AT.some((re) => re.test(t))) break;
        if (/^On .{1,200}$/i.test(t) && /wrote:\s*$/i.test((lines[i + 1] ?? '').trim()) && !/wrote:/i.test(t)) break;
        if (/^From:\s.+/i.test(t) && lines.slice(i + 1, i + 5).some((l) => /^(Sent|Date):\s/i.test(l.trim()))) break;
        if (line === '-- ' || t === '--') break;
        if (t.startsWith('>')) continue;
        kept.push(line.trimEnd());
    }
    return kept.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** Quoted-printable decoding before issue #221, whole, kept as the reference: a list of bytes, a pattern tested at each `=`. */
function listDecodeQuotedPrintable(body: string): Uint8Array {
    const soft = body.replace(/=\r?\n/g, '');
    const bytes: number[] = [];
    for (let i = 0; i < soft.length; i++) {
        const c = soft[i]!;
        if (c === '=' && /^[0-9A-Fa-f]{2}$/.test(soft.slice(i + 1, i + 3))) {
            bytes.push(parseInt(soft.slice(i + 1, i + 3), 16));
            i += 2;
        } else bytes.push(c.charCodeAt(0) & 0xff);
    }
    return Uint8Array.from(bytes);
}

/** Pieces, some of them repeated many times, and a few random characters, joined. */
const runsOf = (d: Draw, from: readonly string[]) =>
    listOf(d, 0, 40, () => (d.chance(0.7) ? d.pick(from) : d.chance(0.5) ? d.pick(from).repeat(d.int(1, 3_000)) : anyText(d, 4))).join('');

describe('the inbound email parsers: the walks over lines answer as the splits they replaced (issue #221)', () => {
    it('splits any multipart body as the line split did, at every level down to the depth cap', () => {
        const same = (text: string, b: string, depth: number): void => {
            const parts = linesSplitMultipart(text, b);
            expect(splitMultipart(text, b)).toEqual(parts);
            if (depth <= MAX_DEPTH) for (const part of parts) same(part, b, depth + 1);
        };
        holds(1_000, (d) => {
            const b = d.pick(['b', '=_x', '-', 'a b', 'b ', 'b\r', 'é']);
            const from = [
                '\n', '\r\n', '\r', '\r\r\n', '\n\n', `--${b}`, `--${b}--`, `--${b} `, `--${b}\t`, `--${b}\u00a0`, `--${b}x`, `--${b}-- `, '--', `-${b}`,
                ' ', 'x', 'é', '😀', '\u0100', 'Content-Type: text/plain\r\n\r\n', `Content-Type: multipart/mixed; boundary="${b}"\r\n\r\n`,
            ];
            same(runsOf(d, from), b, 0);
        });
    }, 120_000);

    it('strips any text as the line split did: quotes, quote headers, signatures and runs of line breaks', () => {
        const from = [
            'On Mon, 2 Feb 2026 at 09:00, A <a@b.c> wrote:', 'On Mon, 2 Feb 2026 at 09:00, A <a@b.c>', 'wrote:', 'on x wrote:', 'ON x', '> ', '>', ' > q',
            'From: x', 'from: Ada', 'From:', 'Sent: y', 'Date: z', 'sent: y', '-- ', '--', ' -- ', '-----Original Message-----', '---------- Forwarded message ----------',
            'Le lun. 3 févr. 2026, Ada a écrit :', 'Am Mo, 3. Feb. 2026 schrieb Ada:', '__________', '_________',
            '\n', '\r\n', '\r', '\n\n\n', ' ', '\t', '\u00a0', '\u2028', '\ufeff', 'a', 'o', 'O', '\u017f', '\u212a', 'x', 'L', 'A',
        ];
        holds(2_000, (d) => {
            const text = runsOf(d, from);
            expect(stripQuotedHistory(text)).toBe(linesStripQuotedHistory(text));
        });
    }, 60_000);

    it('decodes any quoted-printable body to the bytes the list of bytes held', () => {
        const from = ['=', '=4', '=41', '=4G', 'G4', '=ff', '=FF', '=fF', '=\r\n', '=\n', '=\r', '==41', 'a', '\n', '\r\n', 'é', ' '];
        holds(2_000, (d) => {
            // A part's bytes are one latin1 character each, as the walk sees them.
            const body = latin1(Buffer.from(pieces(d, from, 0, 200), 'latin1'));
            const parsed = parseEmail(Buffer.from(`Content-Type: text/plain; charset=iso-8859-1\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\n${body}`, 'latin1'));
            expect(parsed.text).toBe(new TextDecoder('iso-8859-1').decode(listDecodeQuotedPrintable(body)));
        });
    });

    it('reads a nested message of 240 KB of line breaks inside the bound, and counts its files as before', () => {
        // The shrunk case: the alternative part's first line followed by 238,915 LFs.
        const seed = latin1(corpus.find((m) => m.name === 'nested-mixed-related.eml')!.bytes);
        const at = seed.indexOf('--alt\r\n') + '--alt'.length;
        const raw = Buffer.from(`${seed.slice(0, at)}${'\n'.repeat(238_915)}${seed.slice(at)}`, 'latin1');
        checkContent(raw);
        inside(() => contentFromRaw(raw, { emailId: 'em_fuzz', authservId: AUTHSERV }));
        expect(contentFromRaw(raw, { emailId: 'em_fuzz' }).attachmentsDropped).toBe(contentFromRaw(Buffer.from(seed, 'latin1'), { emailId: 'em_fuzz' }).attachmentsDropped);
    });

    it('strips 100,000 characters of short lines and blank lines in linear time', () => {
        // The first walk read the end of the text it was joining before each blank
        // line, which flattens it every time: quadratic, 125 ms.
        for (const text of ['a\n\n'.repeat(33_000), '\n'.repeat(100_000), 'a\n'.repeat(50_000)]) {
            inside(() => stripQuotedHistory(text));
            expect(stripQuotedHistory(text)).toBe(linesStripQuotedHistory(text));
        }
    });
});

describe('the inbound email parsers: examples the fuzzing found (H2f)', () => {
    it('turns runs of unclosed list items, paragraphs and quotes into text in linear time', () => {
        // `/<li\b[^>]*>/gi` scanned to the end of the text from every `<li`: 120 KB took 3.5 s;
        // a megabyte of unclosed quotes took 33 s.
        for (const html of ['<li'.repeat(40_000), '<p '.repeat(40_000), '<blockquote'.repeat(10_000), `${'<p '.repeat(10_000)}<li<i>`]) inside(() => htmlToText(html));
        expect(htmlToText('<ul><li>one<li>two</ul>')).toBe('- one\n- two');
        expect(htmlToText('<p>Yes.</p><blockquote>old<blockquote>older</blockquote>tail</blockquote><p>Ada</p>')).toBe('Yes.\n\ntail\nAda');
        expect(htmlToText('<p>Keep</p><blockquote>no end')).toBe('Keep\nno end');
        expect(htmlToText('<p class=a>One<li>two<li<i>')).toBe('One\n- two\n-');
    });

    it('never verifies a From spelt with the Kelvin sign, even under a trusted DMARC pass naming it', () => {
        const read = (from: string) =>
            contentFromRaw(Buffer.from(`Authentication-Results: ${AUTHSERV}; dmarc=pass header.from=${from.split('@')[1]}\r\nFrom: ${from}\r\nSubject: hi\r\n\r\nbody\r\n`, 'utf8'), { emailId: 'e', authservId: AUTHSERV });
        expect(read('kate@kexample.com').senderCheck).toBe('VERIFIED');
        const forged = read('kate@\u212aexample.com');
        expect(forged.fromAddress).toBe('kate@\u212aexample.com');
        expect(forged.senderCheck).toBe('NONE');
    });

    it('decodes thousands of encoded words naming an unknown charset in linear time', () => {
        // Each built a decoder for the unknown label, and each build threw.
        const header = '?==?a?B?'.repeat(6_200);
        inside(() => displayHeader(header));
        expect(decodeEncodedWords('=?x-unknown-42?B?SGVsbG8=?= =?utf-8?Q?_w=C3=B6rld?=')).toBe('Hello wörld');
    });
});
