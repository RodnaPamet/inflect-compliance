/**
 * GUARD: a `require()` inside a function never asks for a module that the
 * production build makes asynchronous.
 *
 * Next leaves the packages of `serverExternalPackages` (and of its own list) to
 * Node. One whose entry for `import` is an ES module is loaded by `import()`, so
 * webpack makes every module that imports it, and every module that imports one
 * of those, asynchronous. `import` waits for such a module. `require()` hands
 * over the promise, and what is taken out of it is `undefined`.
 *
 * That lost the audit trail's own rows: `src/lib/prisma.ts` took
 * `appendAuditEntry` out of `require('./audit/audit-writer')`, whose imports
 * reach `@opentelemetry/api` and `pg`. The call threw, the audit extension swallowed it,
 * and in production nothing said so. Jest and `tsx` load CommonJS, where the
 * same line works, so no other test can see it.
 *
 * The mend at such a place is `await import()`, or a plain import where no
 * cycle forbids one.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

import * as ts from 'typescript';

import { resolveSpecifier } from '../helpers/client-import-graph';
import { REPO_ROOT, repoFiles, repoRelative } from '../helpers/repo-files';

const nextConfig = require('../../next.config.js') as { serverExternalPackages: string[] };

/** The packages Next leaves to Node: the repository's list and Next's own. */
function externalPackages(): string[] {
    const own = path.join(path.dirname(require.resolve('next/package.json')), 'dist/lib/server-external-packages.jsonc');
    // One name a line; the lines between them are comments.
    const names = [...fs.readFileSync(own, 'utf8').matchAll(/^\s*"([^"]+)",?\s*$/gm)].map((m) => m[1]!);
    return [...new Set([...nextConfig.serverExternalPackages, ...names])];
}

/** The file Node takes for `import` of the package, by the order of its own conditions. */
function importEntry(entry: unknown): string | null {
    if (typeof entry === 'string') return entry;
    if (Array.isArray(entry)) return entry.map(importEntry).find((e) => e !== null) ?? null;
    if (!entry || typeof entry !== 'object') return null;
    const map = entry as Record<string, unknown>;
    if ('.' in map) return importEntry(map['.']);
    for (const [condition, target] of Object.entries(map)) {
        if (!['node', 'import', 'module-sync', 'default'].includes(condition)) continue;
        const found = importEntry(target);
        if (found) return found;
    }
    return null;
}

/** The file `import` of the package loads, or null for one that is not installed (nothing imports it). */
function entryFile(name: string): { file: string; esModule: boolean } | null {
    // Not `require.resolve(name)`: that is the file for `require`, and many packages do not export their package.json.
    const dir = (require.resolve.paths(name) ?? []).map((from) => path.join(from, name)).find((d) => fs.existsSync(path.join(d, 'package.json')));
    if (!dir) return null;
    const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')) as { type?: string; main?: string; exports?: unknown };
    const entry = importEntry(pkg.exports) ?? pkg.main ?? 'index.js';
    return { file: path.join(dir, entry), esModule: entry.endsWith('.mjs') || (pkg.type === 'module' && !entry.endsWith('.cjs')) };
}

const EXTERNAL = new Set(externalPackages());
const ASYNC_PACKAGES = new Set([...EXTERNAL].filter((name) => entryFile(name)?.esModule));
const packageOf = (spec: string) => spec.split('/').slice(0, spec.startsWith('@') ? 2 : 1).join('/');

/**
 * What makes a module that imports `spec` asynchronous: the package itself, or
 * one that a bundled package's own entry imports (`@prisma/adapter-pg` and `pg`).
 */
