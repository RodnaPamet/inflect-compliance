/**
 * One seam for the PM module's page search vectors (Islestone module A11d;
 * Islestone's `page-search-vector-write-seam.test.ts`, sub-phase 4.1f, same
 * licensor; its owner decision 347).
 *
 *   1. Only `src/app-layer/repositories/pm/PageSearchVectorRepository.ts`
 *      touches the `PageSearchVector` table: no other file under `src/` names
 *      it in SQL, reaches its Prisma delegate or calls `search_page_contents`,
 *      the search function that reads it (its body is pinned by
 *      `pm-search-definer-functions.test.ts`).
 *   2. Every function under `src/app-layer/` that writes a page's body or a
 *      page comment's text calls the seam in the same function, so in the same
 *      transaction: `PageContentRepository.store` (the collaboration server's
 *      store paths, a text page's and a canvas's), `PageCommentRepository.create` and `.edit` must call
 *      `replaceForSource`; a page comment's soft delete must call
 *      `removeForComments`. The writers found are pinned, so a new one is a
 *      reviewed change here. A version's restore is a store.
 *   3. The seam's bulk path, `insertBulkForSeed`, is called by the scale seed's
 *      pages and page comments alone, and nothing under `scripts/` writes the
 *      table any other way.
 *
 * The configuration literal is `pm-search-vector-write-seam.test.ts`'s check,
 * over every source and migration. The population comes from git; the
 * detectors prove themselves on planted sources.
 */
import { readFileSync } from 'node:fs';
import * as ts from 'typescript';

import { repoFiles, repoRelative } from '../helpers/repo-files';

interface Source {
    rel: string;
    text: string;
}

const SEAM = 'src/app-layer/repositories/pm/PageSearchVectorRepository.ts';
const BULK_CALLERS = ['scripts/pm-seed-scale/page-comments.ts', 'scripts/pm-seed-scale/pages.ts'];

/** Files under src/ (other than the seam) that name the table in SQL, reach its delegate or call its search function. */
function tableTouchers(sources: readonly Source[]): string[] {
    return sources
        .filter(({ rel }) => rel.startsWith('src/') && rel !== SEAM)
        .filter(({ text }) => /"PageSearchVector"/.test(text) || /\.pageSearchVector\b/.test(text) || /\bsearch_page_contents\b/.test(text))
        .map((s) => s.rel);
}

/** Files under scripts/ that write the table other than through the seam. */
function scriptWriters(sources: readonly Source[]): string[] {
    return sources
        .filter(({ rel }) => rel.startsWith('scripts/'))
        .filter(
            ({ text }) =>
                /\b(INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+("pm"\.)?"PageSearchVector"/i.test(text) ||
                /\.pageSearchVector\s*\.\s*(create|createMany|update|updateMany|upsert|delete|deleteMany)\b/.test(text),
        )
        .map((s) => s.rel);
}

/** Files other than the seam that call its bulk path. */
function bulkCallers(sources: readonly Source[]): string[] {
    return sources.filter(({ rel, text }) => rel !== SEAM && /\bPageSearchVectorRepository\.insertBulkForSeed\s*\(/.test(text)).map((s) => s.rel);
}

const TEXT_WRITES = ['PageContentRepository.store', 'PageCommentRepository.create', 'PageCommentRepository.edit'];
const COMMENT_DELETE = 'PageCommentRepository.softDelete';

interface Writer {
    file: string;
    fn: string;
    needs: 'replaceForSource' | 'removeForComments';
    calls: boolean;
}

/** The function declaration or method a node sits in; an inner callback belongs to its outer function. */
function enclosingFunction(node: ts.Node): { node: ts.Node; name: string } | null {
    for (let n: ts.Node | undefined = node.parent; n; n = n.parent) {
        if (ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n)) return { node: n, name: n.name?.getText() ?? '<anonymous>' };
    }
    return null;
}

/** Every writer function under src/app-layer/ (outside the repositories) and whether it calls the seam it needs. */
function writers(sources: readonly Source[]): Writer[] {
    const out = new Map<string, Writer>();
    const usecases = sources.filter((s) => s.rel.startsWith('src/app-layer/') && !s.rel.startsWith('src/app-layer/repositories/') && /PageContentRepository|PageCommentRepository/.test(s.text));
    for (const { rel, text } of usecases) {
        const sf = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true);
        const visit = (node: ts.Node) => {
            if (ts.isCallExpression(node)) {
                const callee = node.expression.getText(sf);
                const needs: Writer['needs'] | null = TEXT_WRITES.includes(callee) ? 'replaceForSource' : callee === COMMENT_DELETE ? 'removeForComments' : null;
                const fn = needs ? enclosingFunction(node) : null;
                if (needs && fn) {
                    out.set(`${rel}#${fn.name}#${needs}`, { file: rel, fn: fn.name, needs, calls: fn.node.getText(sf).includes(`PageSearchVectorRepository.${needs}(`) });
                }
            }
            ts.forEachChild(node, visit);
        };
        visit(sf);
    }
    return [...out.values()].sort((a, b) => (`${a.file}#${a.fn}` < `${b.file}#${b.fn}` ? -1 : 1));
}

