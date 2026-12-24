/**
 * The upload client and the PDF library stay behind one door each, loaded on
 * demand (Islestone module A31c; Islestone's guard `attachments-client-seams`,
 * sub-phase 4.4b, same licensor; its owner decisions 453 and 461).
 *
 *   1. Only the uploads hook names `@uppy/*`, its core and its tus plugin and
 *      nothing else: no dashboard, no drop UI, no remote source.
 *   2. Only the PDF preview names `pdfjs-dist`.
 *   3. Each does so through `import()` or a type import, and the preview's two
 *      components are themselves reached that way alone, so neither library is
 *      in any page's first load.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';

import * as ts from 'typescript';

import { repoFiles, repoRelative } from '../helpers/repo-files';

const UPLOADS = 'src/components/pm/work-items/data/use-uploads.ts';
const ATTACHMENTS = 'src/components/pm/work-items/attachments';
const PDF = `${ATTACHMENTS}/PdfPages.tsx`;

interface Named {
    from: string;
    specifier: string;
    how: 'static' | 'type' | 'dynamic';
}

/** What a source names: `import` and `export … from`, a type import, and `import()`. */
function namedBy(from: string, text: string): Named[] {
    const out: Named[] = [];
    const visit = (node: ts.Node): void => {
        const literal = (e: ts.Expression | undefined) => (e && ts.isStringLiteralLike(e) ? e.text : null);
        if (ts.isImportDeclaration(node)) out.push({ from, specifier: literal(node.moduleSpecifier)!, how: node.importClause?.isTypeOnly ? 'type' : 'static' });
        else if (ts.isExportDeclaration(node) && node.moduleSpecifier) out.push({ from, specifier: literal(node.moduleSpecifier)!, how: node.isTypeOnly ? 'type' : 'static' });
        else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) out.push({ from, specifier: literal(node.arguments[0]) ?? '', how: 'dynamic' });
        ts.forEachChild(node, visit);
    };
    visit(ts.createSourceFile(from, text, ts.ScriptTarget.Latest, true, from.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS));
    return out;
}

/** The file an app specifier names, without its extension; a package's own name otherwise. */
function targetOf({ from, specifier }: Named): string {
    if (specifier.startsWith('@/')) return `src/${specifier.slice(2)}`;
    return specifier.startsWith('.') ? path.posix.join(path.posix.dirname(from), specifier) : specifier;
}

const WORTH_READING = /uppy|pdfjs|PdfPages|AttachmentPreview/;
// The shared components' package too: a file input there would be in every page's first load.
const files = ['src', 'packages/ui/src'].flatMap((under) => repoFiles({ under, extensions: ['.ts', '.tsx'] })).map(repoRelative);
const names = files.flatMap((rel) => {
    const text = readFileSync(rel, 'utf8');
    return WORTH_READING.test(text) ? namedBy(rel, text) : [];
});
const edges = (of: readonly Named[], wanted: (target: string) => boolean) =>
    of.filter((n) => wanted(targetOf(n))).map((n) => `${n.from} ${n.how} ${n.specifier}`).sort();

describe('the upload client and the PDF library', () => {
    it('are named by one file each, on demand', () => {
        expect(files.length).toBeGreaterThan(3_000);
        expect(edges(names, (t) => t.startsWith('@uppy/'))).toEqual([`${UPLOADS} dynamic @uppy/core`, `${UPLOADS} dynamic @uppy/tus`, `${UPLOADS} type @uppy/core`]);
        expect(edges(names, (t) => t === 'pdfjs-dist' || t.startsWith('pdfjs-dist/'))).toEqual([`${PDF} dynamic pdfjs-dist`]);
    });

    it('are behind components that are themselves loaded on demand', () => {
        expect(edges(names, (t) => t === `${ATTACHMENTS}/PdfPages` || t === `${ATTACHMENTS}/AttachmentPreview`)).toEqual([
            `${ATTACHMENTS}/AttachmentList.tsx dynamic ./AttachmentPreview`,
            `${ATTACHMENTS}/AttachmentPreview.tsx dynamic ./PdfPages`,
        ]);
    });

    it('would be found if a page named them', () => {
        const planted = namedBy('src/components/pm/work-items/Planted.tsx', "import Uppy from '@uppy/core';\nexport { PdfPages } from './attachments/PdfPages';\nimport type { Meta } from '@uppy/core';\n// import x from 'pdfjs-dist';\n");
        expect(edges(planted, () => true)).toEqual([
            'src/components/pm/work-items/Planted.tsx static ./attachments/PdfPages',
            'src/components/pm/work-items/Planted.tsx static @uppy/core',
            'src/components/pm/work-items/Planted.tsx type @uppy/core',
        ]);
    });
});
