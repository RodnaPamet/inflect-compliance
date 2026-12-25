/**
 * The PM public API's one route table against its files (Islestone module A37b;
 * Islestone's `tests/unit/api-v1-routes.test.ts`, same licensor; its owner
 * decision 644, and the module map's decisions 823 and 824).
 *
 * Every file under `pm/v1` is walked: each method it answers is a row of
 * `V1_ROUTES`, and names literally the scope and the module key the row names,
 * through the one door and with the shared address-keyed budget off (the door
 * has its own, per key). So a route added without a row, or with a weaker
 * scope than its row, fails here, and the matrix
 * (`tests/integration/pm-api-v1.test.ts`) drives every row.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

import { PM_API_KEY_SCOPE_KEYS } from '@/lib/modules/pm/contract/api-keys';
import { PM_MANIFEST } from '@/lib/modules/pm/manifest';
import { PM_V1_ROUTE_ROOT, routeFileOf, V1_ROUTES } from '@/lib/pm/api/v1/routes';

const DOOR = /export const (GET|POST|PATCH|PUT|DELETE|HEAD|OPTIONS) = withApiErrorHandling\(\s*requirePermission(?:<[^>]*>)?\(\s*'([\w.]+)',\s*withPmApiKey(?:<[^>]*>)?\('([\w:]+)',/g;

const files = fs.readdirSync(path.join(process.cwd(), PM_V1_ROUTE_ROOT), { recursive: true, encoding: 'utf8' })
    .filter((f) => path.basename(f) === 'route.ts')
    .map((f) => {
        const file = `${PM_V1_ROUTE_ROOT}/${f.split(path.sep).join('/')}`;
        const source = fs.readFileSync(path.join(process.cwd(), file), 'utf8');
        return { file, source, exported: [...source.matchAll(/^export (?:const|async function|function) (\w+)/gm)].map((m) => m[1]!) };
    });

describe('the PM public API’s route table', () => {
    it('is its files: every method through the door, with the row’s scope and module key', () => {
        const inFiles = files.flatMap((f) => [...f.source.matchAll(DOOR)].map((m) => `${f.file} ${m[1]} ${m[2]} ${m[3]}`));
        const inTable = V1_ROUTES.map((r) => `${routeFileOf(r.path)} ${r.method} ${r.permission} ${r.scope}`);
        expect(inFiles.sort()).toEqual(inTable.sort());
        expect(inFiles.length).toBeGreaterThan(30);
        // Nothing else is exported, so no method goes round the door.
        expect(files.reduce((n, f) => n + f.exported.length, 0)).toBe(inFiles.length);
    });

    it('takes no route with the address-keyed budget on', () => {
        expect(files.filter((f) => f.source.split('{ rateLimit: false }').length - 1 !== f.exported.length).map((f) => f.file)).toEqual([]);
    });

    it('asks a key its scope gives, so no row refuses the very scope it names', () => {
        const without = V1_ROUTES.filter((r) => {
            const [domain, action] = r.permission.split('.') as [keyof (typeof PM_API_KEY_SCOPE_KEYS)['pm:read'], string];
            // The workspace route takes any scope, so it is held to the narrowest.
            const keys = PM_API_KEY_SCOPE_KEYS[r.scope === 'any' ? 'pm_work_items:read' : r.scope];
            return !((keys[domain] ?? []) as readonly string[]).includes(action);
        });
        expect(without.map((r) => `${r.operationId}: ${r.scope} lacks ${r.permission}`)).toEqual([]);
    });

    it('is in the module’s manifest, and names each operation once', () => {
        const paths = files.map((f) => f.file.slice('src/app/api/t/[tenantSlug]/'.length, -'/route.ts'.length));
        expect(paths.filter((p) => !(PM_MANIFEST.apis as readonly string[]).includes(p))).toEqual([]);
        expect(new Set(V1_ROUTES.map((r) => r.operationId)).size).toBe(V1_ROUTES.length);
    });
});
