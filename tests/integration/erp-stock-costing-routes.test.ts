/**
 * Who reaches a stock value or stock export route (Inflect Business P26). The
 * routes are read from disk, so a new one is asked about here or fails here. A
 * workspace without ERP gets 404 from each, a reader reads and writes nothing,
 * and an act that needs a person or a second one refuses a key and a clerk.
 * What goods cost is the books': whoever only handles stock reads none of it.
 */
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const mockRoot = mkdtempSync(join(tmpdir(), 'erp-costing-routes-'));
process.env.STORAGE_PROVIDER = 'local';
process.env.FILE_STORAGE_ROOT = mockRoot;

import { NextRequest } from 'next/server';
import type { Prisma, PrismaClient, Role } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { COST_ACCOUNTS, costingWorld, sofiaToday, type CostingWorld } from '../helpers/erp-costing-fixture';
import { ledgerWorld, reasonOf, type LedgerPerson } from '../helpers/erp-ledger-fixture';
import { stockCommand } from '../helpers/erp-stock-fixture';
import { repoRelativeFiles } from '../helpers/repo-files';
import { codeOf } from '../helpers/source-blocks';
import { generateApiKey } from '@/lib/auth/api-key-auth';
import { ERP_MANIFEST } from '@/lib/modules/erp/manifest';
import { getPermissionsForRole } from '@/lib/permissions';
import { hashForLookup } from '@/lib/security/encryption';
import { buildTenantSystemJobContext } from '@/app-layer/context-system';
import { runErpStockCosting } from '@/app-layer/usecases/erp/costing/run';
import { createErpCostClass, prepareErpCostPolicy } from '@/app-layer/usecases/erp/costing/setup';
import { approveErpStockExport, prepareErpStockExport } from '@/app-layer/usecases/erp/costing/exports';
import { buildErpStockExport } from '@/app-layer/usecases/erp/costing/exports-build';

/** The person a request is signed in as; `null` leaves the API key to answer. */
let mockSignedIn: { userId: string; email: string } | null = null;
jest.mock('@/lib/auth', () => {
    const actual = jest.requireActual('@/lib/auth');
    return { ...actual, getSessionOrThrow: async () => mockSignedIn ?? actual.getSessionOrThrow() };
});
jest.mock('@/lib/erp/stock-brake', () => ({ ERP_STOCK_WRITES_ACTIVE: true }));
jest.mock('@/lib/erp/posting-brake', () => ({ ERP_POSTING_ACTIVE: true }));
jest.mock('@/lib/erp/costing-brake', () => ({ ERP_STOCK_COSTING_ACTIVE: true, ERP_STOCK_EXPORT_ACTIVE: true }));
jest.mock('@/lib/storage/av-scan', () => {
    const actual = jest.requireActual('@/lib/storage/av-scan');
    return { __esModule: true, ...actual, scanBuffer: async () => ({ status: 'CLEAN' as const }) };
});
jest.setTimeout(300_000);

const prisma: PrismaClient = prismaTestClient();
const w = ledgerWorld(prisma, 'erpcostr', { explicitT1: true });
const keys: Record<string, string> = {};
let c: CostingWorld;
const at: Record<string, string> = {};

const ROOT = join(process.cwd(), 'src/app/api/t/[tenantSlug]/erp');
const IN_BOOK = 'books/[bookId]/stock-costing';
const EXPORT = 'stock-costing/exports/[exportId]';
const ADJUSTMENT = 'stock-costing/adjustments/[adjustmentId]';
const POLICY = 'stock-costing/policies/[policyId]';
/** What only a person who may approve the books does. */
const APPROVALS = [`POST ${POLICY}/approve`, `POST ${ADJUSTMENT}/approve`, `POST ${EXPORT}/approve`, `POST ${EXPORT}/withdraw`];

function routeFiles(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) return routeFiles(path);
        return name === 'route.ts' ? [path] : [];
    });
}
interface CostRoute {
    readonly name: string;
    readonly method: string;
    readonly file: string;
}
const ROUTES: CostRoute[] = [IN_BOOK, 'stock-costing'].flatMap((part) => routeFiles(join(ROOT, part))).flatMap((file) =>
    [...readFileSync(file, 'utf8').matchAll(/export const (GET|POST|PUT|PATCH|DELETE)\b/g)].map((m) => ({
        name: `${m[1]} ${file.slice(ROOT.length + 1, -'/route.ts'.length)}`, method: m[1], file,
    }))).sort((x, y) => x.name.localeCompare(y.name));
const READS = ROUTES.filter((r) => r.method === 'GET');
const WRITES = ROUTES.filter((r) => r.method !== 'GET');

