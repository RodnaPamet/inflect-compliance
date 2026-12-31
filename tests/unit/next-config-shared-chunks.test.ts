/**
 * How many script files a page's entry may start with, and what its layouts keep
 * out of it (next.config.js).
 *
 * At Next's 25, half of the page entries were full, and a module webpack would
 * still have shared stayed copied in each entry that uses it, so a route loaded
 * the same code twice and its First Load JS moved with every page added
 * anywhere. The effect is measured by
 * tests/guardrails/bundle-size-budget.test.ts, which needs a production build;
 * this checks, without one, that the real hook still sets it, for the browser's
 * files only.
 *
 * What a layout holds goes to a chunk of that layout, so that no page under it
 * carries a second copy. The hook names the layouts by their directory; a moved
 * one would switch its rule off without a word, so each is looked for on disk.
 */
import fs from 'node:fs';
import path from 'node:path';

type Chunk = { name?: string };
type LayoutGroup = {
    name: string;
    chunks: (chunk: Chunk) => boolean;
    test: (module: { type: string }, context: { chunkGraph: { getModuleChunksIterable: () => Chunk[] } }) => boolean;
};
type SplitChunks = { maxInitialRequests: number; minSize: number; cacheGroups?: Record<string, unknown> };
type WebpackConfig = { context: string; optimization?: { splitChunks?: SplitChunks | false }; output?: { hashDigestLength: number; filename: string } };
type HookOptions = { dev: boolean; isServer: boolean; nextRuntime?: 'nodejs' | 'edge' };
type NextConfigModule = { webpack: (config: WebpackConfig, options: HookOptions) => WebpackConfig };

const repoRoot = path.resolve(__dirname, '../..');

const nextConfig = require(path.join(repoRoot, 'next.config.js')) as NextConfigModule;

/** What Next hands the hook for the browser's files. */
const nextsOwn = (): SplitChunks => ({ maxInitialRequests: 25, minSize: 20000, cacheGroups: { framework: { name: 'framework' } } });

function splitChunksOf(options: HookOptions) {
    return nextConfig.webpack({ context: repoRoot, optimization: { splitChunks: nextsOwn() } }, options).optimization?.splitChunks;
}

describe('next.config.js webpack hook: shared chunks', () => {
    it('lets a page entry of a production build start with 40 files, and changes nothing else', () => {
        const { cacheGroups, ...rest } = splitChunksOf({ dev: false, isServer: false }) as SplitChunks;
        const { cacheGroups: own, ...restOfOwn } = nextsOwn();
        expect(rest).toEqual({ ...restOfOwn, maxInitialRequests: 40 });
        expect(cacheGroups).toMatchObject(own!);
    });

    it.each([
        ['the server compilation', { dev: false, isServer: true, nextRuntime: 'nodejs' as const }],
        ['the edge compilation', { dev: false, isServer: true, nextRuntime: 'edge' as const }],
        ['`next dev`', { dev: true, isServer: false }],
    ])('leaves %s as Next made it', (_name, options) => {
        expect(splitChunksOf(options)).toEqual(nextsOwn());
    });

    it('names the browser files of a production build so that none reads as a card number', () => {
        // The shortest payment card number has twelve digits. With sixteen, one or two
        // file names of every build passed for one, and each page names its scripts.
        const own = () => ({ hashDigestLength: 16, filename: 'static/chunks/[name]-[contenthash].js' });
        const outputFor = (options: HookOptions) => nextConfig.webpack({ context: repoRoot, output: own() }, options).output;
        expect(outputFor({ dev: false, isServer: false })).toEqual({ ...own(), hashDigestLength: 11 });
        expect(outputFor({ dev: false, isServer: true, nextRuntime: 'nodejs' })).toEqual(own());
        expect(outputFor({ dev: true, isServer: false })).toEqual(own());
    });

    it('takes a compilation without shared chunks as it is', () => {
        const out = nextConfig.webpack({ context: repoRoot, optimization: { splitChunks: false } }, { dev: false, isServer: false });
        expect(out.optimization?.splitChunks).toBe(false);
    });

    describe('a chunk for each layout', () => {
        const { framework: _framework, ...groups } = (splitChunksOf({ dev: false, isServer: false }) as SplitChunks).cacheGroups!;
        const layouts = Object.values(groups) as LayoutGroup[];
        const holds = (group: LayoutGroup, chunk: string, type = 'javascript/auto') =>
            group.test({ type }, { chunkGraph: { getModuleChunksIterable: () => [{ name: 'app/other/page' }, { name: chunk }] } });
        /** Every layout of the app, by the name of its chunk. */
        const onDisk = (fs.readdirSync(path.join(repoRoot, 'src/app'), { recursive: true }) as string[])
            .filter((file) => path.basename(file) === 'layout.tsx')
            .map((file) => `app/${file.slice(0, -'.tsx'.length)}`);

        it('is there for the root, the workspace and the organization, and each names a layout that exists', () => {
            expect(layouts.map((group) => onDisk.filter((chunk) => holds(group, chunk)))).toEqual([
                ['app/layout'],
                ['app/t/[tenantSlug]/(app)/layout'],
                ['app/org/[orgSlug]/layout'],
            ]);
        });

        it('takes a module only from what loads with that layout', () => {
            const inside = layouts.map((group) => group.chunks({ name: 'app/t/[tenantSlug]/(app)/controls/page' }));
            const portal = layouts.map((group) => group.chunks({ name: 'app/t/[tenantSlug]/client/page' }));
            const later = layouts.map((group) => group.chunks({}));
            expect({ inside, portal, later }).toEqual({
                inside: [true, true, false],
                portal: [true, false, false],
                later: [true, false, false],
            });
        });

        it('leaves style sheets and what no layout holds where they are', () => {
            expect(layouts.some((group) => holds(group, 'app/layout', 'css/mini-extract'))).toBe(false);
            expect(layouts.some((group) => holds(group, 'app/login/page'))).toBe(false);
        });
    });
});
