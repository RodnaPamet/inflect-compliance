/**
 * How the server finds the page or route of an address, and what `patches/next+*.patch` spares it.
 *
 * Next tries the pattern of every dynamic route in turn until one fits. This product has more than
 * two thousand, and the project module's stand near the end: each of its requests tried about 1,500,
 * and that took a quarter of the time of a small one. The patch asks a tree of the routes first and
 * tries those alone that can fit.
 *
 * The routes here are the product's own. The first test fails when the patch is lost, the second when
 * the tree would leave out the route that Next finds without it.
 */
import { spawnSync } from 'node:child_process';

import { REPO_ROOT, repoFiles, repoRelative } from '../helpers/repo-files';

/** The routes of `src/app` as Next names them: without groups and slots. */
const pages = [
    ...new Set(
        repoFiles({ under: 'src/app', extensions: ['.ts', '.tsx'] })
            .map((file) => repoRelative(file))
            .filter((file) => /\/(page|route)\.tsx?$/.test(file))
            .map((file) => `/${file.split('/').slice(2, -1).filter((part) => !/^[(@]/.test(part)).join('/')}`),
    ),
];

const LOOK_UP = `
    require('next/dist/server/require-hook');
    const { getResolveRoutes } = require('next/dist/server/lib/router-utils/resolve-routes');
    const { getSortedRoutes, isDynamicRoute } = require('next/dist/shared/lib/router/utils');
    const { getRouteRegex } = require('next/dist/shared/lib/router/utils/route-regex');
    const { getRouteMatcher } = require('next/dist/shared/lib/router/utils/route-matcher');
    const { RouteKind } = require('next/dist/server/route-kind');
    const pages = JSON.parse(require('node:fs').readFileSync(0, 'utf8'));
    const known = new Set(pages);
    let tried = 0;
    const patterns = getSortedRoutes(pages.filter((page) => isDynamicRoute(page))).map((page) => ({ page, fits: getRouteMatcher(getRouteRegex(page)) }));
    const routes = patterns.map(({ page, fits }) => ({ page, kind: RouteKind.APP_ROUTE, match: (path) => { tried++; return fits(path); } }));
    const files = {
        buildId: 'test',
        headers: [], onMatchHeaders: [], redirects: [], rewrites: { beforeFiles: [], afterFiles: [], fallback: [] },
        getItem: async (path) => (known.has(path) ? { type: 'appFile', itemPath: path } : null),
        getDynamicRoutes: () => routes, handleLocale: (pathname) => ({ pathname }), getMiddlewareMatchers: () => undefined,
    };
    const config = { useFileSystemPublicRoutes: true, experimental: {}, basePath: '', trailingSlash: false };
    const resolve = getResolveRoutes(files, config, () => '', { dev: false, dir: '.', minimalMode: false }, {}, {});
    // One address for each route, and beside it what comes close: another word in a parameter's place, a slash at the end, a folder too few and one too many.
    const words = ['new', 'c%20d'];
    const paths = pages.flatMap((page) => words.flatMap((word) => {
        const path = page.replace(/\\[\\[?\\.\\.\\.[^\\]]+\\]\\]?/g, word + '/deep').replace(/\\[[^\\]]+\\]/g, word);
        return [path, path + '/', path.slice(0, path.lastIndexOf('/')) || '/', path + '/more'];
    }));
    (async () => {
        const wrong = [];
        let most = 0, found = 0;
        for (const path of new Set(paths)) {
            tried = 0;
            const { matchedOutput } = await resolve({ req: { url: path, headers: {}, socket: {}, method: 'GET' }, res: {}, isUpgradeReq: true });
            most = Math.max(most, tried);
            const expected = known.has(path) ? path : patterns.find(({ fits }) => fits(path))?.page ?? null;
            if (expected) found++;
            if ((matchedOutput?.itemPath ?? null) !== expected) wrong.push([path, matchedOutput?.itemPath ?? null, expected]);
        }
        process.stdout.write(JSON.stringify({ dynamic: routes.length, most, found, wrong: wrong.slice(0, 5) }));
    })();
`;

const answer = (() => {
    const run = spawnSync(process.execPath, ['-e', LOOK_UP], { cwd: REPO_ROOT, input: JSON.stringify(pages), encoding: 'utf8' });
    if (run.status !== 0) throw new Error(run.stderr);
    return JSON.parse(run.stdout) as { dynamic: number; most: number; found: number; wrong: unknown[] };
})();

it('tries a handful of patterns for an address, not each of the product’s routes', () => {
    expect(answer.dynamic).toBeGreaterThan(1_500);
    expect(answer.most).toBeLessThan(20);
});

it('finds what trying each of them in turn finds, also at the edges', () => {
    expect(answer.found).toBeGreaterThan(4_000);
    expect(answer.wrong).toEqual([]);
});
