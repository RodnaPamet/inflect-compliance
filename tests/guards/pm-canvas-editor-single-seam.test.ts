/**
 * THE CANVAS EDITOR IS THE MODULE'S ONE DOOR TO TLDRAW (Islestone module A29;
 * Islestone's guard `canvas-editor-single-seam`, same licensor; its sub-phases
 * 4.2a and 4.2b).
 *
 *   1. In the module (a path with a `pm` folder in `src/`), only
 *      `src/components/pm/canvas/CanvasEditor.tsx` imports `tldraw`,
 *      `@tldraw/*` or its stylesheet. The canvas's schema, its projection and
 *      the Yjs binding are shared with the collaboration server and name
 *      tldraw's records by their shape alone.
 *   2. The editor is reached only from `CanvasFrame.tsx` (the live canvas's and
 *      a version's frame, A30b), through `next/dynamic` with `ssr: false`, so
 *      tldraw is in no route's first load.
 *   3. Nothing the collaboration server, the worker or the scheduler bundles
 *      reaches tldraw: the walk follows every bundled edge from their entry
 *      points, dynamic imports and client modules included.
 */
import fs from 'node:fs';
import path from 'node:path';

import ts from 'typescript';

import { bundledSpecifiers, reachFrom, resolveSpecifier, specifiersOf } from '../helpers/client-import-graph';
import { REPO_ROOT, repoFiles, repoRelative } from '../helpers/repo-files';

const EDITOR = 'src/components/pm/canvas/CanvasEditor.tsx';
const FRAME = 'src/components/pm/canvas/CanvasFrame.tsx';
const SERVER_ENTRIES = ['scripts/collab.ts', 'scripts/worker.ts', 'scripts/scheduler.ts', 'scripts/worker-healthcheck.ts'];

const namesTldraw = (spec: string) => spec === 'tldraw' || spec.startsWith('tldraw/') || spec.startsWith('@tldraw/');

/** How a file loads `spec`: `dynamic` (an argument of `dynamic(() => import(…), { ssr: false })`), or `other`. */
function loadsOf(source: string, spec: string): Array<'dynamic' | 'other'> {
    const file = ts.createSourceFile('x.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const found: Array<'dynamic' | 'other'> = [];
    const visit = (node: ts.Node): void => {
        if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier) && node.moduleSpecifier.text === spec) {
            if (!(ts.isImportDeclaration(node) && node.importClause?.isTypeOnly)) found.push('other');
        }
        if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
            const [arg] = node.arguments;
            if (arg && ts.isStringLiteral(arg) && arg.text === spec) found.push(isLazy(node) ? 'dynamic' : 'other');
        }
        ts.forEachChild(node, visit);
    };
    visit(file);
    return found;
}
function isLazy(load: ts.Node): boolean {
    for (let node = load.parent; node; node = node.parent) {
        if (!ts.isCallExpression(node) || !ts.isIdentifier(node.expression) || node.expression.text !== 'dynamic') continue;
        const options = node.arguments[1];
        return Boolean(
            options &&
                ts.isObjectLiteralExpression(options) &&
                options.properties.some((p) => ts.isPropertyAssignment(p) && p.name.getText() === 'ssr' && p.initializer.kind === ts.SyntaxKind.FalseKeyword),
        );
    }
    return false;
}

const sources = repoFiles({ under: 'src', extensions: ['.ts', '.tsx'] });

describe('GUARD: the canvas editor is the one door to tldraw', () => {
    it('no other file of the module imports tldraw', () => {
        const files = sources.filter((f) => /\/pm\//.test(repoRelative(f)));
        // The population is real, and holds the canvas's shared files.
        expect(files.map(repoRelative)).toEqual(expect.arrayContaining(['src/lib/pm/canvas/schema.ts', 'src/lib/pm/canvas/yjs-binding.ts', FRAME]));
        expect(files.filter((f) => specifiersOf(f).some(namesTldraw)).map(repoRelative)).toEqual([EDITOR]);
    });

    it('the editor is loaded by its frame alone, through next/dynamic', () => {
        const target = path.join(REPO_ROOT, EDITOR);
        const loads = sources.flatMap((f) =>
            specifiersOf(f)
                .filter((spec) => resolveSpecifier(spec, f) === target)
                .flatMap((spec) => loadsOf(fs.readFileSync(f, 'utf8'), spec).map((how) => `${repoRelative(f)}: ${how}`)),
        );
        expect(loads).toEqual([`${FRAME}: dynamic`]);
    });

    it('nothing a server process bundles reaches tldraw', () => {
        const { reached, unresolved, via } = reachFrom(SERVER_ENTRIES.map((f) => path.join(REPO_ROOT, f)));
        expect([...reached.keys()].map(repoRelative)).toEqual(expect.arrayContaining(['src/lib/pm/collab/server.ts', 'src/app-layer/usecases/pm/canvas-content-store.ts']));
        expect(unresolved.filter(({ spec }) => namesTldraw(spec)).map(({ module, spec }) => `${via(module)} imports ${spec}`)).toEqual([]);
    });

    it('the detectors see every form of import and no type or prose', () => {
        const found = (source: string) => bundledSpecifiers(source, 'x.tsx').filter(namesTldraw);
        expect(found("import { Tldraw } from 'tldraw';\nimport 'tldraw/tldraw.css';\nconst s = import('@tldraw/store');")).toEqual(
            expect.arrayContaining(['tldraw', 'tldraw/tldraw.css', '@tldraw/store']),
        );
        expect(found("// import { Tldraw } from 'tldraw';\nimport type { Editor } from 'tldraw';\nexport type E = Editor;")).toEqual([]);
        const how = (source: string) => loadsOf(source, './E');
        expect(how("const E = dynamic(() => import('./E'), { ssr: false });")).toEqual(['dynamic']);
        expect(how("const E = dynamic(() => import('./E'));")).toEqual(['other']);
        expect(how("import E from './E';\nvoid import('./E');")).toEqual(['other', 'other']);
        expect(how("import type E from './E';")).toEqual([]);
    });
});
