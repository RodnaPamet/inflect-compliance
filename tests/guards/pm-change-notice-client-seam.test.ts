/**
 * The PM module's change-notice stream has one client seam (Islestone module
 * A28a; Islestone's guard `change-notice-client-seam`, sub-phase 4.3a, same
 * licensor; its owner decision 424).
 *
 *   1. `src/components/pm/live/change-notice-stream.ts` is the only file of the
 *      module that constructs an `EventSource`, or reaches one as a value (an
 *      alias would hide a construction): one stream per tab. A component hears
 *      notices through `useChangeNotices`.
 *   2. Only the provider (`live-updates.tsx`) reaches the stream client, and
 *      only through a dynamic `import()` or a type import: no page's first load
 *      carries it.
 *
 * Population: the module's TypeScript from git (`modulesOfPath`). The detectors
 * prove themselves on planted sources.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';

import * as ts from 'typescript';

import { modulesOfPath } from '../helpers/module-boundaries';
import { repoFiles, repoRelative } from '../helpers/repo-files';

const CLIENT = 'src/components/pm/live/change-notice-stream.ts';
const PROVIDER = 'src/components/pm/live/live-updates.tsx';

interface Source {
    rel: string;
    text: string;
}

function walk(src: Source, visit: (node: ts.Node, sf: ts.SourceFile) => void): void {
    const sf = ts.createSourceFile(src.rel, src.text, ts.ScriptTarget.Latest, true, src.rel.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    const go = (node: ts.Node): void => {
        visit(node, sf);
        ts.forEachChild(node, go);
    };
    go(sf);
}

/** Files that construct an `EventSource`, whichever object it is reached through. */
function constructors(sources: readonly Source[]): string[] {
    return sources
        .filter((src) => {
            let found = false;
            walk(src, (node, sf) => {
                if (ts.isNewExpression(node) && /(^|\.)EventSource$/.test(node.expression.getText(sf))) found = true;
            });
            return found;
        })
        .map((s) => s.rel);
}

/** Files that name `EventSource` as a value; a type position does not count. */
function valueReferences(sources: readonly Source[]): string[] {
    return sources
        .filter((src) => {
            let found = false;
            walk(src, (node) => {
                if (!ts.isIdentifier(node) || node.text !== 'EventSource') return;
                const parent = node.parent;
                if (ts.isTypeReferenceNode(parent) || ts.isExpressionWithTypeArguments(parent) || ts.isImportSpecifier(parent)) return;
                if ((ts.isPropertySignature(parent) || ts.isPropertyDeclaration(parent)) && parent.name === node) return;
                found = true;
            });
            return found;
        })
        .map((s) => s.rel);
}

/** The repository path a module specifier names, if it names one under `src/`. */
function resolved(fromRel: string, spec: string): string | null {
    if (spec.startsWith('@/')) return `src/${spec.slice(2)}`;
    return spec.startsWith('.') ? path.posix.normalize(path.posix.join(path.posix.dirname(fromRel), spec)) : null;
}

/** Who reaches the stream client, and who imports it as a value. */
function reachesClient(sources: readonly Source[]): { reachers: string[]; staticImporters: string[] } {
    const target = CLIENT.replace(/\.ts$/, '');
    const reachers = new Set<string>();
    const staticImporters = new Set<string>();
    for (const src of sources) {
        if (src.rel === CLIENT) continue;
        walk(src, (node) => {
            if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier) && resolved(src.rel, node.moduleSpecifier.text) === target) {
                reachers.add(src.rel);
                const typeOnly = ts.isImportDeclaration(node) ? node.importClause?.isTypeOnly === true : node.isTypeOnly;
                if (!typeOnly) staticImporters.add(src.rel);
            }
            if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
                const arg = node.arguments[0];
                if (arg && ts.isStringLiteral(arg) && resolved(src.rel, arg.text) === target) reachers.add(src.rel);
            }
        });
    }
    return { reachers: [...reachers].sort(), staticImporters: [...staticImporters].sort() };
}

const sources: Source[] = repoFiles({ under: 'src', extensions: ['.ts', '.tsx'] })
    .map((abs) => ({ rel: repoRelative(abs), text: readFileSync(abs, 'utf8') }))
    .filter((s) => modulesOfPath(s.rel).includes('PM'));

describe('the PM change-notice client seam', () => {
    it('only the stream client opens an EventSource', () => {
        expect(constructors(sources)).toEqual([CLIENT]);
        // The provider only asks whether the browser has one.
        expect(valueReferences(sources).sort()).toEqual([CLIENT, PROVIDER]);
    });

    it('only the provider reaches the stream client, on demand', () => {
        expect(reachesClient(sources)).toEqual({ reachers: [PROVIDER], staticImporters: [] });
        expect(sources.find((s) => s.rel === PROVIDER)?.text).toContain("await import('./change-notice-stream')");
    });
});

describe('the detectors, on planted sources', () => {
    const planted: Source[] = [
        { rel: CLIENT, text: 'export const open = (url: string) => new EventSource(url);' },
        { rel: PROVIDER, text: "import type { X } from './change-notice-stream';\nexport const load = () => import('./change-notice-stream');" },
        { rel: 'src/components/pm/inbox/second.ts', text: "export const s = new window.EventSource('/x');" },
        { rel: 'src/components/pm/inbox/alias.ts', text: 'const ES = globalThis.EventSource;\nexport type T = EventSource;' },
        { rel: 'src/components/pm/pages/eager.ts', text: "import { open } from '@/components/pm/live/change-notice-stream';\nexport const o = open;" },
    ];

    it('find a second EventSource, an alias of one, and an eager import', () => {
        expect(constructors(planted)).toEqual([CLIENT, 'src/components/pm/inbox/second.ts']);
        expect(valueReferences(planted)).toEqual([CLIENT, 'src/components/pm/inbox/second.ts', 'src/components/pm/inbox/alias.ts']);
        expect(reachesClient(planted)).toEqual({ reachers: [PROVIDER, 'src/components/pm/pages/eager.ts'], staticImporters: ['src/components/pm/pages/eager.ts'] });
    });
});