const read = (abs: string): Source => ({ rel: repoRelative(abs), text: readFileSync(abs, 'utf8') });
const SOURCES: Source[] = [
    ...repoFiles({ under: 'src', extensions: ['.ts', '.tsx'] }).map(read),
    ...repoFiles({ under: 'scripts', extensions: ['.ts', '.mts', '.mjs', '.js'] }).map(read),
];

describe('page search vectors: one seam', () => {
    it('only PageSearchVectorRepository touches the table and its search function', () => {
        expect(tableTouchers(SOURCES)).toEqual([]);
        // The population is real: the seam itself is among the files read.
        expect(SOURCES.some((s) => s.rel === SEAM)).toBe(true);
    });

    it("nothing under scripts/ writes the table but through the seam's bulk path, which only the scale seed calls", () => {
        expect(scriptWriters(SOURCES)).toEqual([]);
        expect(bulkCallers(SOURCES).sort()).toEqual(BULK_CALLERS);
    });

    it('finds the writers of page bodies and page comments, and each calls the seam in the same function', () => {
        const found = writers(SOURCES);
        expect(found.map((w) => `${w.file}#${w.fn}`)).toEqual([
            'src/app-layer/usecases/pm/canvas-content-store.ts#storeCanvasContent',
            'src/app-layer/usecases/pm/page-comment.ts#addPageComment',
            'src/app-layer/usecases/pm/page-comment.ts#deletePageComment',
            'src/app-layer/usecases/pm/page-comment.ts#editPageComment',
            'src/app-layer/usecases/pm/page-content-store.ts#storePageContent',
        ]);
        expect(found.filter((w) => !w.calls).map((w) => `${w.file}#${w.fn} must call PageSearchVectorRepository.${w.needs}`)).toEqual([]);
    });
});

describe('the detectors, on planted sources', () => {
    const planted: Source[] = [
        {
            rel: 'src/app-layer/usecases/pm/forgetful.ts',
            text: [
                'export async function reply(db, ctx, input) {',
                '    return runInPmContext(ctx, async (db) => PageCommentRepository.create(db, ctx, input));',
                '}',
                'export async function remove(db, ctx, pageId, ids) {',
                '    await PageCommentRepository.softDelete(db, ctx, pageId, ids);',
                '}',
                'export async function quickStore(db, ctx, pageId, write) {',
                '    await PageContentRepository.store(db, ctx, pageId, write);',
                '}',
                'export async function careful(db, ctx, pageId, id, text) {',
                '    await PageCommentRepository.edit(db, ctx, pageId, id, text);',
                '    await PageSearchVectorRepository.replaceForSource(db, ctx, { pageId, commentId: id }, text.body);',
                '}',
            ].join('\n'),
        },
        { rel: 'src/app-layer/usecases/pm/sneaky.ts', text: 'export const q = Prisma.sql`DELETE FROM "pm"."PageSearchVector"`;\n' },
        { rel: 'src/app-layer/repositories/pm/OtherRepository.ts', text: 'export const q = Prisma.sql`SELECT * FROM "pm"."search_page_contents"(${x})`;\n' },
        { rel: 'scripts/seed-other.ts', text: 'await db.$executeRawUnsafe(`INSERT INTO "pm"."PageSearchVector" ("id") VALUES (1)`);\n' },
        { rel: 'scripts/verify-other.ts', text: 'await db.$queryRawUnsafe(`SELECT count(*) FROM "pm"."PageSearchVector"`);\n' },
        { rel: 'src/app-layer/usecases/pm/bulky.ts', text: 'await PageSearchVectorRepository.insertBulkForSeed(db, ctx, rows);\n' },
    ];

    it('flags a writer that skips the seam and passes one that calls it', () => {
        const found = writers(planted);
        expect(found.filter((w) => !w.calls).map((w) => w.fn).sort()).toEqual(['quickStore', 'remove', 'reply']);
        expect(found.filter((w) => w.calls).map((w) => w.fn)).toEqual(['careful']);
    });

    it('flags SQL against the table, or a call of its search function, outside the seam', () => {
        expect(tableTouchers(planted)).toEqual(['src/app-layer/usecases/pm/sneaky.ts', 'src/app-layer/repositories/pm/OtherRepository.ts']);
    });

    it('flags a script that writes the table, not one that reads it, and a caller of the bulk path', () => {
        expect(scriptWriters(planted)).toEqual(['scripts/seed-other.ts']);
        expect(bulkCallers(planted)).toEqual(['src/app-layer/usecases/pm/bulky.ts']);
    });
});
