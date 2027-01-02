/**
 * Who reaches a corporate-tax route (Inflect Business P19). The routes are read
 * from disk, so a new one is asked about here or fails here. A workspace
 * without ERP gets 404 from each, an auditor reads and writes nothing, and a
 * key states nothing about a year's tax.
 */
import { readdirSync, readFileSync, statSync } from 'fs';
import { join } from 'path';
import { NextRequest } from 'next/server';
import { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, type LedgerPerson } from '../helpers/erp-ledger-fixture';
import { closeWorld } from '../helpers/erp-close';
import { generateApiKey } from '@/lib/auth/api-key-auth';
import { addErpCitEntry } from '@/app-layer/usecases/erp/cit/entries';

/** The person a request is signed in as; `null` leaves the API key to answer. */
let mockSignedIn: { userId: string; email: string } | null = null;
jest.mock('@/lib/auth', () => {
    const actual = jest.requireActual('@/lib/auth');
    return { ...actual, getSessionOrThrow: async () => mockSignedIn ?? actual.getSessionOrThrow() };
});

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);
const w = ledgerWorld(prisma, 'erpcitr', { explicitT1: true });
const cw = closeWorld(prisma, w);
const keys: Record<string, string> = {};
let bookId = '';
let entryId = '';
let n = 0;
const cmd = () => `cit-route-${(n += 1)}`;

const ROOT = join(process.cwd(), 'src/app/api/t/[tenantSlug]/erp/filings/corporate-tax');
const routeFiles = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return routeFiles(path);
    return name === 'route.ts' ? [path] : [];
});
const ROUTES = routeFiles(ROOT).flatMap((file) => [...readFileSync(file, 'utf8').matchAll(/export const (GET|POST|PUT|PATCH|DELETE)\b/g)].map((m) => ({
    name: `${m[1]} ${file.slice(ROOT.length + 1, -'route.ts'.length).replace(/\/$/, '')}`.trim(), method: m[1], file,
})));
type CitRoute = (typeof ROUTES)[number];

