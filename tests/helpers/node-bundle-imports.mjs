/**
 * Which imports of a directly run program could Node not load?
 *
 *   node tests/helpers/node-bundle-imports.mjs '<json array of programs>'
 *
 * A program is an entry file, or `{ name, contents }` for source given inline.
 * Prints one JSON object per program: `{ program, imports, unloadable }`.
 *
 * Each program is bundled the way `scripts/build-worker.mjs` bundles it, in
 * memory: our own code inlined, every package left as an import for Node to
 * find when the program runs. Each of those imports is then looked up by
 * Node's own resolver, which is why this is a separate process: Jest replaces
 * the resolver, and finds `next/server` where Node does not.
 *
 * An import is loadable when it is a Node built-in, or when it names a file of
 * a kind Node runs, in a package the production image keeps. The image is built with
 * `npm prune --omit=dev` and without the `@inflect/ui` workspace link
 * (Dockerfile), so a package only development needs, or one outside
 * `node_modules`, is not loadable there however well it resolves here.
 */
import { readFileSync, statSync } from 'node:fs';
import { createRequire, isBuiltin } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { build } from 'esbuild';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const require = createRequire(import.meta.url);
const locked = JSON.parse(readFileSync(path.join(ROOT, 'package-lock.json'), 'utf8')).packages;

/** The file Node would load for this import, or null when it finds none. */
function fileFor(specifier, required) {
    try {
        const file = required ? require.resolve(specifier) : fileURLToPath(import.meta.resolve(specifier));
        return statSync(file).isFile() ? file : null;
    } catch {
        return null;
    }
}

/** Whether Node runs a file of this kind: a stylesheet exists and ends the process all the same. */
function nodeRuns(file, required, attributes) {
    const extension = path.extname(file);
    if (['', '.js', '.mjs', '.cjs'].includes(extension)) return true;
    if (extension === '.json') return required || attributes?.type === 'json';
    return extension === '.node' && required;
}

/**
 * The lock file's entry for the package holding this file, or null outside
 * `node_modules`. Read from the first `node_modules` in the path rather than
 * from ROOT, because a git worktree shares the main checkout's install through
 * a symlink or a parent directory, and its files are then not under ROOT.
 */
function lockedPackageOf(file) {
    const whole = file.split(path.sep).join('/');
    const first = whole.indexOf('/node_modules/');
    if (first === -1) return null;
    const rel = whole.slice(first + 1);
    const start = rel.lastIndexOf('node_modules/') + 'node_modules/'.length;
    const name = rel.slice(start).split('/').slice(0, rel[start] === '@' ? 2 : 1).join('/');
    return locked[rel.slice(0, start) + name] ?? null;
}

function whyUnloadable({ path: specifier, kind, with: attributes }) {
    if (isBuiltin(specifier)) return null;
    const required = kind === 'require-call' || kind === 'require-resolve';
    const file = fileFor(specifier, required);
    if (!file) return 'Node finds no such file';
    if (!nodeRuns(file, required, attributes)) return 'a file Node does not run';
    const pkg = lockedPackageOf(file);
    if (!pkg) return 'not an installed package, so not in the production image';
    return pkg.dev ? 'a development dependency, so not in the production image' : null;
}

async function probe(program) {
    const inline = typeof program !== 'string';
    const { metafile } = await build({
        ...(inline
            ? { stdin: { contents: program.contents, resolveDir: ROOT, loader: 'ts' } }
            : { entryPoints: [program] }),
        absWorkingDir: ROOT,
        bundle: true,
        platform: 'node',
        target: 'node22',
        format: 'esm',
        packages: 'external',
        tsconfig: 'tsconfig.json',
        outfile: 'dist/probe.mjs',
        write: false,
        metafile: true,
        logLevel: 'error',
    });
    // What the OUTPUT still imports: an import esbuild dropped as unused, or as
    // a type, is not one Node will look for.
    const left = Object.values(metafile.outputs).flatMap((o) => o.imports.filter((i) => i.external));
    const unloadable = left.flatMap((i) => {
        const why = whyUnloadable(i);
        if (!why) return [];
        const from = Object.entries(metafile.inputs)
            .filter(([, input]) => input.imports.some((x) => x.external && x.path === i.path))
            .map(([file]) => file);
        return [{ import: i.path, why, from }];
    });
    return { program: inline ? program.name : program, imports: left.length, unloadable };
}

const programs = JSON.parse(process.argv[2] ?? '[]');
process.stdout.write(JSON.stringify(await Promise.all(programs.map(probe))));
