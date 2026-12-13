/**
 * CRM's CSV import (Inflect Business P03.3): the ROUTES. The usecases' own
 * gates, plans and records are proved against the database in
 * `tests/integration/crm-import.test.ts`; this file proves what only the
 * route decides:
 *
 *   • each handler asks `crm.import` before the usecase runs, so a caller
 *     without it gets a 403 (and the hash-chained AUTHZ_DENIED row
 *     `requirePermission` writes), never the usecase's answer;
 *   • every JSON body is strict: a body naming a workspace or a creator is a
 *     400 and reaches no usecase;
 *   • staging takes one file and the known text fields of a multipart form,
 *     each once, refuses anything else and an oversized upload before the
 *     usecase, and answers 200 for a replay, 201 for a new import;
 *   • the rejects export is a CSV download.
 */

import { strictMock } from '../../helpers/strict-mock';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const getTenantCtxMock = jest.fn<any, [unknown, unknown]>();
jest.mock('@/app-layer/context', () => ({
    getTenantCtx: (params: unknown, req: unknown) => getTenantCtxMock(params, req),
}));
jest.mock('@/lib/audit', () =>
    strictMock('@/lib/audit', jest.requireActual('@/lib/audit'), {
        appendAuditEntryOrQueue: jest.fn(async () => ({ recorded: 'chain' as const, auditId: 'audit-x' })),
        appendAuditEntry: jest.fn(async () => ({ id: 'audit-x', entryHash: 'hash-x', previousHash: null })),
    }),
);

const calls: { name: string; args: unknown[] }[] = [];
function stub(name: string, result: unknown = { ok: true }) {
    return jest.fn(async (...args: unknown[]) => {
        calls.push({ name, args });
        return typeof result === 'function' ? (result as (...a: unknown[]) => unknown)(...args) : result;
    });
}
jest.mock('@/app-layer/usecases/crm/imports', () => ({
    listCrmImports: stub('listCrmImports', { items: [], nextCursor: null }),
    stageCrmImport: stub('stageCrmImport', (_ctx: unknown, input: { importKey: string }) => ({
        batch: { id: 'imp-1' },
        replayed: input.importKey === 'seen-before-key',
        encodingCertain: true,
    })),
    getCrmImport: stub('getCrmImport'),
    mapCrmImport: stub('mapCrmImport'),
    listCrmImportRows: stub('listCrmImportRows', { items: [], nextCursor: null }),
    decideCrmImportRow: stub('decideCrmImportRow'),
    pauseCrmImport: stub('pauseCrmImport'),
    resumeCrmImport: stub('resumeCrmImport'),
    exportCrmImportRejects: stub('exportCrmImportRejects', { filename: 'import-crm-rejects.csv', csv: "line,name\n2,'=1+1", rows: 1 }),
}));
jest.mock('@/app-layer/usecases/crm/import-commit', () => ({
    commitCrmImport: stub('commitCrmImport'),
    reverseCrmImport: stub('reverseCrmImport'),
    listCrmImportKeptRecords: stub('listCrmImportKeptRecords', []),
}));

import { NextRequest } from 'next/server';
import { getPermissionsForRole } from '@/lib/permissions';
import { CRM_IMPORT_LIMITS } from '@/lib/crm/import-file';
import * as imports from '@/app/api/t/[tenantSlug]/crm/imports/route';
import * as one from '@/app/api/t/[tenantSlug]/crm/imports/[importId]/route';
import * as mapping from '@/app/api/t/[tenantSlug]/crm/imports/[importId]/mapping/route';
import * as rows from '@/app/api/t/[tenantSlug]/crm/imports/[importId]/rows/route';
import * as decision from '@/app/api/t/[tenantSlug]/crm/imports/[importId]/rows/[rowId]/decision/route';
import * as commit from '@/app/api/t/[tenantSlug]/crm/imports/[importId]/commit/route';
import * as status from '@/app/api/t/[tenantSlug]/crm/imports/[importId]/status/route';
import * as reversal from '@/app/api/t/[tenantSlug]/crm/imports/[importId]/reversal/route';
import * as rejects from '@/app/api/t/[tenantSlug]/crm/imports/[importId]/rejects/route';
import * as kept from '@/app/api/t/[tenantSlug]/crm/imports/[importId]/kept/route';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Handler = (req: NextRequest, args: { params: Promise<any> }) => Promise<Response>;

function ctx(withImport: boolean) {
    const base = getPermissionsForRole('OWNER');
    return {
        requestId: 'req-1',
        userId: 'user-1',
        tenantId: 'tenant-A',
        tenantSlug: 'acme',
        role: 'OWNER',
        permissions: { canRead: true, canWrite: true, canAdmin: true, canAudit: true, canExport: true },
        appPermissions: { ...base, crm: { ...base.crm, import: withImport } },
        heldModules: ['CRM'],
    };
}