const HASH = 'a'.repeat(64);
const decided = () => ({ expectedVersion: 1, contentHash: HASH });
const closed = () => ({ expectedVersion: 1, closedCode: 'ENTERED_IN_ERROR' });
/** A body each write accepts, so a refusal is about the person and never about the form. */
const BODY: Record<string, () => Record<string, unknown>> = {
    [`POST ${IN_BOOK}/warehouses`]: () => ({ warehouseId: at.warehouseId }),
    [`POST ${IN_BOOK}/policies`]: () => ({ ...COST_ACCOUNTS, commandId: stockCommand(), effectiveFrom: sofiaToday(), costMethod: 'FIFO' }),
    [`POST ${IN_BOOK}/run`]: () => ({}),
    [`POST ${IN_BOOK}/adjustments`]: () => ({ commandId: stockCommand(), kind: 'WRITE_DOWN', day: sofiaToday(), causeCode: 'PRICE_FALL', evidenceReference: 'DOC-2', lines: [{ targetId: at.poolId, amount: '1.00' }] }),
    [`POST ${IN_BOOK}/exports`]: () => ({ commandId: stockCommand(), startsOn: sofiaToday(), endsOn: sofiaToday(), auditRef: 'A-1', clientRef: 'C-1', requestRef: 'R-1' }),
    'POST stock-costing/classes': () => ({ code: 'NEW', label: 'New' }),
    'PATCH stock-costing/classes/[classId]': () => ({ expectedVersion: 1, label: 'Renamed' }),
    'POST stock-costing/classes/[classId]/items': () => ({ itemIds: [at.itemId] }),
    [`POST ${POLICY}/approve`]: decided,
    [`POST ${POLICY}/reject`]: closed,
    [`POST ${ADJUSTMENT}/approve`]: decided,
    [`POST ${ADJUSTMENT}/reject`]: closed,
    [`POST ${EXPORT}/parts`]: () => ({}),
    [`POST ${EXPORT}/approve`]: () => ({ expectedVersion: 1, manifestSha256: HASH }),
    [`POST ${EXPORT}/reject`]: closed,
    [`POST ${EXPORT}/withdraw`]: closed,
};
/** A step with nothing to say reads no body, so there is no form to be strict about. */
const NO_BODY = [`POST ${IN_BOOK}/run`, `POST ${EXPORT}/parts`];

type Handler = (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;
type Who = { person: LedgerPerson } | { key: string } | { userId: string };

async function ask(route: CostRoute, tenant: string, as: Who, extra: Record<string, unknown> = {}) {
    const params: Record<string, string> = { ...at, tenantSlug: tenant, bookId: c.bookId, fileKind: 'stock' };
    const path = route.name.slice(route.method.length + 1).replace(/\[(\w+)\]/g, (_, key: string) => params[key]);
    const headers = new Headers();
    if ('key' in as) headers.set('authorization', `Bearer ${as.key}`);
    else mockSignedIn = { userId: 'person' in as ? w.user[as.person] : as.userId, email: 'person@example.test' };
    const body = route.method === 'GET' ? undefined : JSON.stringify({ ...BODY[route.name](), ...extra });
    if (body) headers.set('content-type', 'application/json');
    const query = route.name.endsWith('/reconciliation') ? `?periodCode=${c.month}` : '';
    const handler = ((await import(route.file)) as Record<string, Handler>)[route.method];
    try {
        return await handler(new NextRequest(`http://localhost/api/t/${tenant}/erp/${path}${query}`, { method: route.method, headers, body }), { params: Promise.resolve(params) });
    } finally {
        mockSignedIn = null;
    }
}

/** What T1 holds, versions included, to show that a refused act wrote nothing. */
async function counts() {
    const where = { where: { tenantId: w.T1 } };
    const sum = { ...where, _sum: { version: true }, _count: true } as const;
    return {
        classes: await prisma.erpCostClass.aggregate(sum), policies: await prisma.erpCostPolicy.aggregate(sum), adjustments: await prisma.erpCostAdjustment.aggregate(sum),
        exports: await prisma.erpStockExport.aggregate(sum), warehouses: await prisma.erpWarehouseBook.count(where), items: await prisma.erpItemCostClass.count(where),
        entries: await prisma.erpValueEntry.count(where), journals: await prisma.erpJournal.count(where),
    };
}
const denials = () => prisma.auditLog.count({ where: { tenantId: w.T1, action: 'AUTHZ_DENIED' } });

const LEGACY = `erpcostr-legacy-${randomUUID().slice(0, 8)}`;
const who: Record<string, Who> = {};
const users: string[] = [];
async function apiKey(scopes: string[], agentId?: string, tenantId = w.T1): Promise<string> {
    const { plaintext, keyHash, keyPrefix } = generateApiKey();
    const createdById = w.user[tenantId === w.T1 ? 'owner' : 'owner3'];
    await prisma.tenantApiKey.create({ data: { tenantId, name: `costing ${scopes.join(' ')}`, keyPrefix, keyHash, scopes, createdById, ...(agentId ? { agentId } : {}) } });
    return plaintext;
}
async function member(role: Role, over: Partial<Prisma.TenantMembershipUncheckedCreateInput> = {}, tenantId = w.T1) {
    const email = `costing-${randomUUID()}@example.test`;
    const { id } = await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: `Costing ${role}` } });
    users.push(id);
    await prisma.tenantMembership.create({ data: { tenantId, userId: id, role, ...over } });
    return { userId: id };
}
/** An EDITOR whose role holds these keys of the stockroom and nothing of the books. */
async function stockRole(held: string[]): Promise<string> {
    const base = getPermissionsForRole('EDITOR');
    const only = (set: object, names: string[]) => Object.fromEntries(Object.keys(set).map((k) => [k, names.includes(k)]));
    const permissionsJson = { ...base, erp_accounting: only(base.erp_accounting, []), erp_inventory: only(base.erp_inventory, held) } as unknown as Prisma.InputJsonValue;
    return (await prisma.tenantCustomRole.create({ data: { tenantId: w.T1, name: `Stock ${held.join(' ')}`, baseRole: 'EDITOR', permissionsJson } })).id;
}

