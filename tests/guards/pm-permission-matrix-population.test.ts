/**
 * Every route of the PM module has a row in the permission matrix, and every
 * row a route (Islestone module HB; Islestone's
 * `tests/guards/permission-matrix-population.test.ts`, same licensor).
 *
 * `tests/integration/pm-permission-matrix.test.ts` drives each row as eight
 * people and a key. It proves nothing about a route it does not name, so this
 * walks the route files: a new route, or a method added to one, fails here
 * until somebody has written down who may call it.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

import { HOLDERS, MATRIX } from '../helpers/pm-permission-table';

const ROOT = path.join(process.cwd(), 'src/app/api/t/[tenantSlug]/pm');
const METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'];

function methodsOf(source: string): string[] {
    return METHODS.filter((m) => [`export const ${m} `, `export const ${m}:`, `export async function ${m}(`, `export function ${m}(`].some((opening) => source.includes(opening)));
}

const onDisk = fs
    .readdirSync(ROOT, { recursive: true, encoding: 'utf8' })
    .filter((f) => path.basename(f) === 'route.ts')
    .flatMap((f) => methodsOf(fs.readFileSync(path.join(ROOT, f), 'utf8')).map((m) => `${m} ${path.dirname(f).split(path.sep).join('/')}`));
const inTable = MATRIX.map((r) => `${r.method} ${r.route}`);

describe('the PM permission matrix names every route', () => {
    it('reads the route files (guards the walk itself)', () => {
        expect(onDisk.length).toBeGreaterThan(400);
        expect(methodsOf('export const GET = 1;\nexport async function POST(')).toEqual(['GET', 'POST']);
        expect(methodsOf('// export GET\nconst PUT = 1;')).toEqual([]);
    });

    it('has a row for every method of every route: write down who may call it', () => {
        expect(onDisk.filter((r) => !inTable.includes(r))).toEqual([]);
    });

    it('has no row for a route that is gone, and none twice', () => {
        expect(inTable.filter((r) => !onDisk.includes(r))).toEqual([]);
        expect(inTable.filter((r, i) => inTable.indexOf(r) !== i)).toEqual([]);
    });

    it('says who holds each key it names', () => {
        expect(MATRIX.filter((r) => HOLDERS[r.key] === undefined).map((r) => r.key)).toEqual([]);
        expect(Object.keys(HOLDERS).filter((key) => !MATRIX.some((r) => r.key === key))).toEqual([]);
    });
});
