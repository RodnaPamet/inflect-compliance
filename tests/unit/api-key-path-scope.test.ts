/**
 * An API key other than `*` reaches only the tenant REST paths its scopes name
 * (`src/lib/auth/api-key-path-scope.ts`, owner decision 2026-11-12: refuse
 * unmapped). Its coarse tier comes from ANY of its scopes, and much of the
 * REST surface is gated by that tier alone, so without this a `risks:write`
 * key wrote audits and every key read the evidence register.
 *
 * Runs the real `getTenantCtx` with a real key hash, as
 * `api-key-tenant-binding.test.ts` does. Each refusal writes one
 * `AUTHZ_DENIED` row.
 */
const mockPrisma = {
    tenantApiKey: { findUnique: jest.fn(), update: jest.fn() },
};
const mockAppendAuditEntry = jest.fn();

jest.mock('@/lib/prisma', () => ({ __esModule: true, default: mockPrisma, prisma: mockPrisma }));
jest.mock('@/lib/observability/context', () => ({ mergeRequestContext: jest.fn() }));
jest.mock('@/lib/auth', () => ({
    getSessionOrThrow: jest.fn(async () => {
        throw new Error('session path must not be reached for an API key');
    }),
}));
jest.mock('@/lib/audit', () =>
    strictMock('@/lib/audit', jest.requireActual('@/lib/audit'), {
        appendAuditEntry: (...args: unknown[]) => mockAppendAuditEntry(...args),
    }),
);

import * as fs from 'node:fs';
import * as path from 'node:path';
import { NextRequest } from 'next/server';
import { strictMock } from '../helpers/strict-mock';
import { getTenantCtx } from '@/app-layer/context';
import { generateApiKey, scopesToPermissions, VALID_SCOPES } from '@/lib/auth/api-key-auth';
import { API_KEY_PATH_RESOURCES, API_KEY_SUB_PATH_RESOURCES, apiKeyPathRefusal } from '@/lib/auth/api-key-path-scope';
import { moduleRoleLayers } from '@/lib/modules/role-layers';
import { repoRelativeFiles } from '../helpers/repo-files';
import { codeOf } from '../helpers/source-blocks';

const { plaintext, keyHash } = generateApiKey();

function withScopes(scopes: string[]) {
    mockPrisma.tenantApiKey.findUnique.mockImplementation(async ({ where }: { where: { keyHash: string } }) =>
        where.keyHash === keyHash
            ? {
                  id: 'key-1',
                  keyHash,
                  tenantId: 'tenant-acme',
                  createdById: 'user-1',
                  revokedAt: null,
                  expiresAt: null,
                  scopes,
                  tenant: { slug: 'acme' },
              }
            : null,
    );
}
const call = (method: string, pathname: string) =>
    getTenantCtx(
        { tenantSlug: 'acme' },
        new NextRequest(`http://localhost:3000${pathname}`, {
            method,
            headers: new Headers({ authorization: `Bearer ${plaintext}` }),
        }),
    );
function denials() {
    return mockAppendAuditEntry.mock.calls
        .map((c) => c[0] as { action: string; detailsJson: { gate: string; reason: string } })
        .filter((e) => e.action === 'AUTHZ_DENIED');
}

beforeEach(() => {
    jest.clearAllMocks();
    mockPrisma.tenantApiKey.update.mockResolvedValue({});
    mockAppendAuditEntry.mockResolvedValue({});
});

