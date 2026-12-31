/**
 * `Content-Disposition` filename injection.
 *
 * Sixteen of seventeen routes interpolated a filename straight into
 * `attachment; filename="${name}"`. Two character classes matter, and they
 * fail differently:
 *
 *   - `"`      closes the quoted-string early, so the remainder of a
 *              user-chosen name is parsed as further header PARAMETERS;
 *   - CR / LF  terminate the header line — response splitting.
 *
 * The instructive case is `packs.ts`, which did
 * `pack.name.replace(/\s+/g, '-')`. That looks defensive and does remove CR
 * and LF (both are `\s`), but leaves quotes untouched. It neutralised the loud
 * half and kept the quiet one, which is why it read as safe in review.
 *
 * These assert the sanitiser's OUTPUT, not that it was called.
 */
import {
    contentDispositionHeaderWithLetters as withLetters,
    sanitizeContentDispositionFilename as clean,
    contentDispositionHeader as header,
} from '@/lib/http/content-disposition';

describe('sanitizeContentDispositionFilename', () => {
    it('neutralises the quote that would end the quoted-string', () => {
        // The payload: close the filename, then append a parameter.
        const out = clean('report".pdf; filename="evil');
        expect(out).not.toContain('"');
        // And the value survives in readable form — we neutralise, not strip.
        expect(out).toContain('report');
    });

    it.each([
        ['CR', 'a\rb'],
        ['LF', 'a\nb'],
        ['CRLF', 'a\r\nb'],
        ['NUL', 'a\0b'],
        ['vertical tab', 'a\x0bb'],
    ])('removes %s, so the header line cannot be terminated', (_label, input) => {
        const out = clean(input);
        expect(out).not.toMatch(/[\r\n\x00-\x1f]/);
    });

    it('defeats a full response-splitting payload', () => {
        const out = header('x\r\nSet-Cookie: admin=1');
        // The property that matters is that the header is ONE LINE. The
        // literal text `Set-Cookie: admin=1` does survive, inside the quoted
        // filename — and that is fine, because without a newline it is a
        // filename, not a header. Asserting its absence would be testing the
        // wrong thing (and would fail on a correct implementation).
        expect(out).not.toMatch(/[\r\n]/);
        expect(out).toBe(`attachment; filename="x__Set-Cookie: admin=1"`);
    });

    it('leaves an ordinary filename alone', () => {
        expect(clean('Q3 access review.pdf')).toBe('Q3 access review.pdf');
        expect(clean('ISO27001_SoA_2026-08-15.csv')).toBe('ISO27001_SoA_2026-08-15.csv');
    });

    it.each([
        ['empty', ''],
        ['null', null],
        ['undefined', undefined],
        ['only dots and spaces', '  ... '],
    ])('falls back rather than emitting an empty filename for %s', (_l, input) => {
        // `filename=""` is not useful to a browser and reads as a bug.
        expect(clean(input as string | null | undefined)).toBe('download');
    });

    it('maps a control-character-only name to placeholders, not empty', () => {
        // Safe either way; recorded so the behaviour is deliberate rather
        // than discovered. It does not hit the `download` fallback because
        // the underscores are real characters.
        expect(clean('\r\n\0')).toBe('___');
    });

    it('trims leading/trailing dots and spaces', () => {
        // These round-trip badly through Windows and some proxies.
        expect(clean('  report.pdf  ')).toBe('report.pdf');
        expect(clean('...report.pdf')).toBe('report.pdf');
    });
});

describe('contentDispositionHeader', () => {
    it('builds a well-formed attachment header', () => {
        expect(header('report.pdf')).toBe('attachment; filename="report.pdf"');
    });

    it('supports inline without letting it be derived from input', () => {
        // The parameter is a literal at every call site by design: an
        // `inline` HTML file is stored XSS on our own origin.
        expect(header('preview.png', 'inline')).toBe('inline; filename="preview.png"');
    });

    it('sanitises through the builder, not only the bare helper', () => {
        // A caller reaching for the builder must not get a weaker guarantee
        // than one reaching for the sanitiser.
        expect(header('a".pdf')).toBe(`attachment; filename="a'.pdf"`);
    });

    /**
     * The real payload, end to end: an audit-pack name a tenant user typed.
     * `packs.ts` built its filename from exactly this field.
     */
    it('is safe for a tenant-authored audit-pack name', () => {
        const packName = 'Q3"; filename="owned.html'; // pragma: allowlist secret
        const out = header(`${packName.replace(/\s+/g, '-')}-audit-pack.csv`);

        // The text `filename=` appears twice — once as the real parameter and
        // once INSIDE the quoted value. That is expected and harmless; the
        // security property is that the value cannot CLOSE its own quotes, so
        // the second one can never be parsed as a parameter.
        //
        // Exactly two quotes in the whole header: the pair that delimits the
        // filename. Any third would mean the value escaped.
        expect((out.match(/"/g) ?? []).length).toBe(2);
        expect(out.startsWith('attachment; filename="')).toBe(true);
        expect(out.endsWith('"')).toBe(true);
    });
});

describe('contentDispositionHeaderWithLetters', () => {
    it('keeps a Bulgarian name beside the ASCII one, percent-encoded', () => {
        expect(withLetters('Договор 1.pdf')).toBe(`attachment; filename="_______ 1.pdf"; filename*=UTF-8''${encodeURIComponent('Договор 1.pdf')}`);
        expect(withLetters('снимка.png', 'inline')).toMatch(/^inline; filename="______.png"; filename\*=UTF-8''/);
    });

    it('is the plain header for an ASCII name, and lets no name end its parameter or its line', () => {
        expect(withLetters('report.pdf')).toBe('attachment; filename="report.pdf"');
        expect(withLetters(null)).toBe('attachment; filename="download"');
        const out = withLetters('я";\r\nSet-Cookie: a=b\'.pdf');
        expect(out.split("UTF-8''")[1]).toBe('%D1%8F%22%3BSet-Cookie%3A%20a%3Db%27.pdf');
        expect((out.match(/"/g) ?? []).length).toBe(2);
        expect(/[\r\n]/.test(out)).toBe(false);
    });

    it('leaves out a mark that turns the text around, which can hide an ending', () => {
        const out = withLetters('договор\u202Efdp.exe\u2066');
        expect(out.split("UTF-8''")[1]).toBe(encodeURIComponent('договорfdp.exe'));
    });
});
