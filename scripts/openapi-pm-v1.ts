/**
 * The PM public API v1's OpenAPI 3.1 document (Islestone module A37b;
 * Islestone's `scripts/openapi-v1.ts`, same licensor; its owner decision 644):
 * built from `V1_ROUTES` and the response components with Zod's
 * `z.toJSONSchema`, written to `public/openapi-pm-v1.json`, served at
 * `/openapi-pm-v1.json` beside the Platform's `/openapi.json`.
 *
 *   npm run openapi:pm            # write the document
 *   npm run openapi:pm -- --check # exit 1 when the committed file differs
 *
 * One builder for the CLI and the test (`tests/unit/pm/api-v1-openapi.test.ts`),
 * so the two never drift. No timestamp, no environment, no random id;
 * components sorted by name, paths in the table's order: two runs without a
 * code change give the same bytes.
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { z } from 'zod';

import { API_VERSION, API_VERSION_HEADER } from '@/lib/api-version';
import { PM_API_KEY_SCOPES } from '@/lib/modules/pm/contract/api-keys';
import { V1_ROUTES, isIdempotent, type V1Route } from '@/lib/pm/api/v1/routes';
import { ErrorResponse, v1Schemas } from '@/lib/pm/api/v1/schemas';

export const OPENAPI_PM_V1_PATH = 'public/openapi-pm-v1.json';

type Json = null | boolean | number | string | Json[] | { [k: string]: Json };

const REF = (id: string) => `#/components/schemas/${id}`;

/** The component id a registered schema carries, if any. */
function idOf(schema: z.ZodType): string | undefined {
    return v1Schemas.get(schema)?.id;
}

/** Drop the keys `z.toJSONSchema` adds that an OpenAPI component does not take. */
function clean(node: Json): Json {
    if (Array.isArray(node)) return node.map(clean);
    if (node && typeof node === 'object') {
        const out: { [k: string]: Json } = {};
        for (const [k, v] of Object.entries(node)) {
            if (k === '$schema' || k === '$id') continue;
            out[k] = clean(v);
        }
        return out;
    }
    return node;
}

function components(): Record<string, Json> {
    const built = z.toJSONSchema(v1Schemas, { target: 'draft-2020-12', io: 'output', uri: REF, unrepresentable: 'any' }) as { schemas: Record<string, Json> };
    const out: Record<string, Json> = {};
    for (const id of Object.keys(built.schemas).sort()) out[id] = clean(built.schemas[id]!);
    return out;
}

function schemaOrRef(schema: z.ZodType): Json {
    const id = idOf(schema);
    if (id) return { $ref: REF(id) };
    return clean(z.toJSONSchema(schema, { target: 'draft-2020-12', io: 'input', unrepresentable: 'any' }) as Json);
}

function pathParams(path: string, route: V1Route): Json[] {
    return [...path.matchAll(/\{([^}]+)\}/g)].map((m) => ({
        name: m[1]!,
        in: 'path',
        required: true,
        schema: { type: 'string' },
        ...(route.idOrKey && m[1] === 'workItemId' ? { description: 'A work item\'s id, or its key such as ENG-12 (an old key is followed).' } : {}),
    }));
}

function queryParams(route: V1Route): Json[] {
    if (!route.query) return [];
    const shape = route.query.shape as Record<string, z.ZodType>;
    const params: Json[] = Object.keys(shape).map((name) => {
        const json = clean(z.toJSONSchema(shape[name]!, { target: 'draft-2020-12', io: 'input', unrepresentable: 'any' }) as Json);
        return { name, in: 'query', required: false, schema: json };
    });
    if (route.path === '/work-items') {
        params.push({
            name: 'cf.{fieldId}',
            in: 'query',
            required: false,
            description: 'A custom-field condition, `<op>[:<operand>]`, one parameter a field; parsed against the field\'s type.',
            schema: { type: 'string' },
        });
    }
    return params;
}

const ERROR_RESPONSES: Record<string, string> = {
    '400': 'The request is not valid.',
    '401': 'The API key is missing, not valid, expired or revoked.',
    '403': 'The key lacks the scope, or the role of the person who made it lacks the permission.',
    '404': 'Not found, or not visible to the key.',
    '429': 'Too many requests; `Retry-After` says when to try again.',
};

/** What a write may also answer. */
const WRITE_ERROR_RESPONSES: Record<string, string> = {
    '409': 'A conflict: `VERSION_CONFLICT` (the version in `If-Match` is not the current one), `IDEMPOTENCY_KEY_IN_USE`, or a rule of the write (its `details.reason`).',
    '413': 'The request body is larger than 1,000,000 bytes.',
    '422': '`IDEMPOTENCY_KEY_REUSED`: the `Idempotency-Key` was used in the last 24 hours for a different request.',
    '428': 'A title or description change names no version in `If-Match`.',
};