const P = { tenantSlug: 'acme', importId: 'imp-1', rowId: 'row-1' };

interface Case {
    name: string;
    handler: Handler;
    method: 'GET' | 'POST' | 'PUT';
    usecase: string;
    body?: Record<string, unknown>;
    query?: string;
}

const CASES: Case[] = [
    { name: 'imports GET', handler: imports.GET, method: 'GET', usecase: 'listCrmImports', query: '?limit=20' },
    { name: 'import GET', handler: one.GET, method: 'GET', usecase: 'getCrmImport' },
    {
        name: 'mapping PUT',
        handler: mapping.PUT,
        method: 'PUT',
        usecase: 'mapCrmImport',
        body: { expectedVersion: 1, mapping: { name: 0, emailAddress: 2 }, defaultJurisdiction: 'BG' },
    },
    { name: 'rows GET', handler: rows.GET, method: 'GET', usecase: 'listCrmImportRows', query: '?status=NEEDS_REVIEW&cursor=12' },
    { name: 'decision PUT', handler: decision.PUT, method: 'PUT', usecase: 'decideCrmImportRow', body: { decision: 'SAME_AS_LINE', lineNumber: 3 } },
    { name: 'commit POST', handler: commit.POST, method: 'POST', usecase: 'commitCrmImport', body: {} },
    { name: 'status POST', handler: status.POST, method: 'POST', usecase: 'pauseCrmImport', body: { action: 'PAUSE', expectedVersion: 4 } },
    { name: 'reversal POST', handler: reversal.POST, method: 'POST', usecase: 'reverseCrmImport', body: { expectedVersion: 5 } },
    { name: 'rejects GET', handler: rejects.GET, method: 'GET', usecase: 'exportCrmImportRejects' },
    { name: 'kept GET', handler: kept.GET, method: 'GET', usecase: 'listCrmImportKeptRecords', query: '?limit=50' },
];

function call(c: Case, body: Record<string, unknown> | undefined = c.body) {
    const req = new NextRequest(`http://localhost/api/t/acme/crm/imports/x${c.query ?? ''}`, {
        method: c.method,
        ...(body !== undefined ? { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } } : {}),
    });
    return c.handler(req, { params: Promise.resolve(P) });
}

const FIELDS = { kind: 'PEOPLE', importKey: 'crm-import-2026-12-13', sourceCode: 'trade-fair' };

function stageRequest(parts: { fields?: Record<string, string>; files?: { name: string; bytes: Uint8Array }[]; length?: number }) {
    const form = new FormData();
    for (const [k, v] of Object.entries(parts.fields ?? FIELDS)) form.append(k, v);
    for (const f of parts.files ?? [{ name: 'file', bytes: new TextEncoder().encode('name,email\nIvan,ivan@example.test\n') }]) {
        form.append(f.name, new Blob([new Uint8Array(f.bytes)], { type: 'text/csv' }), 'people.csv');
    }
    const req = new NextRequest('http://localhost/api/t/acme/crm/imports', { method: 'POST', body: form });
    if (parts.length !== undefined) {
        // A declared length the route refuses before reading the body.
        Object.defineProperty(req, 'headers', { value: new Headers({ ...Object.fromEntries(req.headers), 'content-length': String(parts.length) }) });
    }
    return imports.POST(req, { params: Promise.resolve({ tenantSlug: 'acme' }) });
}

beforeEach(() => {
    calls.length = 0;
    getTenantCtxMock.mockReset();
});