beforeAll(async () => {
    await w.setUp();
    c = await costingWorld(prisma, w);
    await c.policy();
    const warehouse = await c.warehouse();
    const item = await c.stock.item();
    await c.received(warehouse, item.id, '10', '60');
    await c.run();
    await c.sold(warehouse, item.id, '4');
    await c.run();
    at.warehouseId = (await c.stock.erpWarehouse()).id;
    at.itemId = item.id;
    at.poolId = (await prisma.erpValuePool.findFirstOrThrow({ where: { itemId: item.id } })).id;
    at.classId = (await createErpCostClass(c.owner, { code: 'GOODS', label: 'Goods' })).id;
    at.policyId = (await prepareErpCostPolicy(c.owner, c.bookId, { ...COST_ACCOUNTS, commandId: stockCommand(), costClassId: at.classId, effectiveFrom: sofiaToday(), costMethod: 'FIFO' })).id;
    at.adjustmentId = (await c.prepare({ kind: 'WRITE_DOWN', causeCode: 'PRICE_FALL', lines: [{ targetId: at.poolId, amount: '1.00' }] })).id;
    const opened = await prepareErpStockExport(c.owner, c.bookId, { commandId: stockCommand(), startsOn: sofiaToday(), endsOn: sofiaToday(), auditRef: 'A-1', clientRef: 'C-1', requestRef: 'R-1' });
    const built = await buildErpStockExport(c.owner, opened.id);
    await approveErpStockExport(c.controller, built.id, { expectedVersion: built.version, manifestSha256: built.manifestSha256 as string });
    at.exportId = built.id;
    keys[w.T1] = await apiKey(['*']);
    keys[w.T3] = await apiKey(['*'], undefined, w.T3);

    who.auditor = { person: 'auditor' };
    who.aiAdmin = await member('AI_ADMIN');
    who.externalAuditor = await member('EXTERNAL_AUDITOR');
    who.client = await member('CLIENT', { clientLevel: 'MANAGER' });
    who.stockReader = await member('EDITOR', { customRoleId: await stockRole(['view']) });
    who.warehouse = await member('EDITOR', { customRoleId: await stockRole(['view', 'warehouse', 'purchasing', 'sales']) });
    who.keyStock = { key: await apiKey(['erp_inventory:read', 'erp_inventory:write']) };
    who.keyBooksRead = { key: await apiKey(['erp_accounting:read']) };
    who.keyAudit = { key: await apiKey(['audits:read', 'audits:write', 'evidence:write', 'crm:read', 'crm:write', 'mcp:read', 'mcp:propose']) };
    const system = await prisma.aiSystem.create({ data: { tenantId: w.T1, name: 'costing agent' } });
    const agent = await prisma.registeredAgent.create({
        data: {
            tenantId: w.T1, aiSystemId: system.id, name: 'Costing agent', autonomyLevel: 1, dataAccessScope: 'READ_TENANT_DATA',
            reversibility: 'REVERSIBLE', provenance: 'FIRST_PARTY', ownerUserId: w.user.owner, status: 'ACTIVE',
        },
    });
    who.agent = { key: await apiKey(['*'], agent.id) };
    // A workspace of the product as it was before the modules: no organization, no ERP.
    await prisma.tenant.create({ data: { id: LEGACY, name: LEGACY, slug: LEGACY } });
    who.legacyOwner = await member('OWNER', {}, LEGACY);
});
afterAll(async () => {
    await prisma.tenantApiKey.deleteMany({ where: { tenantId: { in: w.tenants } } });
    await prisma.registeredAgent.deleteMany({ where: { tenantId: w.T1 } });
    await prisma.aiSystem.deleteMany({ where: { tenantId: w.T1 } });
    await prisma.tenantMembership.deleteMany({ where: { userId: { in: users }, tenantId: { not: LEGACY } } });
    await prisma.tenantCustomRole.deleteMany({ where: { tenantId: w.T1 } });
    await prisma.tenant.updateMany({ where: { id: LEGACY }, data: { deletedAt: new Date() } });
    await prisma.tenantMembership.deleteMany({ where: { tenantId: LEGACY } });
    await c?.tearDown();
    await prisma.$disconnect();
    rmSync(mockRoot, { recursive: true, force: true });
});