describe('a key reaches only the paths its scopes name', () => {
    it('a write scope on one register does not write another', async () => {
        withScopes(['risks:write']);
        await expect(call('POST', '/api/t/acme/audits')).rejects.toMatchObject({ status: 403 });
        expect(denials()).toEqual([
            expect.objectContaining({ detailsJson: expect.objectContaining({ gate: 'api_key_path_scope', reason: 'no_scope_on_resource' }) }),
        ]);
        await expect(call('PATCH', '/api/t/acme/risks/r-1/status')).resolves.toMatchObject({ apiKeyId: 'key-1' });
    });

    it('a read scope reads its register and writes nothing there', async () => {
        withScopes(['risks:read']);
        await expect(call('GET', '/api/t/acme/risks')).resolves.toMatchObject({ apiKeyId: 'key-1' });
        await expect(call('POST', '/api/t/acme/risks/r-1/fair')).rejects.toMatchObject({ status: 403 });
        expect(denials()[0].detailsJson.reason).toBe('read_only_scope');
    });

    it("a harness scanner's key posts its scans and reads no register", async () => {
        withScopes(['admin:harness_ingest', 'mcp:read']);
        await expect(call('POST', '/api/t/acme/admin/agents/harness-scans')).resolves.toMatchObject({ apiKeyId: 'key-1' });
        await expect(call('GET', '/api/t/acme/evidence')).rejects.toMatchObject({ status: 403 });
        await expect(call('GET', '/api/t/acme/audits/packs')).rejects.toMatchObject({ status: 403 });
    });

    it('an unmapped path is refused to every key but *', async () => {
        withScopes(['controls:*', 'risks:*', 'admin:write']);
        await expect(call('GET', '/api/t/acme/dashboard')).rejects.toMatchObject({ status: 403 });
        expect(denials()[0].detailsJson.reason).toBe('unmapped_path');
        withScopes(['*']);
        await expect(call('GET', '/api/t/acme/dashboard')).resolves.toMatchObject({ apiKeyId: 'key-1' });
    });

    it('an admin scope does not reach identity reconciliation, which has its own', async () => {
        withScopes(['admin:write']);
        await expect(call('POST', '/api/t/acme/admin/legacy-access/queue/decide')).rejects.toMatchObject({ status: 403 });
        withScopes(['identity_reconciliation:admin']);
        await expect(call('POST', '/api/t/acme/admin/legacy-access/queue/decide')).resolves.toBeTruthy();
    });
});

