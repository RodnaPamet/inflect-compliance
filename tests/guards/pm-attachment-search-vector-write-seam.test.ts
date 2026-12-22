/**
 * One seam for the PM module's attachment name vectors (Islestone module A32g;
 * the attachment half of Islestone's `search-vector-write-seam.test.ts`, sub-phase
 * 4.4b, same licensor; its owner decisions 452 and 477).
 *
 *   1. Only `src/app-layer/repositories/pm/AttachmentSearchVectorRepository.ts`
 *      touches the `AttachmentSearchVector` table or calls the two functions that
 *      read it (their bodies are pinned by `pm-search-definer-functions.test.ts`).
 *   2. Every usecase that attaches a file (`FileRepository.createAttachment`)
 *      writes its name's vector in the same function, and every one that removes
 *      one (`FileRepository.softDeleteAttachments`) removes it, but a checklist
 *      record's PDF, which is never indexed. The writers found are pinned, so a
 *      new one is a reviewed change here.
 *   3. Evidence and a checklist record's PDF are never indexed: the one writer asks
 *      the placement and the place first.
 *   4. The bulk path is the scale seed's alone.
 *
 * The population comes from git; the detectors prove themselves on planted sources.
 */
import { readFileSync } from 'node:fs';
import * as ts from 'typescript';

import { placeOfName } from '@/app-layer/repositories/pm/AttachmentSearchVectorRepository';

import { repoFiles, repoRelative } from '../helpers/repo-files';
import { codeOf } from '../helpers/source-blocks';

interface Source {
    rel: string;
    text: string;
}

const SEAM = 'src/app-layer/repositories/pm/AttachmentSearchVectorRepository.ts';
const UPLOAD = 'src/app-layer/usecases/pm/file-upload.ts';
/** Takes the place of a PDF the module made (a checklist record's, a canvas's pack), whose name has no vector. */
const NOT_INDEXED = 'src/app-layer/usecases/pm/generated-file.ts#fileGeneratedPdf';

const touches = (text: string) => /"AttachmentSearchVector"/.test(text) || /\.attachmentSearchVector\b/.test(text) || /\bsearch_(page_)?attachment_names\b/.test(text);
const bulk = (text: string) => /\bAttachmentSearchVectorRepository\.insertBulkForSeed\s*\(/.test(text);

/** The function declaration or method a node sits in. */
function enclosingFunction(node: ts.Node): { node: ts.Node; name: string } | null {
    for (let n: ts.Node | undefined = node.parent; n; n = n.parent) {
        if (ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n)) return { node: n, name: n.name?.getText() ?? '<anonymous>' };
    }
    return null;
}

/** Every usecase function that attaches or removes a file, and whether it keeps the name's vector. */
function writers(sources: readonly Source[]): Array<{ at: string; keeps: boolean }> {
    const out = new Map<string, boolean>();
    for (const { rel, text } of sources.filter((s) => s.rel.startsWith('src/app-layer/usecases/') && s.text.includes('FileRepository'))) {
        const sf = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true);
        const visit = (node: ts.Node) => {
            if (ts.isCallExpression(node)) {
                const callee = node.expression.getText(sf);
                const needs = callee === 'FileRepository.createAttachment' ? /AttachmentSearchVectorRepository\.replaceForAttachment\(/ : callee === 'FileRepository.softDeleteAttachments' ? /AttachmentSearchVectorRepository\.removeFor(Attachments|Comments)\(/ : null;
                const fn = needs && enclosingFunction(node);
                if (needs && fn) out.set(`${rel}#${fn.name}`, needs.test(fn.node.getText(sf)));
            }
            ts.forEachChild(node, visit);
        };
        visit(sf);
    }
    return [...out].map(([at, keeps]) => ({ at, keeps })).sort((a, b) => (a.at < b.at ? -1 : 1));
}

const read = (abs: string): Source => ({ rel: repoRelative(abs), text: readFileSync(abs, 'utf8') });
const SRC = repoFiles({ under: 'src', extensions: ['.ts', '.tsx'] }).map(read);
const SCRIPTS = repoFiles({ under: 'scripts', extensions: ['.ts', '.mts', '.mjs', '.js'] }).map(read);

describe('attachment name vectors: one seam', () => {
    it('only the repository touches the table and its search functions', () => {
        expect(SRC.filter((s) => touches(codeOf(s.text))).map((s) => s.rel)).toEqual([SEAM]);
        expect(SCRIPTS.filter((s) => /\b(INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+("pm"\.)?"AttachmentSearchVector"/i.test(s.text)).map((s) => s.rel)).toEqual([]);
        expect([...SRC, ...SCRIPTS].filter((s) => s.rel !== SEAM && bulk(s.text)).map((s) => s.rel)).toEqual(['scripts/pm-seed-scale/attachments.ts']);
    });

    it('every usecase that attaches or removes a file keeps its name\'s vector in the same function', () => {
        const found = writers(SRC);
        expect(found.map((w) => w.at)).toEqual([
            'src/app-layer/usecases/pm/attachment.ts#removeInTx',
            `${UPLOAD}#attachFileInTx`,
            NOT_INDEXED,
            'src/app-layer/usecases/pm/page-comment.ts#deletePageComment',
            'src/app-layer/usecases/pm/work-item-collab.ts#deleteComment',
        ]);
        expect(found.filter((w) => !w.keeps).map((w) => w.at)).toEqual([NOT_INDEXED]);
    });

    it('indexes no evidence and no PDF the module made', () => {
        expect(codeOf(readFileSync(UPLOAD, 'utf8'))).toContain("const named = parent.placement === 'LISTED' ? placeOfName(parent) : null;");
        const at = { workItemId: null, pageId: null, commentId: null };
        expect([placeOfName(at), placeOfName({ ...at, workItemId: 'w' }), placeOfName({ ...at, pageId: 'g', commentId: 'c' }), placeOfName({ ...at, workItemId: 'w', pageId: 'g' })]).toEqual([
            null,
            { workItemId: 'w', pageId: null, commentId: null },
            { workItemId: null, pageId: 'g', commentId: 'c' },
            null,
        ]);
    });
});

describe('the detectors, on planted sources', () => {
    it('flag a usecase that forgets the vector, and SQL outside the seam', () => {
        const planted: Source[] = [
            {
                rel: 'src/app-layer/usecases/pm/planted.ts',
                text: [
                    'export async function forgets(db) { await FileRepository.softDeleteAttachments(db); }',
                    'export async function attaches(db) { await FileRepository.createAttachment(db); }',
                    'export async function careful(db) { await FileRepository.softDeleteAttachments(db); await AttachmentSearchVectorRepository.removeForAttachments(db); }',
                ].join('\n'),
            },
        ];
        expect(writers(planted)).toEqual([
            { at: 'src/app-layer/usecases/pm/planted.ts#attaches', keeps: false },
            { at: 'src/app-layer/usecases/pm/planted.ts#careful', keeps: true },
            { at: 'src/app-layer/usecases/pm/planted.ts#forgets', keeps: false },
        ]);
        expect([touches('SELECT * FROM "pm"."search_attachment_names"(1)'), touches('db.attachmentSearchVector.count()'), touches('SearchVector')]).toEqual([true, true, false]);
    });
});
