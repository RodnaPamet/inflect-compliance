/**
 * What `next build` holds in memory, and what `patches/next+*.patch` makes it let go.
 *
 * The production build of this product came within 0.2 GB of its 8 GB heap
 * (docs/implementation-notes/2026-12-28-build-memory.md). Four places in Next held
 * most of it, each once for every page or for every chunk:
 *
 *   - the server's finished compilation, until the whole build had ended;
 *   - the path of each traced file, made anew for every page that uses it;
 *   - the request of each page's client entry, with all its modules written out;
 *   - the unminified code of every chunk, all read out at once.
 *
 * Each has a test here that runs Next's own code on something small. They fail when
 * the patch is lost, and when a new version of Next holds on in another way.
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

const SHARED_PATHS = `
    const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
    require('next/dist/server/require-hook');
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'traced-files-')));
    const text = { 'one.js': "require('./both')", 'two.js': "require('./both')", 'both.js': 'module.exports = 1' };
    const mods = {};
    for (const [name, source] of Object.entries(text)) {
        fs.writeFileSync(path.join(dir, name), source);
        mods[name] = { resource: path.join(dir, name), originalSource: () => ({ buffer: () => Buffer.from(source) }), dependencies: name === 'both.js' ? [] : ['both.js'] };
    }
    const join = path.join;
    let made = 0;
    path.join = (...parts) => { if (parts[1] === 'both.js' && new Error().stack.split('\\n')[2].includes('next-trace-entrypoints-plugin')) made++; return join(...parts); };
    const { TraceEntryPointsPlugin } = require('next/dist/build/webpack/plugins/next-trace-entrypoints-plugin');
    const plugin = new TraceEntryPointsPlugin({ rootDir: dir, appDir: join(dir, 'app'), compilerType: 'server', appDirEnabled: true });
    let trace;
    const span = { traceChild: () => span, traceAsyncFn: async (run) => run() };
    plugin.tapfinishModules({
        hooks: { finishModules: { tapAsync: (_name, run) => { trace = run; } } },
        entries: new Map([['app/one', { dependencies: ['one.js'] }], ['app/two', { dependencies: ['two.js'] }]]),
        moduleGraph: { getModule: (dep) => mods[dep] },
        outputOptions: { path: join(dir, 'out') },
    }, span, undefined, async () => null, async (file) => fs.promises.stat(file).catch(() => null));
    trace(null, (error) => {
        const file = join(dir, 'both.js');
        const [one, two] = ['app/one', 'app/two'].map((entry) => plugin.entryTraces.get(entry).get(file));
        process.stdout.write(JSON.stringify({ error: String(error), traced: [one, two], oneNote: one === two, made }));
        fs.rmSync(dir, { recursive: true, force: true });
    });
`;

const SHORT_REQUEST = `
    require('next/dist/server/require-hook');
    const { FlightClientEntryPlugin } = require('next/dist/build/webpack/plugins/flight-client-entry-plugin');
    const loader = require('next/dist/build/webpack/loaders/next-flight-client-entry-loader').default;
    const query = require('node:querystring');
    const clientImports = Object.fromEntries(Array.from({ length: 500 }, (_, i) => ['/srv/app/components/part-' + i + '.tsx', new Set(i % 2 ? ['Part'] : [])]));
    const requestOf = (dev, context, imports) => {
        const requests = [];
        const plugin = { dev, isEdgeServer: false, addEntry: async (_compilation, _context, dependency) => { requests.push(dependency.request); } };
        const bundle = { compiler: { context, outputPath: '/srv/out' }, compilation: {}, entryName: 'app/page', clientImports: imports, bundlePath: 'app/page', absolutePagePath: '/srv/app/page.tsx' };
        FlightClientEntryPlugin.prototype.injectClientEntryAndSSRModules.call(plugin, bundle);
        return requests;
    };
    const codeOf = (request) => loader.call({ _module: { buildInfo: {} }, getOptions: () => ({ ...query.parse(request.slice(request.indexOf('?') + 1, -1)) }) });
    const [short, again] = requestOf(false, '/srv', clientImports);
    const elsewhere = Object.fromEntries(Object.entries(clientImports).map(([file, ids]) => [file.replace('/srv/', '/home/me/'), ids]));
    const [written] = requestOf(true, '/srv', clientImports);
    process.stdout.write(JSON.stringify({
        letters: short.length < 120,
        writtenOut: written.length > 20_000,
        bothLayers: short === again,
        sameCode: codeOf(short) === codeOf(written),
        // Module ids are made from it, and must not depend on where the code is checked out.
        sameInAnotherFolder: requestOf(false, '/home/me', elsewhere)[0] === short,
        anotherPage: requestOf(false, '/srv', { '/srv/app/other.tsx': new Set() })[0] !== short,
    }));
    process.exit(0);
`;

const FEW_AT_ONCE = `
    require('next/dist/server/require-hook');
    let read = 0, finished = 0, most = 0, first, firstHeldAtTheEnd;
    const swc = require.resolve('next/dist/build/swc');
    require.cache[swc] = { id: swc, filename: swc, loaded: true, exports: {
        minify: async (input) => {
            await new Promise((resolve) => setTimeout(resolve, 1));
            if (finished === 99) {
                for (let i = 0; i < 20 && first.deref(); i++) { await new Promise((resolve) => setTimeout(resolve, 10)); globalThis.gc(); }
                firstHeldAtTheEnd = first.deref() !== undefined;
            }
            finished++;
            return { code: 'min' };
        },
    } };
    const { MinifyPlugin } = require('next/dist/build/webpack/plugins/minify-webpack-plugin/src/index.js');
    const names = Array.from({ length: 100 }, (_, i) => i + '.js');
    const assets = new Map(names.map((name) => {
        const source = { sourceAndMap: () => { read++; most = Math.max(most, read - finished); return { source: 'code', map: null }; } };
        if (name === '0.js') first = new WeakRef(source);
        return [name, { info: {}, source }];
    }));
    const compilation = { name: 'server', errors: [], getAsset: (name) => assets.get(name), updateAsset: (name, source) => assets.set(name, { info: { minimized: true }, source }) };
    const cache = { getLazyHashedEtag: (source) => ({ source }), mergeEtags: (a, b) => ({ a, b }), getPromise: async () => undefined, storePromise: async () => undefined };
    class RawSource { constructor(code) { this.code = code; } }
    const { spans } = require('next/dist/build/webpack/plugins/profiling-plugin');
    const { Span } = require('next/dist/trace');
    spans.set(compilation, new Span({ name: 'webpack-compilation' }));
    new MinifyPlugin({}).optimize({}, compilation, Object.fromEntries(names.map((name) => [name, null])), cache, { RawSource }).then(() => {
        process.stdout.write(JSON.stringify({ errors: compilation.errors.length, minified: names.filter((name) => assets.get(name).source.code === 'min').length, few: most <= 16, firstHeldAtTheEnd }));
    });
`;

/** Runs a script against Next's own files, in a process that can be asked to collect its garbage. */
function outcomeOf(script: string): unknown {
    const run = spawnSync(process.execPath, ['--expose-gc', '-e', script], {
        cwd: process.cwd(),
        encoding: 'utf8',
        env: { ...process.env, NODE_OPTIONS: '' },
        timeout: 60_000,
    });
    if (run.status !== 0 || run.stderr !== '') throw new Error(`exit ${run.status}\n${run.stderr.slice(0, 2_000)}`);
    return JSON.parse(run.stdout);
}

describe('what next build holds in memory', () => {
    it('neither the result nor the plugins of a finished compilation hold it', () => {
        expect(outcomeOf(COMPILE)).toEqual({ errors: 0, plugins: 2, stillHeld: false });
    }, 90_000);

    it('a file that two pages trace has one path and one note', () => {
        expect(outcomeOf(SHARED_PATHS)).toEqual({ error: 'undefined', traced: [{ bundled: false }, { bundled: false }], oneNote: true, made: 1 });
    }, 90_000);

    it('a page with 500 client components has a short request, which builds the same module', () => {
        expect(outcomeOf(SHORT_REQUEST)).toEqual({ letters: true, writtenOut: true, bothLayers: true, sameCode: true, sameInAnotherFolder: true, anotherPage: true });
    }, 90_000);

    it('a hundred chunks are read out a few at a time, and each is let go once it is minified', () => {
        expect(outcomeOf(FEW_AT_ONCE)).toEqual({ errors: 0, minified: 100, few: true, firstHeldAtTheEnd: false });
    }, 90_000);
});
