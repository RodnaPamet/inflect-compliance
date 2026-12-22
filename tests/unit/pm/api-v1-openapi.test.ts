/**
 * The PM public API's OpenAPI document (Islestone module A37b; Islestone's
 * `tests/unit/openapi-v1.test.ts`, same licensor; its owner decision 644):
 * the committed file is what the code builds, it holds every row of
 * `V1_ROUTES` with its scope, and it tells no reader of the code behind it.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

import { isIdempotent, V1_ROUTES } from '@/lib/pm/api/v1/routes';

import { OPENAPI_PM_V1_PATH, renderOpenApiPmV1 } from '../../../scripts/openapi-pm-v1';

type Operation = { operationId: string; parameters?: { name?: string; $ref?: string }[]; responses: Record<string, unknown>; description?: string };
const committed = fs.readFileSync(path.join(process.cwd(), OPENAPI_PM_V1_PATH), 'utf8');
const doc = JSON.parse(committed) as { paths: Record<string, Record<string, Operation>>; components: { schemas: Record<string, unknown> } };
const operationOf = (r: (typeof V1_ROUTES)[number]): Operation | undefined => doc.paths[r.path]?.[r.method.toLowerCase()];

describe('public/openapi-pm-v1.json', () => {
    it('is what the code builds (npm run openapi:pm writes it)', () => {
        expect(renderOpenApiPmV1()).toBe(committed);
    });

    it('holds every route, and nothing else', () => {
        expect(V1_ROUTES.filter((r) => operationOf(r)?.operationId !== r.operationId).map((r) => r.operationId)).toEqual([]);
        expect(Object.values(doc.paths).reduce((n, p) => n + Object.keys(p).filter((k) => k !== 'parameters').length, 0)).toBe(V1_ROUTES.length);
    });

    it('names Idempotency-Key on every POST and on nothing else', () => {
        const takes = (r: (typeof V1_ROUTES)[number]) => JSON.stringify(operationOf(r)?.parameters ?? []).includes('Idempotency-Key');
        expect(V1_ROUTES.filter((r) => takes(r) !== isIdempotent(r)).map((r) => r.operationId)).toEqual([]);
    });

    it('resolves every reference it makes', () => {
        const names = [...committed.matchAll(/"#\/components\/schemas\/([^"]+)"/g)].map((m) => m[1]!);
        expect(names.length).toBeGreaterThan(50);
        expect([...new Set(names)].filter((n) => !(n in doc.components.schemas))).toEqual([]);
    });

    it('tells of the API, not of the code behind it', () => {
        expect(['A37', 'Prisma', 'tenantId', 'assertPm', 'owner decision', 'sub-phase', 'src/'].filter((word) => committed.includes(word))).toEqual([]);
    });
});
