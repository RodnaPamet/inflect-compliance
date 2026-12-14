/**
 * A production `next build` writes no persistent webpack cache.
 *
 * Next gives each compilation a filesystem cache and serialises it when the
 * compiler closes. Nothing in this repository reads it back (CI does not
 * restore it, the Docker build deletes it, the build artifact excludes it),
 * and writing it was the CI build's memory peak: 11937 MB with it, 8595 MB
 * without, measured on 2026-12-14. See
 * docs/implementation-notes/2026-12-14-build-memory-no-persistent-cache.md.
 *
 * This calls the real `webpack` hook from next.config.js the way Next does,
 * once per compilation, and checks the cache it hands back.
 */
import path from 'node:path';

type WebpackConfig = {
    context: string;
    cache?: unknown;
    resolve?: { alias?: Record<string, string> };
};
type HookOptions = { dev: boolean; isServer: boolean; nextRuntime?: 'nodejs' | 'edge' };
type NextConfigModule = { webpack: (config: WebpackConfig, options: HookOptions) => WebpackConfig };

const repoRoot = path.resolve(__dirname, '../..');

const nextConfig = require(path.join(repoRoot, 'next.config.js')) as NextConfigModule;

function nextsDefaultCache() {
    // The shape Next's webpack-config.js builds for every compilation.
    return { type: 'filesystem', maxMemoryGenerations: Infinity, name: 'server-production' };
}

const compilations: Array<[string, Omit<HookOptions, 'dev'>]> = [
    ['server', { isServer: true, nextRuntime: 'nodejs' }],
    ['edge-server', { isServer: true, nextRuntime: 'edge' }],
    ['client', { isServer: false }],
];

describe('next.config.js webpack hook: persistent cache', () => {
    it.each(compilations)('turns the cache off for the %s compilation of a production build', (_name, opts) => {
        const out = nextConfig.webpack({ context: repoRoot, cache: nextsDefaultCache() }, { ...opts, dev: false });
        expect(out.cache).toBe(false);
    });

    it.each(compilations)('leaves the %s compilation of `next dev` its cache', (_name, opts) => {
        const cache = nextsDefaultCache();
        const out = nextConfig.webpack({ context: repoRoot, cache }, { ...opts, dev: true });
        expect(out.cache).toBe(cache);
    });

    it('still runs the next-intl hook it wraps', () => {
        const out = nextConfig.webpack(
            { context: repoRoot, cache: nextsDefaultCache() },
            { isServer: true, nextRuntime: 'nodejs', dev: false },
        );
        expect(out.resolve?.alias?.['next-intl/config']).toBe(path.join(repoRoot, 'src/i18n.ts'));
    });
});
