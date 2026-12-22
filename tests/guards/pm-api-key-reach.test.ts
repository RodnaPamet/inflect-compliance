/**
 * An API key reaches the PM module at its public API and nowhere else
 * (Islestone module A37a; the module map's decisions 823 and 824; Islestone's
 * decision 641 and rule 3 of its ADR 0020, same licensor).
 *
 * Walked over the route files, never over a list: every path of the module that
 * is not under `pm/v1` refuses every key, whatever its scopes, on every method
 * its route answers. So a new list, export, search, live stream or page of a
 * person's own things refuses a key the day it is added, and what a key limited
 * to some projects can read is what the public API answers.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

import { VALID_SCOPES } from '@/lib/auth/api-key-auth';
import { apiKeyPathRefusal } from '@/lib/auth/api-key-path-scope';
import { PM_API_KEY_SCOPES, PM_KEY_API_ROOT } from '@/lib/modules/pm/contract/api-keys';

const API = path.join(process.cwd(), 'src/app/api/t/[tenantSlug]');
const EVERY_SCOPE = [...VALID_SCOPES];

interface RouteFile {
    /** Under `/api/t/<slug>/`, its parameters filled in. */
    readonly at: string;
    readonly source: string;
    readonly methods: readonly string[];
}

function routeFiles(dir: string): RouteFile[] {
    return fs.readdirSync(dir, { recursive: true, encoding: 'utf8' })
        .filter((f) => path.basename(f) === 'route.ts')
        .map((f) => {
            const source = fs.readFileSync(path.join(dir, f), 'utf8');
            const methods = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'].filter(
                (m) => source.includes(`export const ${m} `) || source.includes(`export async function ${m}(`) || source.includes(`export function ${m}(`),
            );
            const at = path.relative(API, path.join(dir, path.dirname(f))).split(path.sep)
                .filter((s) => !s.startsWith('('))
                .map((s) => (s.startsWith('[') ? 'x1' : s)).join('/');
            return { at, source, methods };
        });
}

const pmRoutes = routeFiles(path.join(API, 'pm'));
const isPublicApi = (at: string): boolean => at === PM_KEY_API_ROOT || at.startsWith(`${PM_KEY_API_ROOT}/`);
const internal = pmRoutes.filter((r) => !isPublicApi(r.at));
const refusalOf = (scopes: readonly string[], method: string, at: string) => apiKeyPathRefusal(scopes, method, `/api/t/acme/${at}`)?.reason ?? null;

describe("an API key's reach in the PM module", () => {
    it('reads the routes, and the methods of each (guards the walk itself)', () => {
        expect(internal.length).toBeGreaterThan(100);
        expect(pmRoutes.filter((r) => r.methods.length === 0).map((r) => r.at)).toEqual([]);
    });

    it('is refused at every route outside the public API, on every method, by every key', () => {
        const open = internal.flatMap((r) =>
            r.methods.flatMap((m) =>
                [EVERY_SCOPE, ['*'], [...PM_API_KEY_SCOPES]].filter((scopes) => refusalOf(scopes, m, r.at) !== 'module_public_api_only').map((scopes) => `${m} ${r.at} ${scopes.length}`),
            ),
        );
        expect(open).toEqual([]);
    });

    it('needs one of the module’s own scopes at the public API, and a write scope to write', () => {
        const at = `${PM_KEY_API_ROOT}/work-items`;
        expect(refusalOf(['*'], 'GET', at)).toBe('no_scope_on_resource');
        expect(refusalOf(VALID_SCOPES.filter((s) => !(PM_API_KEY_SCOPES as readonly string[]).includes(s)), 'GET', at)).toBe('no_scope_on_resource');
        expect(refusalOf(['pm:read', 'pm_work_items:read'], 'POST', at)).toBe('read_only_scope');
        expect(PM_API_KEY_SCOPES.filter((s) => refusalOf([s], 'GET', at) !== null)).toEqual([]);
    });
});
