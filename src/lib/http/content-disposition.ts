/**
 * `Content-Disposition` filenames — one sanitiser, one header builder.
 *
 * ## The bug this closes
 *
 * Seventeen routes build the header by interpolating a filename into a quoted
 * string:
 *
 *     `attachment; filename="${name}"`
 *
 * Exactly one of them sanitised `name`. The rest took a value that a tenant
 * user had typed — an audit-pack name, an uploaded file's original name — and
 * dropped it in whole. Three characters matter:
 *
 *   - `"`  closes the quoted-string early, letting the rest of the value be
 *          read as further header PARAMETERS;
 *   - CR / LF  terminate the header line entirely (response splitting), which
 *          is how a filename becomes an injected header or a second response.
 *
 * `packs.ts` is the instructive near-miss: it did
 * `pack.name.replace(/\s+/g, '-')`. That looks defensive and removes CR and LF
 * (both are `\s`) — but quotes are untouched, so it neutralised the loud half
 * of the problem and left the quiet half. Partial sanitisation reads as
 * sanitisation in review.
 *
 * ## Why strip rather than encode
 *
 * RFC 6266 offers `filename*=UTF-8''…` percent-encoding, which preserves
 * non-ASCII names properly. `contentDispositionHeaderWithLetters` sends it, for
 * a file somebody uploaded under a name of their own. `contentDispositionHeader`
 * strips, for the names the product makes.
 *
 * @see tests/unit/content-disposition.test.ts
 */

/** Fallback when a name sanitises down to nothing. */
const FALLBACK = 'download';

/**
 * Make a filename safe to interpolate into a quoted `Content-Disposition`
 * parameter.
 *
 * Strips every character outside printable ASCII — which covers CR, LF, NUL
 * and the rest of the C0 range in one pass — then neutralises the double
 * quote. Both steps are load-bearing; neither alone is sufficient.
 */
export function sanitizeContentDispositionFilename(name: string | null | undefined): string {
    const cleaned = (name ?? '')
        // Non-printable-ASCII → `_`. This is the CR/LF defence: response
        // splitting needs a raw newline, and there is no newline left.
        .replace(/[^\x20-\x7E]/g, '_')
        // The quote that would end the quoted-string. `'` is a legal filename
        // character on every platform we serve, so this loses nothing.
        .replace(/"/g, "'")
        // A leading/trailing space or dot round-trips badly through Windows
        // and through some proxies; trim rather than surprise the user.
        .replace(/^[\s.]+|[\s.]+$/g, '');

    return cleaned || FALLBACK;
}

/**
 * Build the whole header value. Prefer this over hand-interpolating, so the
 * quoting and the sanitising cannot drift apart at a call site.
 *
 * @param disposition `attachment` (default) forces a download; `inline` lets
 *   the browser render it. Never derive this from user input — an `inline`
 *   HTML file is stored XSS on our origin.
 */
export function contentDispositionHeader(
    name: string | null | undefined,
    disposition: 'attachment' | 'inline' = 'attachment',
): string {
    return `${disposition}; filename="${sanitizeContentDispositionFilename(name)}"`;
}

/**
 * The same header with the name's own letters beside the ASCII one: RFC 5987's
 * `filename*`, which every current browser prefers. For a caller whose people
 * name files in Bulgarian, where `filename` alone downloads as underscores
 * (Islestone module A31b). Everything outside `attr-char` is percent-encoded,
 * so no quote, semicolon, CR or LF survives. A mark that turns the direction of
 * the text is left out, because it can show `exe.pdf` for a name ending in
 * `.exe`. A name that is all ASCII gets the plain header.
 */
export function contentDispositionHeaderWithLetters(name: string | null | undefined, disposition: 'attachment' | 'inline' = 'attachment'): string {
    const base = contentDispositionHeader(name, disposition);
    const raw = Array.from((name ?? '').normalize('NFC'))
        .filter((c) => !/[\p{Cc}\p{Bidi_Control}]/u.test(c))
        .join('')
        .replace(/^[\s.]+|[\s.]+$/g, '');
    if (!/[^\x20-\x7E]/.test(raw)) return base;
    const encoded = Array.from(new TextEncoder().encode(raw))
        .map((byte) => {
            const c = String.fromCharCode(byte);
            return /[A-Za-z0-9!#$&+.^_`|~-]/.test(c) ? c : `%${byte.toString(16).toUpperCase().padStart(2, '0')}`;
        })
        .join('');
    return `${base}; filename*=UTF-8''${encoded}`;
}
