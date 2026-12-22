/**
 * Tiptap's API comes through `@tiptap/react`, never `@tiptap/core` (Islestone
 * module A25; Islestone's `tests/guards/tiptap-through-react.test.ts`,
 * sub-phase 4.1b, same licensor). tldraw 3.x brings a Tiptap 2 whose
 * `@tiptap/core` could be the one hoisted to `node_modules/@tiptap/core`, so
 * an import of it from this repository could load Tiptap 2 beside the
 * editors' Tiptap 3. The page schema is built in two processes (the browser
 * and the collaboration server), so the two must also agree on one set:
 *
 *   - `package.json` declares no `@tiptap/core` and no `@tiptap-pro/*`;
 *   - no file git lists under `src/`, `scripts/` or `tests/` imports
 *     `@tiptap/core` (a `declare module` augmentation is not an import);
 *   - the lockfile holds one version of every `@tiptap/*` package at the root
 *     (tldraw's own nested copies are its own; `@tiptap/y-tiptap` has its own
 *     version line), and what the page schema and the Yjs binding need is
 *     pinned exactly (module map, decision 828), the collaboration server and
 *     its client among it.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { REPO_ROOT, repoFiles, repoRelative } from '../helpers/repo-files';

const pkg = JSON.parse(readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8')) as { dependencies: Record<string, string>; devDependencies: Record<string, string> };
const lock = JSON.parse(readFileSync(path.join(REPO_ROOT, 'package-lock.json'), 'utf8')) as { packages: Record<string, { version?: string }> };
const declared: Record<string, string> = { ...pkg.dependencies, ...pkg.devDependencies };

/** What the two processes must read alike: an exact pin, never a range. */
const EXACT = [
    '@hocuspocus/provider',
    '@hocuspocus/server',
    '@tiptap/extension-collaboration',
    '@tiptap/extension-collaboration-caret',
    '@tiptap/extension-details',
    '@tiptap/extension-table',
    '@tiptap/extension-table-of-contents',
    '@tiptap/y-tiptap',
    'y-protocols',
    'yjs',
];

/** Files whose code imports `@tiptap/core` (import, export-from, require or import()). */
function coreImporters(files: ReadonlyArray<{ rel: string; text: string }>): string[] {
    const pattern = /(?:\bfrom\s+|\bimport\s*\(\s*|\brequire\s*\(\s*|^\s*import\s+)['"]@tiptap\/core(?:\/[^'"]*)?['"]/m;
    return files.filter((f) => pattern.test(f.text)).map((f) => f.rel);
}

describe('Tiptap through @tiptap/react', () => {
    it('declares no @tiptap/core and no paid package', () => {
        expect(Object.keys(declared).filter((n) => n === '@tiptap/core' || n.startsWith('@tiptap-pro/'))).toEqual([]);
    });

    it('imports @tiptap/core nowhere', () => {
        const files = ['src', 'scripts', 'tests']
            .flatMap((under) => repoFiles({ under, extensions: ['.ts', '.tsx', '.mjs', '.js'] }))
            .map((abs) => ({ rel: repoRelative(abs), text: readFileSync(abs, 'utf8') }))
            // These two name it as data: this guard's planted spellings, and the advisory test that loads every copy.
            .filter((f) => !['tests/guards/pm-tiptap-through-react.test.ts', 'tests/guards/tiptap-proto-merge-is-fixed.test.ts'].includes(f.rel));
        expect(files.length).toBeGreaterThan(1000);
        expect(coreImporters(files)).toEqual([]);
    });

    it('resolves one version of the @tiptap set, and one Yjs', () => {
        const root = Object.entries(lock.packages).filter(([p]) => /^node_modules\/@tiptap\/[^/]+$/.test(p) && !p.endsWith('/y-tiptap'));
        expect(root.length).toBeGreaterThan(20);
        expect([...new Set(root.map(([, v]) => v.version))]).toHaveLength(1);
        expect(root[0]![1].version).toMatch(/^3\./);
        // Two copies of Yjs in one process break its type checks.
        for (const name of ['yjs', 'y-protocols', 'lib0', '@tiptap/y-tiptap', '@hocuspocus/common']) {
            expect({ name, copies: Object.keys(lock.packages).filter((p) => p.endsWith(`node_modules/${name}`)) }).toEqual({ name, copies: [`node_modules/${name}`] });
        }
    });

    it('pins exactly what the browser and the server must read alike', () => {
        for (const name of EXACT) expect({ name, version: declared[name] }).toEqual({ name, version: expect.stringMatching(/^\d+\.\d+\.\d+$/) });
    });

    it('the detector sees each spelling, and not an augmentation (not vacuous)', () => {
        expect(
            coreImporters([
                { rel: 'a.ts', text: "import { Node } from '@tiptap/core';" },
                { rel: 'b.ts', text: "export * from '@tiptap/core';" },
                { rel: 'c.ts', text: "const c = require('@tiptap/core');" },
                { rel: 'd.ts', text: "await import('@tiptap/core/jsx-runtime');" },
                { rel: 'e.ts', text: "import '@tiptap/core';" },
                { rel: 'f.ts', text: "declare module '@tiptap/core' { interface X {} }" },
                { rel: 'g.ts', text: "import { Node } from '@tiptap/react';" },
            ]),
        ).toEqual(['a.ts', 'b.ts', 'c.ts', 'd.ts', 'e.ts']);
    });
});