function headerParams(route: V1Route): Json[] {
    const out: Json[] = [];
    if (route.ifMatch) {
        out.push({
            name: 'If-Match',
            in: 'header',
            required: false,
            description:
                route.ifMatch === 'per-field'
                    ? 'The version you edited (the `version` field, or the `ETag` of your read). Required when the change names `title` or `description`; a stale one is 409 `VERSION_CONFLICT`.'
                    : 'The version you edited (the `version` field, or the `ETag` of your read). Optional; a stale one is 409 `VERSION_CONFLICT`.',
            schema: { type: 'string' },
        });
    }
    if (isIdempotent(route)) {
        out.push({
            name: 'Idempotency-Key',
            in: 'header',
            required: false,
            description:
                'Kept 24 hours for the API key: the same key with the same request replays the first success (`Idempotent-Replayed: true`); with a different request it is 422 `IDEMPOTENCY_KEY_REUSED`; while the first is still running, 409 `IDEMPOTENCY_KEY_IN_USE`. An error answer frees the key. 1 to 255 visible ASCII characters, such as a UUID.',
            schema: { type: 'string', minLength: 1, maxLength: 255 },
        });
    }
    return out;
}

function operation(route: V1Route): Json {
    const ok = String(route.status ?? 200);
    const responses: { [k: string]: Json } = {
        [ok]: { description: ok === '201' ? 'Created' : 'OK', content: { 'application/json': { schema: schemaOrRef(route.response) } } },
    };
    const errors = route.method === 'GET' ? ERROR_RESPONSES : { ...ERROR_RESPONSES, ...WRITE_ERROR_RESPONSES };
    for (const [code, description] of Object.entries(errors).sort(([a], [b]) => a.localeCompare(b))) {
        if (code === '404' && !route.path.includes('{')) continue;
        if (code === '422' && !isIdempotent(route)) continue;
        if (code === '428' && route.ifMatch !== 'per-field') continue;
        responses[code] = { description, content: { 'application/json': { schema: { $ref: REF(idOf(ErrorResponse)!) } } } };
    }
    return {
        operationId: route.operationId,
        summary: route.summary,
        tags: [route.tag],
        ...(route.scope === 'any'
            ? { description: 'Any live API key.' }
            : { description: `Scope: \`${route.scope}\`.` }),
        security: [{ apiKey: [] }],
        'x-islestone-scope': route.scope,
        parameters: [...pathParams(route.path, route), ...queryParams(route), ...headerParams(route)],
        ...(route.request ? { requestBody: { required: true, content: { 'application/json': { schema: schemaOrRef(route.request) } } } } : {}),
        responses,
    };
}

/** The document, as an object. */
export function buildOpenApiPmV1(): Json {
    const paths: { [k: string]: { [method: string]: Json } } = {};
    for (const route of V1_ROUTES) {
        paths[route.path] ??= {};
        paths[route.path]![route.method.toLowerCase()] = operation(route);
    }
    return {
        openapi: '3.1.0',
        info: {
            title: 'Islestone API',
            version: '1',
            description: [
                'The public API of the Islestone module, version 1. Reached only with an API key of the workspace in the path (`Authorization: Bearer iflk_…`).',
                `Every response carries \`${API_VERSION_HEADER}: ${API_VERSION}\`, the date of the error contract.`,
                'v1 changes only additively. See docs/api-consumer-guide.md.',
            ].join(' '),
        },
        servers: [{ url: '/api/t/{tenantSlug}/pm/v1', variables: { tenantSlug: { default: 'workspace', description: 'The workspace\'s address, as in its pages.' } } }],
        security: [{ apiKey: [] }],
        tags: [{ name: 'Workspace' }, { name: 'Projects' }, { name: 'Teams' }, { name: 'Work items' }],
        paths,
        components: {
            securitySchemes: {
                apiKey: {
                    type: 'http',
                    scheme: 'bearer',
                    description: `An API key made in Admin → API keys with one of these scopes: ${PM_API_KEY_SCOPES.map((s) => `\`${s}\``).join(', ')}.`,
                },
            },
            schemas: components(),
        },
    };
}

/** The document as the committed file's bytes. */
export function renderOpenApiPmV1(): string {
    return `${JSON.stringify(buildOpenApiPmV1(), null, 2)}\n`;
}

function main(): void {
    const file = resolve(process.cwd(), OPENAPI_PM_V1_PATH);
    const fresh = renderOpenApiPmV1();
    if (process.argv.includes('--check')) {
        let committed = '';
        try {
            committed = readFileSync(file, 'utf8');
        } catch {
            // missing: differs
        }
        if (committed !== fresh) {
            process.stderr.write(`${OPENAPI_PM_V1_PATH} differs from a fresh build. Run npm run openapi:pm and commit it.\n`);
            process.exit(1);
        }
        process.stdout.write(`${OPENAPI_PM_V1_PATH} matches a fresh build.\n`);
        return;
    }
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, fresh);
    process.stdout.write(`wrote ${OPENAPI_PM_V1_PATH}\n`);
}

if (process.argv[1] && /openapi-pm-v1\.ts$/.test(process.argv[1])) main();
