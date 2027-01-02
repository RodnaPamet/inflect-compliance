/**
 * Who reaches a year-end route (Inflect Business P35). The routes are read from
 * disk, so a new one is asked about here or fails here. A workspace without ERP
 * gets 404 from each, one that holds ERP and nothing else reads its year, and
 * an auditor reads and writes nothing.
 */
import { readdirSync, readFileSync, statSync } from 'fs';
import { join } from 'path';
import { NextRequest } from 'next/server';
import { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, type LedgerPerson } from '../helpers/erp-ledger-fixture';
import { closeWorld } from '../helpers/erp-close';
import { proofOf } from '../helpers/erp-year-end';
import { INVENTORY_AREAS } from '@/lib/erp/year-end/rules';
import * as controlsRoute from '@/app/api/t/[tenantSlug]/controls/route';
import * as crmRoute from '@/app/api/t/[tenantSlug]/crm/accounts/route';

let mockSignedIn: { userId: string; email: string } | null = null;
jest.mock('@/lib/auth', () => {
    const actual = jest.requireActual('@/lib/auth');
    return { ...actual, getSessionOrThrow: async () => mockSignedIn ?? actual.getSessionOrThrow() };
});

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);
const w = ledgerWorld(prisma, 'erpyer', { explicitT1: true });
const cw = closeWorld(prisma, w);
let bookId = '';
let n = 0;
const ids: Record<string, string> = {};

const ROOT = join(process.cwd(), 'src/app/api/t/[tenantSlug]/erp/books/[bookId]/year-end');
const routeFiles = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return routeFiles(path);
    return name === 'route.ts' ? [path] : [];
});
const ROUTES = routeFiles(ROOT).flatMap((file) => [...readFileSync(file, 'utf8').matchAll(/export const (GET|POST|PUT|PATCH|DELETE)\b/g)].map((m) => ({
    name: `${m[1]} ${file.slice(ROOT.length + 1, -'route.ts'.length).replace(/\/$/, '')}`.trim(), method: m[1], file,
})));
type YearRoute = (typeof ROUTES)[number];
const WRITES = ROUTES.filter((r) => r.method !== 'GET');