describe('who reaches a stock value route', () => {
    it('asks about every route on disk, and a reader reads each one', async () => {
        expect(ROUTES).toHaveLength(31);
        expect(WRITES.map((r) => r.name).sort()).toEqual(Object.keys(BODY).sort());
        const seen: Record<string, number> = {};
        for (const route of READS) seen[route.name] = (await ask(route, w.T1, { person: 'reader' })).status;
        expect(seen).toEqual(Object.fromEntries(READS.map((r) => [r.name, 200])));
    });

    it('gives a workspace without ERP a 404 from each, signed in or by key, and one from before the modules', async () => {
        const before = await counts();
        const seen: string[] = [];
        for (const route of ROUTES) {
            for (const as of [{ person: 'owner3' as const }, { key: keys[w.T3] }]) {
                const { status } = await ask(route, w.T3, as);
                if (status !== 404) seen.push(`${route.name} ${'key' in as ? 'key' : 'person'} ${status}`);
            }
            const legacy = await ask(route, LEGACY, who.legacyOwner);
            if (legacy.status !== 404) seen.push(`${route.name} legacy ${legacy.status}`);
        }
        expect(seen).toEqual([]);
        expect(await counts()).toEqual(before);
    });

    it('gives another workspace that has ERP none of these records', async () => {
        const seen: string[] = [];
        for (const route of READS) {
            const { status } = await ask(route, w.T2, { person: 'owner2' });
            if (status !== 404) seen.push(`${route.name} ${status}`);
        }
        expect(seen).toEqual([]);
        // Its owner, who may do everything at home, changes nothing here and is told what an unknown id is told.
        const before = await counts();
        for (const route of WRITES.filter((x) => x.name !== 'POST stock-costing/classes')) {
            const res = await ask(route, w.T2, { person: 'owner2' });
            expect([route.name, res.status, (await res.text()).includes(w.T1)]).toEqual([route.name, 404, false]);
        }
        for (const as of [{ person: 'clerk' as const }, { key: keys[w.T1] }]) expect([403, 404]).toContain((await ask(READS[0], w.T2, as)).status);
        expect(await counts()).toEqual(before);
    });

    /** Who reads the books here, and whether the refusal is of a key, which is on record, or of the person's whole role. */
    // The books' read scope opens the reads (api-key-path-scope), and no key opens a write.
    const CALLERS: [name: string, reads: number, recorded: boolean][] = [
        ['auditor', 200, true], ['aiAdmin', 200, true], ['stockReader', 403, true], ['warehouse', 403, true],
        ['keyStock', 403, true], ['keyBooksRead', 200, true], ['keyAudit', 403, true], ['externalAuditor', 403, false], ['client', 403, false],
    ];
    it.each(CALLERS)('%s reads with %s and writes nothing', async (name, reads, recorded) => {
        const before = await counts();
        const answers = [];
        for (const route of READS) answers.push((await ask(route, w.T1, who[name])).status);
        expect(answers).toEqual(READS.map(() => reads));
        const rows = await denials();
        const refused = [];
        for (const route of WRITES) refused.push([route.name, (await ask(route, w.T1, who[name])).status]);
        expect(refused).toEqual(WRITES.map((x) => [x.name, 403]));
        expect((await denials()) - rows).toBe(recorded ? WRITES.length : 0);
        expect(await counts()).toEqual(before);
    });

    it('lets an agent’s key, however wide, change nothing', async () => {
        const before = await counts();
        for (const route of WRITES) expect([route.name, (await ask(route, w.T1, who.agent)).status]).toEqual([route.name, 403]);
        expect(await counts()).toEqual(before);
    });

    it('stops a member at the first request after their role or membership changed', async () => {
        const moved = await member('EDITOR');
        const route = WRITES.find((x) => x.name === `POST ${IN_BOOK}/run`) as CostRoute;
        const change = (data: Prisma.TenantMembershipUpdateManyMutationInput) => prisma.tenantMembership.updateMany({ where: { tenantId: w.T1, userId: moved.userId }, data });
        expect((await ask(route, w.T1, moved)).status).toBe(200);
        await change({ role: 'READER' });
        expect((await ask(route, w.T1, moved)).status).toBe(403);
        await change({ status: 'DEACTIVATED' });
        for (const x of [route, READS[0]]) expect((await ask(x, w.T1, moved)).status).toBe(403);
    });

    it('is reached by no job, rule, agent tool or search, and a job’s own context values nothing', async () => {
        const reaching = repoRelativeFiles()
            .filter((f) => /^src\/(?:app-layer\/(?:jobs|automation|ai)|lib\/(?:mcp|agentic|modules|crm)|app-layer\/usecases\/(?:crm|search|audit))/.test(f) && /\.tsx?$/.test(f))
            .filter((f) => /from '[^']*usecases\/erp\/costing[^']*'/.test(codeOf(readFileSync(join(process.cwd(), f), 'utf8'))));
        expect(reaching).toEqual([]);
        // ERP's one job answers CRM's invoice requests; the scan above shows that no job values stock.
        expect(ERP_MANIFEST.jobs).toEqual(['erp-crm-request-answer', 'erp-unconfirmed-effect-watch', 'erp-authority-check']);
        expect(ERP_MANIFEST.apis.filter((a) => a.includes('stock-costing')).sort()).toEqual([...new Set(ROUTES.map((x) => `erp/${x.name.slice(x.method.length + 1)}`))].sort());
        const before = await counts();
        const job = await buildTenantSystemJobContext({ tenantId: w.T1, tenantSlug: w.T1, job: 'stock-costing' });
        expect(await reasonOf(runErpStockCosting(job, c.bookId))).toBe('ERP_PERSON_REQUIRED');
        // The usecase asks for the module and the key itself, whatever it is reached by.
        const keyless = { ...c.clerk, appPermissions: { ...c.clerk.appPermissions, erp_accounting: { ...c.clerk.appPermissions.erp_accounting, accounting_manage: false } } };
        expect(await reasonOf(runErpStockCosting(keyless, c.bookId))).toBe('ERP_ACCOUNTING_MANAGE_REQUIRED');
        expect(await reasonOf(runErpStockCosting({ ...c.owner, tenantId: w.T3, tenantSlug: w.T3, userId: w.user.owner3 }, c.bookId))).toBe('MODULE_NOT_GRANTED');
        expect(await counts()).toEqual(before);
    });

    it('refuses a reader and a key every write, and a clerk every approval, with a record of it', async () => {
        const before = await counts();
        for (const route of WRITES) {
            const as: Who[] = [{ person: 'reader' }, { key: keys[w.T1] }];
            if (APPROVALS.includes(route.name)) as.push({ person: 'clerk' });
            for (const who of as) {
                const rows = await denials();
                const { status } = await ask(route, w.T1, who);
                expect([route.name, who, status, (await denials()) - rows]).toEqual([route.name, who, 403, 1]);
            }
        }
        expect(await counts()).toEqual(before);
    });

    it('refuses a body with a field it does not take', async () => {
        const before = await counts();
        for (const route of WRITES.filter((r) => !NO_BODY.includes(r.name))) {
            expect([route.name, (await ask(route, w.T1, { person: 'owner' }, { tenantId: w.T3 })).status]).toEqual([route.name, 400]);
        }
        expect(await counts()).toEqual(before);
    });

    it('gives out a released file with the hash the record names', async () => {
        const res = await ask(ROUTES.find((r) => r.name === `GET ${EXPORT}/files/[fileKind]`) as CostRoute, w.T1, { person: 'reader' });
        const file = await prisma.erpStockExportFile.findFirstOrThrow({ where: { exportId: at.exportId, fileKind: 'stock' } });
        expect(res.headers.get('content-type')).toContain('text/csv');
        expect(res.headers.get('X-Stock-Export-File-Sha256')).toBe(file.contentSha256);
        expect((await res.text()).trim().split('\n')).toHaveLength(2);
    });
});
