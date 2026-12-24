/**
 * TLDRAW IS EXACTLY 3.15.6, ONE COPY (Islestone module A29a; Islestone's guard
 * `tldraw-pinned`, same licensor; its owner decision 379, ours 828).
 *
 * The 3.x licence permits production use with the watermark visible and no key;
 * from 4.0.0 it does not. The module's canvas schema
 * (`src/lib/pm/canvas/schema.ts`) mirrors the records 3.15.6 writes, so another
 * version, even a patch, is a reviewed change that re-reads the licence, the
 * record shapes and the self-hosted assets. This holds:
 *
 *   - `package.json` declares `tldraw` at exactly 3.15.6 and no `@tldraw/*`
 *     package of its own;
 *   - every `tldraw` and `@tldraw/*` in `package-lock.json`, at any nesting, is
 *     a known package at exactly 3.15.6, and tldraw's hosted sync
 *     (`@tldraw/sync*`) is not among them;
 *   - the folder the assets are served from names the same version.
 *
 * The detectors prove themselves against planted lockfiles.
 */
import fs from 'node:fs';
import path from 'node:path';

import { TLDRAW_VENDORED_VERSION } from '@/components/processes/tldraw/asset-urls';

import { REPO_ROOT } from '../helpers/repo-files';

const PINNED = '3.15.6';
/** Every tldraw package the tree may hold, all at `PINNED`. */
const KNOWN = ['@tldraw/editor', '@tldraw/state', '@tldraw/state-react', '@tldraw/store', '@tldraw/tlschema', '@tldraw/utils', '@tldraw/validate', 'tldraw'];

const PACKAGE_AT = /(?:^|\/)node_modules\/((?:@tldraw\/[^/]+)|tldraw)$/;

/** Problems with the tldraw packages a lockfile's `packages` map holds. */
function lockfileProblems(packages: Record<string, { version?: string }>): string[] {
    return Object.entries(packages).flatMap(([where, entry]) => {
        const name = PACKAGE_AT.exec(where)?.[1];
        if (!name) return [];
        const problems: string[] = [];
        if (name.startsWith('@tldraw/sync')) problems.push(`${where}: tldraw's hosted sync is not used`);
        else if (!KNOWN.includes(name)) problems.push(`${where}: ${name} is not a known tldraw package; read its licence and add it`);
        if (entry.version !== PINNED) problems.push(`${where}: ${entry.version ?? '(no version)'}, not ${PINNED}`);
        return problems;
    });
}

/** Problems with how `package.json` declares tldraw. */
function manifestProblems(deps: Record<string, string>): string[] {
    const problems = deps.tldraw === PINNED ? [] : [`tldraw: declared ${deps.tldraw ?? '(missing)'}, not exactly ${PINNED}`];
    return [...problems, ...Object.keys(deps).filter((name) => name.startsWith('@tldraw/')).map((name) => `${name}: declared directly; only tldraw is`)];
}

const read = (rel: string) => JSON.parse(fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8'));

describe('GUARD: tldraw is exactly 3.15.6, one copy', () => {
    const lock = read('package-lock.json') as { packages: Record<string, { version?: string; dependencies?: Record<string, string> }> };
    const manifest = read('package.json') as { dependencies: Record<string, string>; devDependencies?: Record<string, string> };

    it('the lockfile holds every known package once, each at the pinned version', () => {
        const found = Object.keys(lock.packages).flatMap((where) => PACKAGE_AT.exec(where)?.[1] ?? []);
        // The population: an empty scan would have no problems either.
        expect(found.sort()).toEqual(KNOWN);
        expect(lockfileProblems(lock.packages)).toEqual([]);
    });

    it('package.json declares tldraw exactly and nothing else of it, and the lockfile agrees', () => {
        expect(manifestProblems({ ...manifest.dependencies, ...(manifest.devDependencies ?? {}) })).toEqual([]);
        expect(lock.packages['']?.dependencies?.tldraw).toBe(PINNED);
    });

    it('the self-hosted assets are that version', () => {
        expect(TLDRAW_VENDORED_VERSION).toBe(PINNED);
    });

    it('the detectors find what they are for', () => {
        expect(
            lockfileProblems({
                'node_modules/tldraw': { version: '4.0.0' },
                'node_modules/foo/node_modules/@tldraw/utils': { version: '3.14.0' },
                'node_modules/@tldraw/sync-core': { version: PINNED },
                'node_modules/@tldraw/new-thing': { version: PINNED },
                'node_modules/tldraw-like': { version: '9.0.0' },
            }),
        ).toEqual([
            'node_modules/tldraw: 4.0.0, not 3.15.6',
            'node_modules/foo/node_modules/@tldraw/utils: 3.14.0, not 3.15.6',
            "node_modules/@tldraw/sync-core: tldraw's hosted sync is not used",
            'node_modules/@tldraw/new-thing: @tldraw/new-thing is not a known tldraw package; read its licence and add it',
        ]);
        expect(manifestProblems({ tldraw: '^3.15.6', '@tldraw/editor': '3.15.6' })).toEqual([
            'tldraw: declared ^3.15.6, not exactly 3.15.6',
            '@tldraw/editor: declared directly; only tldraw is',
        ]);
    });
});
