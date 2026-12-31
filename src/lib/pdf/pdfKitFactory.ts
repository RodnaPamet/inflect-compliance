/**
 * PDFKit Document Factory
 *
 * Creates pre-configured PDFKit documents with consistent margins,
 * metadata, and brand colors.
 */
import fs from 'node:fs';
import path from 'node:path';
import PDFDocument from 'pdfkit';
import type { ReportMeta } from './types';

// ─── Fonts ───

/**
 * The faces every report draws with. PDFKit's built-in Helvetica carries only
 * the WinAnsi code page, so Cyrillic printed as garbage: a Bulgarian policy a
 * workspace wrote itself came out unreadable, and no report could be offered
 * in Bulgarian (#5996). Noto Sans covers Latin, Greek and Cyrillic, and PDFKit
 * embeds only the glyphs a document uses.
 *
 * The files are read from `src/data/fonts` at `process.cwd()`, which the
 * runtime image copies (Dockerfile; held by
 * `tests/guardrails/catalogue-reaches-production.test.ts`), as the catalogue
 * dictionaries are. Licensed under the SIL Open Font License (`OFL.txt` beside
 * them).
 */
export const FONT = {
    regular: 'Body',
    bold: 'Body-Bold',
} as const;

const FONT_FILES: Record<(typeof FONT)[keyof typeof FONT], string> = {
    [FONT.regular]: 'NotoSans-Regular.ttf',
    [FONT.bold]: 'NotoSans-Bold.ttf',
};

let fontBytes: Map<string, Buffer> | null = null;

/** Each face's bytes, read once per process. */
function fontsOnDisk(): Map<string, Buffer> {
    if (fontBytes) return fontBytes;
    const dir = path.join(process.cwd(), 'src/data/fonts');
    fontBytes = new Map(
        Object.entries(FONT_FILES).map(([name, file]) => [name, fs.readFileSync(path.join(dir, file))]),
    );
    return fontBytes;
}

// ─── Brand Tokens ───

export const BRAND = {
    navy:       '#0f172a',
    purple:     '#7c3aed',
    slate:      '#64748b',
    slateLight: '#94a3b8',
    white:      '#ffffff',
    lightGray:  '#f1f5f9',
    medGray:    '#e2e8f0',
    red:        '#ef4444',
    amber:      '#f59e0b',
    green:      '#22c55e',
} as const;

// ─── Margins ───

export const MARGINS = {
    top: 60,
    bottom: 50,
    left: 50,
    right: 50,
} as const;

export const PAGE_WIDTH = 595.28;    // A4 portrait width (pt)
export const PAGE_HEIGHT = 841.89;   // A4 portrait height (pt)
export const CONTENT_WIDTH = PAGE_WIDTH - MARGINS.left - MARGINS.right;

/**
 * Create a new PDFKit document with branding defaults.
 *
 * `madeWith` is what the file's properties name as its creator. `null` names
 * nothing: a quote or a delivery note is its seller's, and goes to a customer
 * who has never heard of this product (#6859).
 */
export function createPdfDocument(
    meta: Pick<ReportMeta, 'reportTitle' | 'reportSubtitle' | 'tenantName' | 'generatedAt'> & { madeWith?: string | null },
): PDFKit.PDFDocument {
    const doc = new PDFDocument({
        size: 'A4',
        margins: { ...MARGINS },
        bufferPages: true,  // enables page counting for footers
        info: {
            Title: meta.reportTitle,
            Author: meta.tenantName,
            Subject: meta.reportSubtitle || meta.reportTitle,
            Creator: meta.madeWith ?? 'Inflect Compliance',
            Producer: 'PDFKit',
            CreationDate: new Date(meta.generatedAt),
        },
    });

    if (meta.madeWith === null) delete doc.info.Creator;

    for (const [name, bytes] of fontsOnDisk()) doc.registerFont(name, bytes);
    // Text drawn before any section picks a face would otherwise fall back to
    // Helvetica.
    doc.font(FONT.regular);

    return doc;
}