describe('the rule', () => {
    it.each([
        [['*'], 'POST', '/api/t/a/anything', null],
        [['evidence:read'], 'GET', '/api/t/a/evidence/e-1', null],
        [['evidence:read'], 'HEAD', '/api/t/a/files/f-1', null],
        [['evidence:write'], 'POST', '/api/t/a/evidence', null],
        [['evidence:read'], 'DELETE', '/api/t/a/evidence/e-1', 'read_only_scope'],
        [['vendors:*'], 'PUT', '/api/t/a/vendor-assessment-templates/t-1', null],
        [['tasks:write'], 'GET', '/api/t/a/risks', 'no_scope_on_resource'],
        [['tasks:write'], 'GET', '/api/t/a/search', 'unmapped_path'],
        [['tasks:write'], 'GET', '/api/findings', 'unmapped_path'],
        [['comments:write'], 'POST', '/api/t/a/comments', null],
        [['controls:read'], 'GET', '/api/t/a/comments', 'no_scope_on_resource'],
        // A role-layered module: its public API only, with one of its own scopes.
        [['*'], 'GET', '/api/t/a/pm/projects', 'module_public_api_only'],
        [['*', 'pm_work_items:write'], 'GET', '/api/t/a/pm/work-items', 'module_public_api_only'],
        [['pm_work_items:write'], 'POST', '/api/t/a/pm', 'module_public_api_only'],
        [['pm_work_items:write'], 'GET', '/api/t/a/pm/v10/work-items', 'module_public_api_only'],
        [['*', 'pm_work_items:write'], 'GET', '/api/t/a/%70m/work-items', 'module_public_api_only'],
        [['*', 'pm_work_items:write'], 'GET', '/api/t/a//pm//work-items', 'module_public_api_only'],
        [['*', 'pm_work_items:write'], 'GET', '/api/t/a/pm/v1%2Fwork-items', 'module_public_api_only'],
        [['*'], 'GET', '/api/t/a/pm/v1/work-items', 'no_scope_on_resource'],
        [['tasks:write'], 'GET', '/api/t/a/pm/v1/work-items', 'no_scope_on_resource'],
        [['pm:read'], 'GET', '/api/t/a/pm/v1/work-items', null],
        [['pm:read'], 'HEAD', '/api/t/a/pm/v1/', null],
        [['pm:read', 'pm_work_items:read'], 'POST', '/api/t/a/pm/v1/work-items', 'read_only_scope'],
        [['pm_comments:write'], 'POST', '/api/t/a/pm/v1/work-items/ENG-1/comments', null],
        [['pm_work_items:write'], 'GET', '/api/t/a/tasks', 'no_scope_on_resource'],
        // CRM's paths, its section of the admin console included.
        [['crm:read'], 'GET', '/api/t/a/crm/deals', null],
        [['crm:read'], 'POST', '/api/t/a/crm/deals', 'read_only_scope'],
        [['crm:write'], 'POST', '/api/t/a/crm/deals', null],
        [['crm:admin'], 'POST', '/api/t/a/admin/crm/products', null],
        [['admin:write'], 'POST', '/api/t/a/admin/crm/products', 'no_scope_on_resource'],
        [['crm:admin'], 'POST', '/api/t/a/admin/crmx', 'no_scope_on_resource'],
        // ERP's two resources do not open each other, and neither opens a person's pages.
        [['erp_accounting:read'], 'GET', '/api/t/a/erp/customers', null],
        [['erp_accounting:write'], 'POST', '/api/t/a/erp/inventory/receipts', 'no_scope_on_resource'],
        [['erp_inventory:write'], 'POST', '/api/t/a/erp/inventory/receipts', null],
        [['erp_inventory:read'], 'GET', '/api/t/a/erp/journals', 'no_scope_on_resource'],
        [['crm:read'], 'GET', '/api/t/a/erp/customers', 'no_scope_on_resource'],
        [['erp_accounting:*', 'erp_inventory:*'], 'GET', '/api/t/a/erp/hr/employments', 'unmapped_path'],
        [['erp_accounting:*', 'erp_inventory:*'], 'GET', '/api/t/a/erp/bank-accounts', 'unmapped_path'],
        [['erp_accounting:*', 'erp_inventory:*'], 'GET', '/api/t/a/erp/payment-batches', 'unmapped_path'],
        [['pm_work_items:write'], 'GET', '/api/t/a/search', 'unmapped_path'],
    ])('%j %s %s → %s', (scopes, method, pathname, expected) => {
        const refusal = apiKeyPathRefusal(scopes as string[], method as string, pathname as string);
        expect(refusal?.reason ?? null).toBe(expected);
    });
});

describe('every tenant API segment is classified', () => {
    // A segment absent from the map is reachable by `*` keys only. That is
    // the safe default, but it must be a decision: a new segment fails here
    // until it is mapped or listed below.
    const UNMAPPED = new Set([
        'agent-receipts', 'agents', 'ai', 'ai-systems', 'assistant',
        'calendar', 'content-translations', 'dashboard', 'notifications', 'onboarding', 'search', 'users',
        // The External auditor's namespace (#6043): no key reaches it at all —
        // `getExternalAuditCtx` refuses every API key before reading anything.
        'external-audit',
        // The Client's namespace (#6237): likewise — `getClientCtx` refuses
        // every API key before reading anything.
        'client',
        // ERP has two scope resources, so its paths are named below the first
        // segment; "every offered scope opens a path" holds which ones.
        'erp',
        // The PM module (the Islestone module map, A37): `ModuleKeyApi.root`
        // governs it, and every path of it outside `pm/v1` refuses every key,
        // `*` included.
        'pm',
        // A member's Microsoft sign-in for Work IQ (Agent 365 Step 5a): a
        // person's act; `agent-365-work-iq.ts` refuses every API key.
        'agent-365',
        // Uploads in pieces: a person's act; `stored-uploads.ts` refuses every
        // API key. A key sends a file through the ordinary upload.
        'uploads',
    ]);

    it('names each segment once, as mapped or as reachable by * keys only', () => {
        const dir = path.join(__dirname, '../../src/app/api/t/[tenantSlug]');
        const segments = fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
        const unclassified = segments.filter((s) => !(s in API_KEY_PATH_RESOURCES) && !UNMAPPED.has(s));
        const both = segments.filter((s) => s in API_KEY_PATH_RESOURCES && UNMAPPED.has(s));
        const stale = [...Object.keys(API_KEY_PATH_RESOURCES), ...UNMAPPED].filter((s) => !segments.includes(s));
        expect({ unclassified, both, stale }).toEqual({ unclassified: [], both: [], stale: [] });
    });
});

