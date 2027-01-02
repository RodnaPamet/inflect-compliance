/**
 * What `next build` holds in memory, and what `patches/next+*.patch` makes it let go.
 *
 * The production build of this product came within 0.2 GB of its 8 GB heap
 * (docs/implementation-notes/2026-12-28-build-memory.md). Three things that Next
 * keeps filled a quarter of it, and more than half while the client is compiled.
 * Two more took the square of the product's size, one in memory, one in time
 * (docs/implementation-notes/2027-01-02-build-time.md):
 *
 *   - the server's finished compilation, until the whole build had ended;
 *   - the path of each traced file, made anew for every page that uses it;
 *   - the unminified code of every chunk, all read out at once;
 *   - the path of every route, in the request of each of them;
 *   - everything below each page and each route handler, walked for each of them anew.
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

const MANY_ENTRIES = `
    require('next/dist/server/require-hook');
    const { FlightClientEntryPlugin } = require('next/dist/build/webpack/plugins/flight-client-entry-plugin');
    let walked = 0;
    const file = (name, rsc, imports) => ({ resource: name, resourceResolveData: { path: name }, loaders: [], buildInfo: { rsc }, buildMeta: {}, imports });
    const link = (to) => ({ dependency: { request: to.resource }, module: to, resolvedModule: to });
    const client = { type: 'client', isClientRef: true, clientEntryType: 'auto' };
    const button = file('/p/button.tsx', client, []), style = file('/p/button.css', undefined, []), save = file('/p/save.ts', { type: 'server', actionIds: { a1: 'save' } }, []);
    const frame = file('/p/frame.tsx', { type: 'server' }, [link(file('/p/panel.tsx', { type: 'server' }, [link(button), link(style), link(save)]))]);
    // one path, two modules: the walk goes by the first it meets, so the badge below a second one is not found
    const badge = file('/p/badge.tsx', client, []), twice = [file('/p/twice.ts', { type: 'server' }, []), file('/p/twice.ts', { type: 'server' }, [link(badge)])];
    const sameFrame = file('/p/frame.tsx', { type: 'server' }, []);
    const server = [];
    for (let i = 0; i < 50; i++) server.push(file('/p/server' + i + '.ts', { type: 'server' }, i > 0 ? [link(server[i - 1])] : []));
    const entries = new Map(), files = [button, style, save, frame, frame.imports[0].module, sameFrame, badge, ...twice, ...server];
    for (let i = 0; i < 40; i++) {
        const page = file('/p/app/page' + i + '.tsx', { type: 'server' }, [link(server[49]), link(twice[0]), link(twice[1]), link(frame), link(sameFrame)]);
        const root = { ...file('', undefined, [link(page)]), buildInfo: {} };
        entries.set('app/page' + i + '/page', { dependencies: [{ request: 'next-app-loader?', root }] });
        files.push(page, root);
    }
    const compilation = {
        entries, modules: new Set(files), options: { context: '/p' },
        moduleGraph: { getOutgoingConnections: (mod) => { walked++; return mod.imports; }, getParentBlockIndex: () => 0, getResolvedModule: (dependency) => dependency.root },
    };
    const plugin = new FlightClientEntryPlugin({ dev: false, appDir: '/p/app', isEdgeServer: false, encryptionKey: '' });
    const found = [], actions = [];
    plugin.injectActionEntry = (entry) => { actions.push([...entry.actions.keys()].join()); };
    plugin.injectClientEntryAndSSRModules = (entry) => { found.push(Object.keys(entry.clientImports).join()); return [false, undefined, undefined, { root: file('', undefined, []) }]; };
    plugin.createClientEntries({ outputPath: '/none' }, compilation).then(() => {
        process.stdout.write(JSON.stringify({ pages: [found.length, [...new Set(found.filter(Boolean))]], actions: [actions.length, [...new Set(actions)]], walkedForEachPage: walked > 50 * 40 }));
    });
`;

const ENTRY_REQUESTS = `
    const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
    require('next/dist/server/require-hook');
    const { createEntrypoints } = require('next/dist/build/entries');
    const appLoader = require('next/dist/build/webpack/loaders/next-app-loader').default;
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-requests-')));
    const files = { 'layout.js': 'Layout', 'shop/[id]/page.js': 'Item', 'shop/sale/page.js': 'Sale' };
    for (let i = 0; i < 60; i++) files['other' + i + '/page.js'] = 'Other';
    for (const [file, name] of Object.entries(files)) {
        fs.mkdirSync(path.join(dir, 'app', path.dirname(file)), { recursive: true });
        fs.writeFileSync(path.join(dir, 'app', file), 'export default function ' + name + '({ children }) { return children ?? null; }');
    }
    const pages = Object.keys(files).filter((file) => file.endsWith('page.js'));
    (async () => {
        const { server } = await createEntrypoints({
            config: { experimental: {}, basePath: '', assetPrefix: '' }, pages: {}, isDev: false, rootDir: dir, rootPaths: {}, appDir: path.join(dir, 'app'),
            appPaths: Object.fromEntries(pages.map((file) => ['/' + file.slice(0, -3), 'private-next-app-dir/' + file])), pageExtensions: ['js', 'jsx'],
        });
        const requests = Object.values(server).map((entry) => entry.import);
        const item = requests.find((request) => request.includes('name=app%2Fshop%2F%5Bid%5D%2Fpage&'));
        const code = await appLoader.call({
            getOptions: () => require('node:querystring').parse(item.slice(item.indexOf('?') + 1, -1)),
            _module: { buildInfo: {} }, _compilation: { inputFileSystem: fs }, addContextDependency() {}, addMissingDependency() {},
        });
        fs.rmSync(dir, { recursive: true, force: true });
        process.stdout.write(JSON.stringify({ entries: requests.length, namingAnUnrelatedRoute: requests.filter((request) => request.split('other').length > 12).length, besideTheItem: code.includes('["sale"]') }));
    })();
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

    it('a hundred chunks are read out a few at a time, and each is let go once it is minified', () => {
        expect(outcomeOf(FEW_AT_ONCE)).toEqual({ errors: 0, minified: 100, few: true, firstHeldAtTheEnd: false });
    }, 90_000);

    it('what no client component is below is passed by, not walked for each page', () => {
        expect(outcomeOf(MANY_ENTRIES)).toEqual({
            pages: [80, ['/p/button.tsx,/p/button.css']], actions: [40, ['/p/save.ts']], walkedForEachPage: false,
        });
    }, 90_000);

    it("an entry's request names the paths beside its own dynamic segments, not every route of the product", () => {
        expect(outcomeOf(ENTRY_REQUESTS)).toEqual({ entries: 62, namingAnUnrelatedRoute: 0, besideTheItem: true });
    }, 90_000);
});
