/**
 * A PM page's content has one writer (Islestone module A25; Islestone's
 * `tests/guards/page-content-write-seam.test.ts`, sub-phase 4.1b, same
 * licensor): the collaboration server's store path.
 *
 *   1. Only `PageContentRepository` (the store) and `PageRepository` (a
 *      page's create, which writes the row empty, or with the sample project's
 *      built-in body, 8.2) name `PageContent` in SQL
 *      or use its Prisma delegate under `src/` (the scale seed writes its own
 *      database's rows in bulk).
 *   2. `PageRepository` only creates the row (`pageContent.create`), never
 *      updates, upserts or deletes it. The body a create may start with is
 *      made in one place, `samplePageBody`, for one usecase, the sample
 *      project's; and the function that writes it writes the page's search
 *      vector and the items it names too, as a store does.
 *   3. `PageContentRepository.store` is called by one function a page kind,
 *      `storePageContent` (`src/app-layer/usecases/pm/page-content-store.ts`)
 *      for a text page and `storeCanvasContent` (`canvas-content-store.ts`, A29a)
 *      for a canvas, which only the collaboration server calls, from its store
 *      hook; so no route, job or usecase writes a page's state or projections.
 *   4. What loads the editor's schema (Tiptap, a client module `next build`
 *      refuses in a route's graph, dynamic import or not) is imported by the
 *      page editor's components, the collaboration server and each other, and
 *      the server's own modules by nothing the app is built from.
 *
 * The population comes from git; the detectors prove themselves on planted
 * sources.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import * as ts from 'typescript';

import { repoFiles, repoRelative } from '../helpers/repo-files';

const SEAM = 'src/app-layer/repositories/pm/PageContentRepository.ts';
const CREATOR = 'src/app-layer/repositories/pm/PageRepository.ts';
const USECASE = 'src/app-layer/usecases/pm/page-content-store.ts';
const CANVAS_USECASE = 'src/app-layer/usecases/pm/canvas-content-store.ts';
const SERVER = 'src/lib/pm/collab/server.ts';

interface Source {
    rel: string;
    text: string;
}

/** Files that reach the table, other than the seam and the creator. */
function tableTouchers(sources: readonly Source[]): string[] {
    return sources.filter((s) => s.rel !== SEAM && s.rel !== CREATOR && (/"PageContent"/.test(s.text) || /\.pageContent\b/.test(s.text))).map((s) => s.rel);
}

/** What the creator does with the delegate: anything but `create` is a finding. */
function creatorWrites(sources: readonly Source[]): string[] {
    const src = sources.find((s) => s.rel === CREATOR)?.text ?? '';
    const ops = [...src.matchAll(/\.pageContent\.(\w+)/g)].map((m) => m[1]!);
    return [...ops.filter((op) => op !== 'create'), ...(/"PageContent"/.test(src) ? ['raw SQL'] : [])].sort();
}

function enclosingFunction(node: ts.Node): string {
    for (let n: ts.Node | undefined = node.parent; n; n = n.parent) {
        if ((ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n)) && n.name) return n.name.getText();
    }
    return '<top level>';
}

/** `file#function` of every call whose callee matches `callee`. */
function callers(sources: readonly Source[], callee: RegExp, word: string): string[] {
    const out: string[] = [];
    for (const { rel, text } of sources) {
        if (!text.includes(word)) continue;
        const sf = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true);
        const visit = (node: ts.Node) => {
            if (ts.isCallExpression(node) && callee.test(node.expression.getText(sf))) out.push(`${rel}#${enclosingFunction(node)}`);
            ts.forEachChild(node, visit);
        };
        visit(sf);
    }
    return out.sort();
}

const storeCallers = (sources: readonly Source[]) => callers(sources, /PageContentRepository\.store$/, 'PageContentRepository');
const usecaseCallers = (sources: readonly Source[]) => [...callers(sources, /(^|\.)storePageContent$/, 'storePageContent'), ...callers(sources, /(^|\.)storeCanvasContent$/, 'storeCanvasContent')];

/** The modules that load Tiptap on the server's side, and who may import each. */
const EDITOR_SIDE = 'src/components/pm/pages/editor/';
const SERVER_SIDE = ['src/lib/pm/collab/server.ts', 'src/lib/pm/collab/internal-server.ts'];
const SCHEMA_LOADERS: Readonly<Record<string, readonly string[]>> = {
    'pm/pages/schema': [EDITOR_SIDE, 'src/lib/pm/pages/projection.ts', 'src/lib/pm/pages/schema-revision.ts', USECASE, ...SERVER_SIDE],
    'pm/pages/schema-revision': [EDITOR_SIDE, 'src/lib/pm/pages/projection.ts', ...SERVER_SIDE],
    'pm/pages/projection': [USECASE, ...SERVER_SIDE],
    'usecases/pm/page-content-store': SERVER_SIDE,
    'usecases/pm/canvas-content-store': SERVER_SIDE,
    'pm/collab/server': SERVER_SIDE,
    'pm/collab/internal-server': [],
};

/** `file -> module` of every import, static or dynamic, of a loader by a file not named for it. A type is erased. */
function schemaLeaks(sources: readonly Source[]): string[] {
    const out: string[] = [];
    for (const { rel, text } of sources) {
        for (const m of text.matchAll(/(?:^|\n)\s*(import|export)\s+(type\s)?[^;'"]*?from\s+['"]([^'"]+)['"]|\bimport\(\s*['"]([^'"]+)['"]/g)) {
            if (m[2]) continue;
            const spec = (m[3] ?? m[4])!;
            const target = spec.startsWith('.') ? path.posix.join(path.posix.dirname(rel), spec) : spec;
            for (const [module, allowed] of Object.entries(SCHEMA_LOADERS)) {
                if (target.endsWith(`/${module}`) && !allowed.some((a) => rel === a || (a.endsWith('/') && rel.startsWith(a)))) out.push(`${rel} -> ${module}`);
            }
        }
    }
    return out.sort();
}

