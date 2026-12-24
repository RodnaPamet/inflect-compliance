/**
 * SP-F3 — Word (.docx) ↔ policy content conversion.
 *
 * Word documents are rich and IC's policy content (markdown/HTML) cannot
 * faithfully round-trip Word formatting. So Word-linked policies are
 * **SharePoint-authoritative**: IC PULLS them (DOCX → HTML via mammoth) and
 * stores the result as an HTML policy version, but does NOT push markdown bytes
 * back into a `.docx` (that would corrupt the document). Markdown-linked
 * policies stay fully bidirectional (SP-4).
 *
 * @module integrations/providers/sharepoint/docx
 */
import JSZip from 'jszip';
import mammoth from 'mammoth';
import { ArchiveSizeClaimError, inflateEntryBounded } from '@/lib/archive/inflate-entry';
import { badRequest } from '@/lib/errors/types';
import { sanitizeRichTextHtml } from '@/lib/security/sanitize';

/** True when the linked SharePoint item is a Word document. */
export function isDocxItem(name?: string, mimeType?: string): boolean {
    if (name && /\.docx$/i.test(name)) return true;
    if (mimeType && /officedocument\.wordprocessingml/i.test(mimeType)) return true;
    return false;
}

/**
 * What one document may unpack to, over every part the converter reads. A
 * .docx is a ZIP, and mammoth builds several objects per XML element, so the
 * element count is what decides its memory: this many needs about 300 MB, and
 * is several hundred pages of ordinary Word text.
 */
const MAX_DOCX_XML_BYTES = 8 * 1024 * 1024;
const MAX_DOCX_ELEMENTS = 200_000;

const docxTooLarge = () =>
    badRequest('This Word document is too large to convert into a policy. Split it into smaller documents.');

const LT = '<'.charCodeAt(0);
const SLASH = '/'.charCodeAt(0);
const BANG = '!'.charCodeAt(0);
const QUESTION = '?'.charCodeAt(0);

/** Opening and self-closing tags. Every `<` in well-formed XML starts markup. */
function countElements(xml: Uint8Array): number {
    let n = 0;
    for (let i = xml.indexOf(LT); i !== -1; i = xml.indexOf(LT, i + 1)) {
        const next = xml[i + 1];
        if (next !== SLASH && next !== BANG && next !== QUESTION) n += 1;
    }
    return n;
}

/**
 * The package as mammoth reads it: by part name, as its own ZIP reader does,
 * with the bounds above asked of each part before it is parsed.
 */
function boundedDocxReader(zip: JSZip) {
    let bytes = 0;
    let elements = 0;
    return {
        exists: (name: string): boolean => zip.file(name) !== null,
        read: async (name: string, encoding?: string): Promise<string | Uint8Array> => {
            const part = zip.file(name);
            if (!part) throw badRequest('This Word document is damaged and cannot be read.');
            const { chunks, size } = await inflateEntryBounded(part, MAX_DOCX_XML_BYTES, name);
            const content = Buffer.concat(chunks, size);
            bytes += size;
            elements += countElements(content);
            if (bytes > MAX_DOCX_XML_BYTES || elements > MAX_DOCX_ELEMENTS) throw docxTooLarge();
            return encoding ? new TextDecoder(encoding).decode(content) : content;
        },
    };
}

/**
 * Convert a .docx byte payload to sanitised HTML for an IC policy version.
 * Mammoth maps Word styles to semantic HTML; we then run it through the Epic-C
 * sanitiser (same allowlist as every other policy write path).
 */
export async function docxToPolicyHtml(bytes: ArrayBuffer | Buffer): Promise<string> {
    // `file` is mammoth's own input for an already opened package. Its types
    // name only a path and a buffer, which it would unpack without a bound.
    const input = { file: boundedDocxReader(await JSZip.loadAsync(bytes)) };
    try {
        const { value } = await mammoth.convertToHtml(input as unknown as { buffer: Buffer }, {
            // The sanitiser drops every picture, so none is unpacked for it.
            convertImage: mammoth.images.imgElement(async () => ({ src: '' })),
            // Output rules carried inside the file could multiply the output.
            includeEmbeddedStyleMap: false,
        });
        return sanitizeRichTextHtml(value ?? '');
    } catch (err) {
        if (err instanceof ArchiveSizeClaimError) throw docxTooLarge();
        throw err;
    }
}
