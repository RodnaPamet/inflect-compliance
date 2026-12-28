/**
 * A finished compilation leaves the memory of `next build`.
 *
 * A production build compiles three times in one process: the server, the edge
 * and the client. Next kept the server's whole compilation, about 5 GB of
 * modules and their sources, until the end: once in its result, once on a plugin
 * of the server's configuration. So the client was compiled beside it, and the
 * build came within 0.2 GB of its heap limit
 * (docs/implementation-notes/2026-12-28-build-memory-finished-compilation.md).
 *
 * `patches/next+*.patch` lets both go. This compiles one small file with Next's own
 * `runCompiler` and `ProfilingPlugin`, keeps what a build keeps, and asks whether
 * the compilation can still be reached. It fails when the patch is lost and when
 * a new version of Next finds another way to hold on.
 */
import { spawnSync } from 'node:child_process';

const COMPILE = `
    const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
    require('next/dist/server/require-hook');
    const { runCompiler } = require('next/dist/build/compiler');
    const { ProfilingPlugin } = require('next/dist/build/webpack/plugins/profiling-plugin');
    const { Span } = require('next/dist/trace');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'finished-compilation-'));
    fs.writeFileSync(path.join(dir, 'entry.js'), 'module.exports = 1;');
    const runWebpackSpan = new Span({ name: 'run-webpack-compiler' });
    let made;
    const config = {
        mode: 'development', devtool: false, cache: false, context: dir, entry: './entry.js', output: { path: path.join(dir, 'out') },
        plugins: [
            new ProfilingPlugin({ runWebpackSpan, rootDir: dir }),
            { apply: (compiler) => compiler.hooks.thisCompilation.tap('test', (compilation) => { made = new WeakRef(compilation); }) },
        ],
    };
    (async () => {
        const [result] = await runCompiler(config, { runWebpackSpan });
        for (let i = 0; i < 40 && made.deref(); i++) {
            await new Promise((resolve) => setTimeout(resolve, 25));
            globalThis.gc();
        }
        fs.rmSync(dir, { recursive: true, force: true });
        // Next reads both of these after its last compilation (build/webpack-build/impl.js).
        process.stdout.write(JSON.stringify({ errors: result.errors.length, plugins: config.plugins.length, stillHeld: made.deref() !== undefined }));
    })();
`;

describe('what next build keeps of a finished compilation', () => {
    it('neither its result nor its plugins hold the compilation', () => {
        const run = spawnSync(process.execPath, ['--expose-gc', '-e', COMPILE], {
            cwd: process.cwd(),
            encoding: 'utf8',
            env: { ...process.env, NODE_OPTIONS: '' },
            timeout: 60_000,
        });
        expect({ status: run.status, stdout: run.stdout, stderr: run.stderr.slice(0, 2_000) }).toEqual({
            status: 0,
            stdout: JSON.stringify({ errors: 0, plugins: 2, stillHeld: false }),
            stderr: '',
        });
    }, 90_000);
});
