/**
 * What a code run's file IS, for the run page and the file route (agent code
 * execution, Step 5).
 *
 * A program wrote the file, and a model wrote the program: its name and its
 * bytes are untrusted. So the type is decided twice and both must agree:
 *
 *   - `mimeTypeOfName` maps the EXTENSION to a type from a fixed table (any
 *     other name is `application/octet-stream`);
 *   - `inlineImageType` says a file may be shown INLINE only when it is a PNG,
 *     JPEG, GIF or WebP AND its leading bytes are that format's signature.
 *
 * SVG is never inline: an SVG is a document that can carry script, and served
 * from Inflect's own origin it would run there. Everything that is not an
 * inline image is served as a download (`Content-Disposition: attachment`,
 * `application/octet-stream`), so a browser never renders it.
 *
 * Pure and client-safe.
 *
 * @module lib/agentic/code-execution/code-file-kind
 */

/** The four raster formats a run page shows inline. */
export type InlineImageType = 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp';

const BY_EXTENSION: Readonly<Record<string, string>> = {
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    gif: 'image/gif',
    webp: 'image/webp',
    svg: 'image/svg+xml',
    csv: 'text/csv',
    txt: 'text/plain',
    json: 'application/json',
    md: 'text/markdown',
    pdf: 'application/pdf',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};

/** The type a file's NAME claims, from a fixed table; anything else is octet-stream. */
export function mimeTypeOfName(name: string): string {
    const dot = name.lastIndexOf('.');
    if (dot <= 0 || dot === name.length - 1) return 'application/octet-stream';
    return BY_EXTENSION[name.slice(dot + 1).toLowerCase()] ?? 'application/octet-stream';
}

/** Whether the NAME claims an inline image: the page's first guess, before the bytes are read. */
export function namesInlineImage(name: string): boolean {
    const t = mimeTypeOfName(name);
    return t === 'image/png' || t === 'image/jpeg' || t === 'image/gif' || t === 'image/webp';
}

function startsWith(bytes: Uint8Array, sig: readonly number[], offset = 0): boolean {
    if (bytes.length < offset + sig.length) return false;
    for (let i = 0; i < sig.length; i += 1) if (bytes[offset + i] !== sig[i]) return false;
    return true;
}

/**
 * The inline image type of a file, or null: its name claims one of the four
 * raster formats AND its bytes open with that format's signature.
 */
export function inlineImageType(name: string, bytes: Uint8Array): InlineImageType | null {
    switch (mimeTypeOfName(name)) {
        case 'image/png':
            return startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) ? 'image/png' : null;
        case 'image/jpeg':
            return startsWith(bytes, [0xff, 0xd8, 0xff]) ? 'image/jpeg' : null;
        case 'image/gif':
            return startsWith(bytes, [0x47, 0x49, 0x46, 0x38, 0x37, 0x61]) || startsWith(bytes, [0x47, 0x49, 0x46, 0x38, 0x39, 0x61])
                ? 'image/gif'
                : null;
        case 'image/webp':
            // RIFF....WEBP
            return startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) && startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8)
                ? 'image/webp'
                : null;
        default:
            return null;
    }
}