const SOURCES: Source[] = repoFiles({ under: 'src', extensions: ['.ts', '.tsx'] }).map((abs) => ({ rel: repoRelative(abs), text: readFileSync(abs, 'utf8') }));

describe("a page's content: one writer", () => {
    it('only the store and the create reach the table', () => {
        expect(SOURCES.some((s) => s.rel === SEAM)).toBe(true);
        expect(tableTouchers(SOURCES)).toEqual([]);
    });

    it('a page create writes the row and nothing else', () => {
        expect(creatorWrites(SOURCES)).toEqual([]);
    });

    it("only the sample project's page starts with a body, and its search vector and item links are written with it", () => {
        const sample = 'src/app-layer/usecases/pm/sample-project.ts#makeSample';
        expect(callers(SOURCES, /(^|\.)samplePageBody$/, 'samplePageBody')).toEqual([sample]);
        expect(callers(SOURCES, /(^|\.)createSamplePageInTx$/, 'createSamplePageInTx')).toEqual([sample]);
        const page = 'src/app-layer/usecases/pm/page.ts';
        // One function writes a page's rows, for the two that make one; one of them alone hands it a body.
        expect(callers(SOURCES, /PageRepository\.create$/, 'PageRepository')).toEqual([`${page}#insertPageInTx`]);
        expect(callers(SOURCES, /(^|\.)insertPageInTx$/, 'insertPageInTx')).toEqual([`${page}#createPage`, `${page}#createSamplePageInTx`]);
        const withBody = SOURCES.filter((s) => s.rel === page).flatMap((s) => [...s.text.matchAll(/insertPageInTx\(db, ctx, \{[^;]*\}, body\)/g)]);
        expect(withBody).toHaveLength(1);
        for (const beside of [/PageSearchVectorRepository\.replaceForSource$/, /PageItemMentionRepository\.replaceForPage$/]) {
            expect(callers(SOURCES, beside, 'Repository')).toContain(`${page}#createSamplePageInTx`);
        }
    });

    it('only the store path of each page kind stores, and only the collaboration server calls it', () => {
        expect(storeCallers(SOURCES)).toEqual([`${CANVAS_USECASE}#storeCanvasContent`, `${USECASE}#storePageContent`]);
        expect(usecaseCallers(SOURCES).filter((c) => !c.startsWith(`${SERVER}#`))).toEqual([]);
        expect(usecaseCallers(SOURCES)).toHaveLength(2);
    });

    it("nothing the app is built from, but the page editor, loads the editor's schema", () => {
        expect(schemaLeaks(SOURCES)).toEqual([]);
        // Not vacuous: with nobody allowed, the store's own imports are found.
        expect(SOURCES.filter((s) => s.rel === USECASE).map((s) => (/pm\/pages\/projection'/.test(s.text) ? 'loads it' : 'does not'))).toEqual(['loads it']);
    });
});

describe('the detectors, on planted sources', () => {
    const planted: Source[] = [
        { rel: SEAM, text: 'export class PageContentRepository { static async store(db) { return db.pageContent.updateMany({}); } }' },
        { rel: CREATOR, text: 'export class PageRepository { static async create(db) { await db.pageContent.create({}); await db.pageContent.update({}); } }' },
        { rel: 'src/app-layer/usecases/pm/restore.ts', text: 'export async function restoreFast(db) { await PageContentRepository.store(db, {}, "p", {}); await storePageContent({}); await storeCanvasContent({}); }' },
        { rel: 'src/app/api/sneaky/route.ts', text: 'export const q = Prisma.sql`UPDATE "pm"."PageContent" SET "yjsState" = NULL`;' },
    ];

    it('flags SQL elsewhere, a create path that updates, and a second caller of each', () => {
        expect(tableTouchers(planted)).toEqual(['src/app/api/sneaky/route.ts']);
        expect(creatorWrites(planted)).toEqual(['update']);
        expect(storeCallers(planted)).toEqual(['src/app-layer/usecases/pm/restore.ts#restoreFast']);
        expect(usecaseCallers(planted)).toEqual(['src/app-layer/usecases/pm/restore.ts#restoreFast', 'src/app-layer/usecases/pm/restore.ts#restoreFast']);
    });

    it('flags a static, a dynamic and a relative import of a schema loader, and not a type', () => {
        const from = (rel: string, text: string) => schemaLeaks([{ rel, text }]);
        const route = 'src/app/api/t/[tenantSlug]/pm/pages/route.ts';
        expect(from(route, "import {\n    PAGE_SCHEMA_REVISION,\n} from '@/lib/pm/pages/schema';")).toEqual([`${route} -> pm/pages/schema`]);
        expect(from(route, "const { projectState } = await import('@/lib/pm/pages/projection');")).toEqual([`${route} -> pm/pages/projection`]);
        expect(from('src/app-layer/usecases/pm/page.ts', "import { storePageContent } from './page-content-store';")).toEqual([
            'src/app-layer/usecases/pm/page.ts -> usecases/pm/page-content-store',
        ]);
        expect(from(route, "import type { ProjectionDrops } from '@/lib/pm/pages/projection';")).toEqual([]);
        expect(from(`${EDITOR_SIDE}PageEditor.tsx`, "import { PAGE_FRAGMENT } from '@/lib/pm/pages/schema';")).toEqual([]);
    });
});
