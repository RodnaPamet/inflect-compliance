/**
 * How many script files a page's entry may start with (next.config.js).
 *
 * At Next's 25, half of the page entries were full, and a module webpack would
 * still have shared stayed copied in each entry that uses it, so a route loaded
 * the same code twice and its First Load JS moved with every page added
 * anywhere. The effect is measured by
 * tests/guardrails/bundle-size-budget.test.ts, which needs a production build;
 * this checks, without one, that the real hook still sets it, for the browser's
 * files only.
 */
import path from 'node:path';

type SplitChunks = { maxInitialRequests: number; minSize: number };
type WebpackConfig = { context: string; optimization?: { splitChunks?: SplitChunks | false } };
type HookOptions = { dev: boolean; isServer: boolean; nextRuntime?: 'nodejs' | 'edge' };
type NextConfigModule = { webpack: (config: WebpackConfig, options: HookOptions) => WebpackConfig };

const repoRoot = path.resolve(__dirname, '../..');

const nextConfig = require(path.join(repoRoot, 'next.config.js')) as NextConfigModule;

/** What Next hands the hook for the browser's files. */
const nextsOwn = (): SplitChunks => ({ maxInitialRequests: 25, minSize: 20000 });

function splitChunksOf(options: HookOptions) {
    return nextConfig.webpack({ context: repoRoot, optimization: { splitChunks: nextsOwn() } }, options).optimization?.splitChunks;
}

describe('next.config.js webpack hook: shared chunks', () => {
    it('lets a page entry of a production build start with 40 files, and changes nothing else', () => {
        expect(splitChunksOf({ dev: false, isServer: false })).toEqual({ ...nextsOwn(), maxInitialRequests: 40 });
    });

    it.each([
        ['the server compilation', { dev: false, isServer: true, nextRuntime: 'nodejs' as const }],
        ['the edge compilation', { dev: false, isServer: true, nextRuntime: 'edge' as const }],
        ['`next dev`', { dev: true, isServer: false }],
    ])('leaves %s as Next made it', (_name, options) => {
        expect(splitChunksOf(options)).toEqual(nextsOwn());
    });

    it('takes a compilation without shared chunks as it is', () => {
        const out = nextConfig.webpack({ context: repoRoot, optimization: { splitChunks: false } }, { dev: false, isServer: false });
        expect(out.optimization?.splitChunks).toBe(false);
    });
});