const command = () => ({ commandId: `year-route-${(n += 1)}`, fiscalYear: 2026 });
const filed = { incomingNumber: 'SYN-9', filedOn: '2027-01-02', proof: proofOf('DMS-NSI-9') };
/** A body each write accepts, so a refusal is about the person and never about the form. */
const BODY: Record<string, () => Record<string, unknown>> = {
    'POST activity-reports': () => ({ ...command(), details: {} }),
    'POST activity-reports/numbers': () => ({ ...command(), ...filed }),
    'POST activity-reports/[reportId]/submit': () => ({ expectedVersion: 1 }),
    'POST activity-reports/[reportId]/decision': () => ({ expectedVersion: 1, decision: 'APPROVE' }),
    'POST activity-reports/[reportId]/filed': () => ({ expectedVersion: 1, ...filed }),
    'POST activity-reports/[reportId]/withdraw': () => ({ expectedVersion: 1, code: 'RECORDED_IN_ERROR' }),
    'POST activity-reports/[reportId]/keep': () => ({ expectedVersion: 1, code: 'NO_FIGURE_CHANGED' }),
    'POST inventories': () => ({ ...command(), kind: 'COUNTED', countedOn: '2026-12-31', proof: proofOf('DMS-COUNT-9'), areas: INVENTORY_AREAS.map((area) => ({ area, outcome: 'AGREES' })) }),
    'POST inventories/[inventoryId]/decision': () => ({ expectedVersion: 1, decision: 'APPROVE' }),
    'POST owner-decisions': () => ({ ...command(), decidedOn: '2027-01-02', proof: proofOf('DMS-DECISION-9'), allocations: [] }),
    'POST owner-decisions/[decisionId]/remove': () => ({ expectedVersion: 1 }),
};
type Handler = (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;

async function send(handler: Handler, method: string, url: string, tenant: string, person: LedgerPerson, body?: unknown) {
    mockSignedIn = { userId: w.user[person], email: `${person}@example.test` };
    try {
        const init = body === undefined ? { method } : { method, body: JSON.stringify(body), headers: { 'content-type': 'application/json' } };
        const answer = await handler(new NextRequest(`http://localhost/api/t/${tenant}${url}`, init), { params: Promise.resolve({ tenantSlug: tenant, bookId, ...ids }) });
        const given = (await answer.json().catch(() => null)) as { id?: string; error?: { details?: { reason?: string } } } | null;
        return { status: answer.status, reason: given?.error?.details?.reason ?? null, id: given?.id ?? '' };
    } finally {
        mockSignedIn = null;
    }
}
async function ask(route: YearRoute, tenant: string, person: LedgerPerson, extra: Record<string, unknown> = {}) {
    const handler = ((await import(route.file)) as Record<string, Handler>)[route.method];
    const query = route.name === 'GET' ? '?fiscalYear=2026' : '';
    return send(handler, route.method, `/erp/books/${bookId}/year-end${query}`, tenant, person, route.method === 'GET' ? undefined : { ...BODY[route.name](), ...extra });
}
const named = (name: string) => {
    const route = ROUTES.find((r) => r.name === name);
    if (!route) throw new Error(`No route ${name}`);
    return route;
};
const stored = async () => [await prisma.erpActivityReport.count({ where: { bookId } }), await prisma.erpYearInventory.count({ where: { bookId } }), await prisma.erpOwnerDecision.count({ where: { bookId } })];
const denials = () => prisma.auditLog.count({ where: { tenantId: w.T1, action: 'AUTHZ_DENIED' } });

beforeAll(async () => {
    await w.setUp();
    bookId = (await cw.company(['2026-12'])).bookId;
    ids.reportId = (await ask(named('POST activity-reports/numbers'), w.T1, 'owner')).id;
    ids.inventoryId = (await ask(named('POST inventories'), w.T1, 'owner')).id;
    ids.decisionId = 'no-such-decision';
});
afterAll(async () => {
    await cw.tearDown();
    await prisma.$disconnect();
});

it('asks about every route on disk, and an auditor reads the year', async () => {
    expect(WRITES.map((r) => r.name).sort()).toEqual(Object.keys(BODY).sort());
    expect([ids.reportId, ids.inventoryId].every(Boolean)).toBe(true);
    const seen: Record<string, number> = {};
    for (const route of ROUTES.filter((r) => r.method === 'GET')) seen[route.name] = (await ask(route, w.T1, 'auditor')).status;
    // A report recorded without a worksheet has no figures to download.
    expect(seen).toMatchObject({ GET: 200, 'GET activity-reports/[reportId]': 200 });
    expect(seen['GET activity-reports/[reportId]/file']).toBeGreaterThanOrEqual(400);
});

it('gives a workspace without ERP a 404 from each', async () => {
    for (const route of ROUTES) expect([route.name, (await ask(route, w.T3, 'owner3')).status]).toEqual([route.name, 404]);
});

it('answers in an organization that holds ERP alone, and stops with ERP', async () => {
    const other = async (handler: unknown, url: string) => (await send(handler as Handler, 'GET', url, w.T1, 'owner')).status;
    expect(await other(crmRoute.GET, '/crm/accounts')).toBe(404);
    expect(await other(controlsRoute.GET, '/controls')).toBeGreaterThanOrEqual(403);
    expect((await ask(named('GET'), w.T1, 'owner')).status).toBe(200);
    await prisma.tenantModuleOptOut.create({ data: { tenantId: w.T1, module: 'ERP' } });
    try {
        for (const route of ROUTES) expect([route.name, await ask(route, w.T1, 'owner')]).toEqual([route.name, { status: 404, reason: 'MODULE_NOT_GRANTED', id: '' }]);
    } finally {
        await prisma.tenantModuleOptOut.deleteMany({ where: { tenantId: w.T1, module: 'ERP' } });
    }
});

it('refuses an auditor and a reader every write, with a record of it', async () => {
    const before = await stored();
    for (const route of WRITES) {
        for (const who of ['auditor', 'reader'] as const) {
            const rows = await denials();
            const { status } = await ask(route, w.T1, who);
            expect([route.name, who, status, (await denials()) - rows]).toEqual([route.name, who, 403, 1]);
        }
    }
    expect(await stored()).toEqual(before);
});

it('takes only the fields it names', async () => {
    for (const route of WRITES) expect([route.name, (await ask(route, w.T1, 'owner', { tenantId: w.T3 })).status]).toEqual([route.name, 400]);
});