/** A body each write accepts, so a refusal is about the person and never about the form. */
const BODY: Record<string, () => Record<string, unknown>> = {
    'PUT facts': () => ({ bookId, taxYear: 2026, activity: 'ACTIVE', expectedVersion: 0 }),
    'PUT profile': () => ({
        bookId, expectedRevision: 0, profile: {
            companyName: 'Synthetic EOOD', entityKind: 'NON_FINANCIAL', address: { region: null, municipality: null, city: 'Sofia', street: '1 Test', postalCode: null },
            representatives: [{ name: 'Person One', personalNumber: '12345678' }], accountant: { kind: 'PERSON', name: 'Person Two', personalNumber: '87654321', tie: 'CONTRACT' },
            activityCode: '62100', activityName: 'Programming', hasPlaceAbroad: false, hasIncomeAbroad: false, refund: null,
        },
    }),
    'POST entries': () => ({ bookId, taxYear: 2026, entryKind: 'ADVANCE', entryCode: '05', amount: '10.00', occurredOn: '2026-05-15', proofRef: 'BANK-5', commandId: cmd() }),
    'POST entries/[entryId]/remove': () => ({ expectedVersion: 1 }),
};
const WRITES = ROUTES.filter((r) => r.method !== 'GET');
type Handler = (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;

async function ask(route: CitRoute, tenant: string, as: { person: LedgerPerson } | { key: string }, extra: Record<string, unknown> = {}) {
    const headers = new Headers();
    if ('key' in as) headers.set('authorization', `Bearer ${as.key}`);
    else mockSignedIn = { userId: w.user[as.person], email: `${as.person}@example.test` };
    const body = route.method === 'GET' ? undefined : JSON.stringify({ ...BODY[route.name](), ...extra });
    if (body) headers.set('content-type', 'application/json');
    const url = `http://localhost/api/t/${tenant}/erp/filings/corporate-tax${body ? '' : `?bookId=${bookId}${route.name === 'GET profile' ? '' : '&taxYear=2026'}`}`;
    try {
        const handler = ((await import(route.file)) as Record<string, Handler>)[route.method];
        return await handler(new NextRequest(url, { method: route.method, headers, body }), { params: Promise.resolve({ tenantSlug: tenant, entryId }) });
    } finally {
        mockSignedIn = null;
    }
}
const stored = async () => ({
    years: await prisma.erpCitYear.aggregate({ where: { bookId }, _sum: { version: true }, _count: true }),
    entries: await prisma.erpCitEntry.aggregate({ where: { bookId }, _sum: { version: true }, _count: true }),
});
const denials = () => prisma.auditLog.count({ where: { tenantId: w.T1, action: 'AUTHZ_DENIED' } });

beforeAll(async () => {
    await w.setUp();
    const c = await cw.company(['2026-12']);
    bookId = c.bookId;
    entryId = (await addErpCitEntry(c.clerk, {
        bookId, taxYear: 2026, entryKind: 'ADVANCE', entryCode: '04', amount: '10.00', occurredOn: '2026-04-15', proofRef: 'BANK-4', commandId: cmd(),
    })).id;
    for (const [tenant, person] of [[w.T1, 'owner'], [w.T3, 'owner3']] as const) {
        const { plaintext, keyHash, keyPrefix } = generateApiKey();
        await prisma.tenantApiKey.create({ data: { tenantId: tenant, name: `erpcitr-${tenant}`, keyPrefix, keyHash, scopes: ['*'], createdById: w.user[person] } });
        keys[tenant] = plaintext;
    }
});
afterAll(async () => {
    await cw.tearDown([(q) => prisma.erpCitEntry.deleteMany(q), (q) => prisma.erpCitYear.deleteMany(q), (q) => prisma.erpCitProfile.deleteMany(q), (q) => prisma.tenantApiKey.deleteMany(q)]);
    await prisma.$disconnect();
});

describe('who reaches a corporate-tax route', () => {
    it('asks about every route on disk, and an auditor reads both reads', async () => {
        expect(WRITES.map((r) => r.name).sort()).toEqual(Object.keys(BODY).sort());
        const seen: Record<string, number> = {};
        for (const route of ROUTES.filter((r) => r.method === 'GET')) seen[route.name] = (await ask(route, w.T1, { person: 'auditor' })).status;
        // The year's months are open, so there is nothing to estimate yet.
        expect(seen).toEqual({ GET: 200, 'GET estimate': 409, 'GET profile': 200 });
    });

    it('gives a workspace without ERP a 404 from each, signed in or by key', async () => {
        for (const route of ROUTES) {
            for (const as of [{ person: 'owner3' as const }, { key: keys[w.T3] }]) {
                expect([route.name, 'key' in as, (await ask(route, w.T3, as)).status]).toEqual([route.name, 'key' in as, 404]);
            }
        }
    });

    it('refuses an auditor, a reader and a key every write, with a record of it', async () => {
        const before = await stored();
        for (const route of WRITES) {
            for (const who of [{ person: 'auditor' as const }, { person: 'reader' as const }, { key: keys[w.T1] }]) {
                const rows = await denials();
                const { status } = await ask(route, w.T1, who);
                expect([route.name, who, status, (await denials()) - rows]).toEqual([route.name, who, 403, 1]);
            }
        }
        expect(await stored()).toEqual(before);
    });

    it('takes only the fields it names, and answers who states them', async () => {
        const before = await stored();
        for (const route of WRITES) {
            expect([route.name, (await ask(route, w.T1, { person: 'clerk' }, { tenantId: w.T3 })).status]).toEqual([route.name, 400]);
        }
        expect(await stored()).toEqual(before);
        const seen: Record<string, number> = {};
        for (const route of WRITES) seen[route.name] = (await ask(route, w.T1, { person: 'clerk' })).status;
        expect(seen).toEqual({ 'PUT facts': 200, 'PUT profile': 200, 'POST entries': 201, 'POST entries/[entryId]/remove': 200 });
    });
});