describe('CRM import routes', () => {
    it('covers every import route handler', () => {
        const exported = [imports, one, mapping, rows, decision, commit, status, reversal, rejects, kept]
            .flatMap((m) => Object.values(m).filter((v) => typeof v === 'function'));
        expect(new Set([...CASES.map((c) => c.handler), imports.POST])).toEqual(new Set(exported));
    });

    it.each(CASES.map((c) => [c.name, c] as const))('%s refuses a caller without crm.import, before the usecase', async (_n, c) => {
        getTenantCtxMock.mockResolvedValue(ctx(false));
        expect((await call(c)).status).toBe(403);
        expect(calls).toEqual([]);
    });

    it.each(CASES.map((c) => [c.name, c] as const))('%s reaches its usecase with crm.import', async (_n, c) => {
        getTenantCtxMock.mockResolvedValue(ctx(true));
        const res = await call(c);
        expect(res.status).toBeLessThan(300);
        expect(calls.map((x) => x.name)).toEqual([c.usecase]);
        expect(calls[0].args[0]).toMatchObject({ tenantId: 'tenant-A', userId: 'user-1' });
        if (c.handler !== imports.GET) expect(calls[0].args[1]).toBe('imp-1');
    });

    it.each(CASES.filter((c) => c.body).map((c) => [c.name, c] as const))(
        '%s refuses a body naming a workspace or a creator',
        async (_n, c) => {
            getTenantCtxMock.mockResolvedValue(ctx(true));
            for (const extra of [{ tenantId: 'tenant-B' }, { createdByUserId: 'someone' }, { status: 'COMMITTED' }]) {
                expect((await call(c, { ...c.body, ...extra })).status).toBe(400);
            }
            expect(calls).toEqual([]);
        },
    );

    it('passes ids and parsed queries through', async () => {
        getTenantCtxMock.mockResolvedValue(ctx(true));
        await call(CASES.find((c) => c.name === 'rows GET') as Case);
        expect(calls[0].args.slice(1)).toEqual(['imp-1', { status: 'NEEDS_REVIEW', cursor: 12 }]);
        calls.length = 0;
        await call(CASES.find((c) => c.name === 'decision PUT') as Case);
        expect(calls[0].args.slice(1)).toEqual(['imp-1', 'row-1', { decision: 'SAME_AS_LINE', lineNumber: 3 }]);
        calls.length = 0;
        await call(CASES.find((c) => c.name === 'status POST') as Case, { action: 'RESUME', expectedVersion: 4 });
        expect(calls.map((x) => x.name)).toEqual(['resumeCrmImport']);
        expect(calls[0].args[2]).toEqual({ expectedVersion: 4 });
    });

    it('refuses a decision that names no target, or a row status the import has not', async () => {
        getTenantCtxMock.mockResolvedValue(ctx(true));
        expect((await call(CASES.find((c) => c.name === 'decision PUT') as Case, { decision: 'MERGE' })).status).toBe(400);
        expect((await call({ ...(CASES.find((c) => c.name === 'rows GET') as Case), query: '?status=WON' })).status).toBe(400);
        expect(calls).toEqual([]);
    });

    it('serves the rejects as a CSV download', async () => {
        getTenantCtxMock.mockResolvedValue(ctx(true));
        const res = await call(CASES.find((c) => c.name === 'rejects GET') as Case);
        expect(res.headers.get('content-type')).toBe('text/csv; charset=utf-8');
        expect(res.headers.get('content-disposition')).toContain('import-crm-rejects.csv');
        expect(await res.text()).toContain("'=1+1");
    });

    describe('staging', () => {
        it('refuses a caller without crm.import, before reading the file', async () => {
            getTenantCtxMock.mockResolvedValue(ctx(false));
            expect((await stageRequest({})).status).toBe(403);
            expect(calls).toEqual([]);
        });

        it('stages the file with its fields; a new import answers 201, a replay 200', async () => {
            getTenantCtxMock.mockResolvedValue(ctx(true));
            const fresh = await stageRequest({});
            expect(fresh.status).toBe(201);
            expect(calls[0].name).toBe('stageCrmImport');
            const input = calls[0].args[1] as { bytes: Uint8Array } & Record<string, unknown>;
            expect(input).toMatchObject(FIELDS);
            expect(new TextDecoder().decode(input.bytes)).toBe('name,email\nIvan,ivan@example.test\n');
            const replay = await stageRequest({ fields: { ...FIELDS, importKey: 'seen-before-key' } });
            expect(replay.status).toBe(200);
        });

        it.each([
            ['a field naming a workspace', { fields: { ...FIELDS, tenantId: 'tenant-B' } }],
            ['a field naming a creator', { fields: { ...FIELDS, createdByUserId: 'someone' } }],
            ['no file', { files: [] }],
            ['two files', { files: [{ name: 'file', bytes: new Uint8Array([97]) }, { name: 'file', bytes: new Uint8Array([98]) }] }],
            ['a file under another name', { files: [{ name: 'upload', bytes: new Uint8Array([97]) }] }],
            ['an unknown kind', { fields: { ...FIELDS, kind: 'DEALS' } }],
            ['a file over the cap', { files: [{ name: 'file', bytes: new Uint8Array(CRM_IMPORT_LIMITS.maxBytes + 1).fill(97) }] }],
            ['a declared length over the cap', { length: CRM_IMPORT_LIMITS.maxBytes * 2 }],
        ])('refuses %s with a 400, before the usecase', async (_n, parts) => {
            getTenantCtxMock.mockResolvedValue(ctx(true));
            expect((await stageRequest(parts)).status).toBe(400);
            expect(calls).toEqual([]);
        });
    });
});