describe('every offered scope opens a path', () => {
    const root = path.join(__dirname, '../../src/app/api/t/[tenantSlug]');
    /** Each tenant handler: its method, its path, and the literal permission it asks for. */
    const handlers =
        repoRelativeFiles()
            .filter((file) => file.startsWith('src/app/api/t/[tenantSlug]/') && file.endsWith('/route.ts'))
            .flatMap((file) => {
                const source = codeOf(fs.readFileSync(path.join(__dirname, '../..', file), 'utf8'));
                const pathname = `/api/t/a${path.dirname(path.join(__dirname, '../..', file)).slice(root.length)}`;
                return source
                    .split(/export const (?=(?:GET|POST|PUT|PATCH|DELETE)\b)/)
                    .slice(1)
                    .map((part) => ({
                        method: part.slice(0, part.search(/\W/)),
                        pathname,
                        permission: /requirePermission(?:<[^(]*>)?\(\s*'([a-z_]+)\.([a-z_]+)'/.exec(part)?.slice(1, 3) ?? null,
                    }));
            });

    it('names a path for every resource a key can be given', () => {
        const layered = new Set(moduleRoleLayers().flatMap((l) => Object.keys(l.keyApi.scopes).map((s) => s.split(':')[0])));
        // Read by a run over MCP, and by no REST path.
        const mcpOnly = new Set(['agent_memory']);
        const reached = new Set([...Object.values(API_KEY_PATH_RESOURCES), ...API_KEY_SUB_PATH_RESOURCES.map((p) => p.resource)]);
        const offered = new Set(VALID_SCOPES.filter((s) => s !== '*').map((s) => s.split(':')[0]));
        expect([...offered].filter((r) => !reached.has(r) && !layered.has(r) && !mcpOnly.has(r))).toEqual([]);
    });

    it('names no deeper path that does not exist', () => {
        expect(API_KEY_SUB_PATH_RESOURCES.filter(({ prefix }) => !fs.existsSync(path.join(root, prefix)))).toEqual([]);
    });

    /** Each handler whose permission `scope` grants. */
    const grantedBy = (scope: string) => {
        const set = scopesToPermissions([scope]) as unknown as Record<string, Record<string, boolean>>;
        return handlers.filter(({ permission }) => permission && set[permission[0]]?.[permission[1]] === true);
    };

    it('leaves no scope that grants a permission and opens no handler asking for it', () => {
        const dead = VALID_SCOPES.filter((scope) => {
            const granted = grantedBy(scope);
            return granted.length > 0 && granted.every(({ method, pathname }) => apiKeyPathRefusal([scope], method, pathname) !== null);
        });
        expect(dead).toEqual([]);
    });

    it.each(['crm', 'erp_accounting', 'erp_inventory'])("opens every handler of the module %s's scopes grant", (resource) => {
        const granted = VALID_SCOPES.filter((s) => s.startsWith(`${resource}:`)).flatMap(grantedBy);
        expect(granted.length).toBeGreaterThan(20);
        const closed = granted.filter(({ method, pathname }) => apiKeyPathRefusal([`${resource}:*`], method, pathname) !== null);
        // Pay totals ask the books' view key AND a payroll one, which is a person's.
        expect([...new Set(closed.map(({ pathname }) => pathname))].filter((p) => p !== '/api/t/a/erp/hr/payroll/totals')).toEqual([]);
    });
});
