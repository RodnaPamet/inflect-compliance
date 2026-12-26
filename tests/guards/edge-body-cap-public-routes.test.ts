/**
 * The edge holds the API routes that need no sign-in to a small request body,
 * and no route that takes a file is among them.
 *
 * Caddy carries two limits (`deploy/caddy/Caddyfile`, `(app_site)`): one for
 * every request, sized for the largest upload, and a smaller one for the public
 * API paths a matcher lists. The list is written by hand, so this file reads it
 * against the routes on disk: a public route left off it keeps the upload-sized
 * limit, and a route that takes a file must never be on it.
 */
import * as fs from 'fs';
import * as path from 'path';

import { isPublicPath, MACHINE_CALLER_PREFIXES } from '@/lib/auth/guard';
import { repoRelativeFiles } from '../helpers/repo-files';

const REPO_ROOT = path.resolve(__dirname, '../..');
const MATCHER = '@publicApi';

/**
 * Public routes the small limit leaves alone, each with its reason. A public
 * route that takes a file belongs here, never under a listed path.
 */
const NOT_LISTED: Record<string, string> = {
    '/api/staging/seed': 'refused outside a staging deployment, and reads no body',
};

/** Listed routes that read a form, and why the form carries no file. */
const FORM_WITHOUT_A_FILE: Record<string, string> = {
    '/api/auth/sso/saml/callback': "an identity provider posts its answer as a form field",
};

interface Route {
    /** The URL path, with each dynamic segment as `x`. */
    path: string;
    takesBody: boolean;
    readsForm: boolean;
}

const BODY_METHOD = '(?:POST|PUT|PATCH)';

function apiRoutes(): Route[] {
    return repoRelativeFiles()
        .filter((f) => /^src\/app\/api\/.*\/route\.tsx?$/.test(f))
        .map((f) => {
            const src = fs.readFileSync(path.join(REPO_ROOT, f), 'utf-8');
            return {
                path: `/${f.replace(/^src\/app\//, '').replace(/\/route\.tsx?$/, '')}`
                    .replace(/\[[^\]]+\]/g, 'x'),
                takesBody:
                    new RegExp(`^export (?:async function|function|const) ${BODY_METHOD}\\b`, 'm').test(src) ||
                    new RegExp(`^export \\{[^}]*\\b${BODY_METHOD}\\b[^}]*\\}`, 'm').test(src),
                readsForm: /\.formData\(|\breadUploadForm\(|\bwithValidatedForm\(/.test(src),
            };
        });
}

const isMachinePath = (p: string): boolean =>
    MACHINE_CALLER_PREFIXES.some((prefix) => p === prefix || p.startsWith(`${prefix}/`));

/** The body limits `(app_site)` sets, by matcher name (`''` is every request). */
function edgeLimits(): { paths: string[]; limits: Map<string, string> } {
    const lines = fs
        .readFileSync(path.join(REPO_ROOT, 'deploy/caddy/Caddyfile'), 'utf-8')
        .split('\n')
        .filter((l) => !/^\s*#/.test(l));
    const start = lines.indexOf('(app_site) {');
    const site = lines.slice(start + 1, lines.indexOf('}', start));

    const paths: string[] = [];
    const limits = new Map<string, string>();
    for (let i = 0; i < site.length; i++) {
        const words = site[i].trim().split(/\s+/);
        if (words[0] === MATCHER && words[1] === 'path') {
            paths.push(...words.slice(2));
        } else if (words[0] === 'request_body') {
            const max = site[i + 1].trim().split(/\s+/);
            if (max[0] === 'max_size') limits.set(words[1] === '{' ? '' : words[1], max[1]);
        }
    }
    return { paths, limits };
}

/** Caddy's `path` matcher, for the two shapes the list uses. */
function matches(pattern: string, p: string): boolean {
    if (pattern.indexOf('*') === pattern.length - 1) return p.startsWith(pattern.slice(0, -1));
    const want = pattern.split('/');
    const have = p.split('/');
    return want.length === have.length && want.every((segment, i) => segment === '*' || segment === have[i]);
}

const megabytes = (size: string | undefined): number => {
    const m = /^(\d+)MB$/.exec(size ?? '');
    return m ? Number(m[1]) : NaN;
};

describe('the edge body limit on public API routes', () => {
    const routes = apiRoutes();
    const { paths, limits } = edgeLimits();
    const listed = (r: Route) => paths.some((p) => matches(p, r.path));

    it('reads the list and the routes it is about', () => {
        expect(paths.length).toBeGreaterThan(5);
        // An upload route, and a public route for each pattern shape: a reader
        // that found none of them would pass vacuously.
        expect(routes.filter((r) => r.readsForm).map((r) => r.path)).toContain('/api/t/x/evidence/uploads');
        expect(routes.filter(listed).map((r) => r.path)).toEqual(
            expect.arrayContaining(['/api/auth/register', '/api/t/x/devices/report']),
        );
        expect(matches('/api/t/*/devices/report', '/api/t/x/evidence/uploads')).toBe(false);
        expect(matches('/api/t/*', '/api/t/x/evidence/uploads')).toBe(true);
    });

    it('is smaller than the limit every request has', () => {
        expect(megabytes(limits.get(MATCHER))).toBeLessThan(megabytes(limits.get('')));
    });

    it('covers every route that answers a visitor who is not signed in and reads a body', () => {
        const open = routes.filter((r) => r.takesBody && isPublicPath(r.path) && !isMachinePath(r.path));
        expect(open.length).toBeGreaterThan(5);
        expect(open.filter((r) => !listed(r) && !(r.path in NOT_LISTED)).map((r) => r.path)).toEqual([]);
    });

    it('covers no route that takes a file', () => {
        expect(
            routes.filter((r) => listed(r) && r.readsForm && !(r.path in FORM_WITHOUT_A_FILE)).map((r) => r.path),
        ).toEqual([]);
    });

    it('lists no path without a route that reads a body, and excuses none that is gone', () => {
        const bodies = routes.filter((r) => r.takesBody);
        expect(paths.filter((p) => !bodies.some((r) => matches(p, r.path)))).toEqual([]);
        const known = new Set(bodies.map((r) => r.path));
        expect([...Object.keys(NOT_LISTED), ...Object.keys(FORM_WITHOUT_A_FILE)].filter((p) => !known.has(p))).toEqual([]);
    });
});