const asyncBy = new Map<string, string | null>();
function whatMakesAsync(spec: string): string | null {
    const known = asyncBy.get(spec);
    if (known !== undefined) return known;
    const name = packageOf(spec);
    const entry = EXTERNAL.has(name) || name !== spec ? null : entryFile(name);
    const inner = entry?.esModule && fs.existsSync(entry.file) ? edgesOf(entry.file).statics.find((s) => ASYNC_PACKAGES.has(packageOf(s))) : undefined;
    const way = ASYNC_PACKAGES.has(name) ? spec : inner ? `${spec} → ${inner}` : null;
    asyncBy.set(spec, way);
    return way;
}

interface Edges {
    /** What an `import` or `export … from` that is kept at run time names. */
    readonly statics: readonly string[];
    /** What a `require()` names, with its line. */
    readonly requires: ReadonlyArray<{ readonly spec: string; readonly line: number }>;
}

function edgesOf(file: string): Edges {
    const sf = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    const statics: string[] = [];
    const requires: Array<{ spec: string; line: number }> = [];
    const visit = (n: ts.Node): void => {
        if (ts.isImportDeclaration(n) && ts.isStringLiteral(n.moduleSpecifier)) {
            const clause = n.importClause;
            const named = clause?.namedBindings && ts.isNamedImports(clause.namedBindings) ? clause.namedBindings.elements : null;
            if (!clause || !(clause.isTypeOnly || (!clause.name && named?.length && named.every((e) => e.isTypeOnly)))) statics.push(n.moduleSpecifier.text);
        } else if (ts.isExportDeclaration(n) && !n.isTypeOnly && n.moduleSpecifier && ts.isStringLiteral(n.moduleSpecifier)) {
            statics.push(n.moduleSpecifier.text);
        } else if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === 'require' && n.arguments.length === 1 && ts.isStringLiteral(n.arguments[0]!)) {
            requires.push({ spec: n.arguments[0].text, line: sf.getLineAndCharacterOfPosition(n.getStart()).line + 1 });
        }
        ts.forEachChild(n, visit);
    };
    visit(sf);
    return { statics, requires };
}

/** The way from a module to a package that makes it asynchronous, or null. */
function wayToAsync(start: string): string | null {
    const cameFrom = new Map<string, string | null>([[start, null]]);
    for (const file of cameFrom.keys()) {
        for (const spec of edgesOf(file).statics) {
            const next = resolveSpecifier(spec, file);
            if (next && /\.tsx?$/.test(next) && !cameFrom.has(next)) cameFrom.set(next, file);
            const by = next ? null : whatMakesAsync(spec);
            if (!by) continue;
            const way = [by];
            for (let at: string | null = file; at; at = cameFrom.get(at) ?? null) way.unshift(repoRelative(at));
            return way.join(' → ');
        }
    }
    return null;
}

describe('GUARD: no late require() of a module the production build makes asynchronous', () => {
    it('knows such a package and such a module (the detector is not vacuous)', () => {
        expect([...ASYNC_PACKAGES]).toEqual(expect.arrayContaining(['@opentelemetry/api', 'pg']));
        expect(whatMakesAsync('@prisma/adapter-pg')).toBe('@prisma/adapter-pg → pg');
        expect(wayToAsync(path.join(REPO_ROOT, 'src/lib/observability/metrics.ts'))).toBe('src/lib/observability/metrics.ts → @opentelemetry/api');
    });

    it('every require() of a source module gets the module itself', () => {
        const asked = repoFiles({ under: 'src', extensions: ['.ts', '.tsx'] }).flatMap((file) =>
            fs.readFileSync(file, 'utf8').includes('require(')
                ? edgesOf(file).requires.flatMap(({ spec, line }) => {
                      const target = resolveSpecifier(spec, file);
                      return target ? [{ at: `${repoRelative(file)}:${line}`, spec, target }] : [];
                  })
                : [],
        );
        expect(asked.length).toBeGreaterThan(5);
        const offenders = asked.flatMap(({ at, spec, target }) => {
            const way = wayToAsync(target);
            return way ? [`${at}: require('${spec}') gives a promise in production (${way}). Use await import().`] : [];
        });
        expect(offenders).toEqual([]);
    });
});
