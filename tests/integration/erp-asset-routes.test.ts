/**
 * Who reaches a fixed-asset route (Inflect Business P18.1). The routes are
 * read from disk, so a new one is asked about here or fails here. A workspace
 * without ERP gets 404 from each, a reader reads and writes nothing, and an
 * act that needs a person or a second one refuses a key and a clerk.
 */
import { readdirSync, readFileSync, statSync } from 'fs';
import { join } from 'path';
import { NextRequest } from 'next/server';
import { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, type LedgerPerson } from '../helpers/erp-ledger-fixture';
import { assetWorld, type AssetBook } from '../helpers/erp-assets-fixture';
import { generateApiKey } from '@/lib/auth/api-key-auth';
import { prepareErpDepreciation } from '@/app-layer/usecases/erp/assets/depreciation';

/** The person a request is signed in as; `null` leaves the API key to answer. */
let mockSignedIn: { userId: string; email: string } | null = null;
jest.mock('@/lib/auth', () => {
    const actual = jest.requireActual('@/lib/auth');
    return { ...actual, getSessionOrThrow: async () => mockSignedIn ?? actual.getSessionOrThrow() };
});
jest.mock('@/lib/storage/av-scan', () => {
    const actual = jest.requireActual('@/lib/storage/av-scan');
    return { ...actual, scanBuffer: async () => ({ status: 'CLEAN', engine: 'test', durationMs: 1 }) };
});

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);
const w = ledgerWorld(prisma, 'erpassetr', { explicitT1: true });
const a = assetWorld(prisma, w);
const keys: Record<string, string> = {};
let book: AssetBook;
let activeId = '';
let waitingId = '';
let eventId = '';
let runId = '';

const ROOT = join(process.cwd(), 'src/app/api/t/[tenantSlug]/erp/books/[bookId]');
const APPROVALS = [
    'POST assets/[assetId]/approve', 'POST assets/[assetId]/reject', 'POST assets/[assetId]/events/[eventId]/approve', 'POST assets/[assetId]/events/[eventId]/reject',
    'POST depreciation/[runId]/approve',
];

function routeFiles(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) return routeFiles(path);
        return name === 'route.ts' ? [path] : [];
    });
}

interface AssetRoute {
    readonly name: string;
    readonly method: string;
    readonly file: string;
}
const ROUTES: AssetRoute[] = ['assets', 'depreciation'].flatMap((part) => routeFiles(join(ROOT, part))).flatMap((file) =>
    [...readFileSync(file, 'utf8').matchAll(/export const (GET|POST|PUT|PATCH|DELETE)\b/g)].map((m) => ({
        name: `${m[1]} ${file.slice(ROOT.length + 1, -'/route.ts'.length)}`, method: m[1], file,
    }))).sort((x, y) => x.name.localeCompare(y.name));
const READS = ROUTES.filter((r) => r.method === 'GET');
const WRITES = ROUTES.filter((r) => r.method !== 'GET');

const QUERY: Record<string, string> = { 'GET assets/export': 'periodCode=2026-01', 'GET assets/roll-forward': 'fromPeriod=2026-01' };
/** A body each write accepts, so a refusal is about the person and never about the form. */
const BODY: Record<string, () => Record<string, unknown>> = {
    'POST assets': () => ({
        commandId: a.cmd(), label: 'Laptop', classId: book.classId, source: { kind: 'OPENING', openingPeriod: '2026-01' }, reference: 'INV-9', acquiredOn: '2025-01-10', inServiceOn: '2025-01-10',
        components: [{ label: 'Laptop', cost: '10.00', lifeMonths: 6 }],
    }),
    'POST assets/classes': () => ({
        code: 'NEW', label: 'New', usefulLifeMonths: 12, taxCategory: 'IV', costAccount: '204', accumulatedAccount: '2414', expenseAccount: '603', impairmentAccount: '608', gainAccount: '709', lossAccount: '609',
    }),
    'PATCH assets/classes/[classId]': () => ({ expectedVersion: 1, label: 'Renamed' }),
    'POST assets/[assetId]/submit': () => ({ expectedVersion: 1 }),
    'POST assets/[assetId]/withdraw': () => ({ expectedVersion: 2, closedCode: 'DUPLICATE' }),
    'POST assets/[assetId]/reject': () => ({ expectedVersion: 2, closedCode: 'DUPLICATE' }),
    'POST assets/[assetId]/approve': () => ({ expectedVersion: 2 }),
    'POST assets/[assetId]/events': () => ({ commandId: a.cmd(), effectiveOn: '2026-03-10', reference: 'PROT-2', change: { kind: 'DISPOSAL', proceeds: '0' } }),
    'POST assets/[assetId]/events/[eventId]/approve': () => ({ expectedVersion: 1 }),
    'POST assets/[assetId]/events/[eventId]/reject': () => ({ expectedVersion: 1, closedCode: 'DUPLICATE' }),
    'POST assets/[assetId]/events/[eventId]/withdraw': () => ({ expectedVersion: 1, closedCode: 'DUPLICATE' }),
    'POST depreciation': () => ({ commandId: a.cmd(), periodCode: '2026-02' }),
    'POST depreciation/[runId]/approve': () => ({ expectedVersion: 1 }),
    'POST depreciation/[runId]/discard': () => ({ expectedVersion: 1, closedCode: 'DUPLICATE' }),
};

type Handler = (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;

async function ask(route: AssetRoute, tenant: string, as: { person: LedgerPerson } | { key: string }, extra: Record<string, unknown> = {}) {
    // An event is asked about the asset it belongs to; the other steps about the one waiting.
    const assetId = route.name.includes('/events') || route.method === 'GET' ? activeId : waitingId;
    const params: Record<string, string> = { tenantSlug: tenant, bookId: book.bookId, classId: book.classId, assetId, eventId, runId };
    const path = route.name.slice(route.method.length + 1).replace(/\[(\w+)\]/g, (_, key: string) => params[key]);
    const headers = new Headers();
    if ('key' in as) headers.set('authorization', `Bearer ${as.key}`);
    else mockSignedIn = { userId: w.user[as.person], email: `${as.person}@example.test` };
    const body = route.method === 'GET' ? undefined : JSON.stringify({ ...BODY[route.name](), ...extra });
    if (body) headers.set('content-type', 'application/json');
    const query = QUERY[route.name];
    const handler = ((await import(route.file)) as Record<string, Handler>)[route.method];
    try {
        const url = `http://localhost/api/t/${tenant}/erp/books/${book.bookId}/${path}${query ? `?${query}` : ''}`;
        return await handler(new NextRequest(url, { method: route.method, headers, body }), { params: Promise.resolve(params) });
    } finally {
        mockSignedIn = null;
    }
}

/** What T1 holds in the register, versions included, to show that a refused act wrote nothing. */
async function counts() {
    const where = { where: { tenantId: w.T1 } };
    const sum = { ...where, _sum: { version: true }, _count: true } as const;
    return {
        classes: await prisma.erpAssetClass.aggregate(sum), assets: await prisma.fixedAsset.aggregate(sum), events: await prisma.fixedAssetEvent.aggregate(sum),
        runs: await prisma.erpDepreciationRun.aggregate(sum), journals: await prisma.erpJournal.count(where),
    };
}
const denials = () => prisma.auditLog.count({ where: { tenantId: w.T1, action: 'AUTHZ_DENIED' } });

beforeAll(async () => {
    await w.setUp();
    book = await a.openAssetBook('RTE', '200000631', ['2026-01', '2026-02', '2026-03']);
    activeId = (await a.owned(book, '2026-01-10', 120_000)).id;
    const second = await a.bill(book, '2026-01-11', 50_000);
    waitingId = (await a.submitted(book, a.draftOf(book, second.id, '2026-01-11', 50_000))).id;
    eventId = (await a.propose(book, activeId, '2026-02-01', { kind: 'TRANSFER', shares: [{ costCenter: 'CC-A', shareBp: 10_000 }] })).id;
    runId = (await prepareErpDepreciation(await a.as('clerk'), book.bookId, { commandId: a.cmd(), periodCode: '2026-01' })).id;
    for (const [tenant, person] of [[w.T1, 'owner'], [w.T3, 'owner3']] as const) {
        const { plaintext, keyHash, keyPrefix } = generateApiKey();
        await prisma.tenantApiKey.create({ data: { tenantId: tenant, name: `erpassetr-${tenant}`, keyPrefix, keyHash, scopes: ['*'], createdById: w.user[person] } });
        keys[tenant] = plaintext;
    }
});

afterAll(async () => {
    await w.tearDown([...a.tables(), (q) => prisma.tenantApiKey.deleteMany(q)]);
    await prisma.$disconnect();
});

describe('who reaches a fixed-asset route', () => {
    it('asks about every route on disk, and a reader reads each one', async () => {
        expect(ROUTES).toHaveLength(22);
        expect(WRITES.map((r) => r.name).sort()).toEqual(Object.keys(BODY).sort());
        const seen: Record<string, number> = {};
        for (const route of READS) seen[route.name] = (await ask(route, w.T1, { person: 'reader' })).status;
        expect(seen).toEqual(Object.fromEntries(READS.map((r) => [r.name, 200])));
    });

    it('gives a workspace without ERP a 404 from each, signed in or by key', async () => {
        const before = await counts();
        const seen: string[] = [];
        for (const route of ROUTES) {
            for (const as of [{ person: 'owner3' as const }, { key: keys[w.T3] }]) {
                const { status } = await ask(route, w.T3, as);
                if (status !== 404) seen.push(`${route.name} ${'key' in as ? 'key' : 'person'} ${status}`);
            }
        }
        expect(seen).toEqual([]);
        expect(await counts()).toEqual(before);
    });

    it('refuses a reader and a key every write, and a clerk every approval, with a record of it', async () => {
        const before = await counts();
        for (const route of WRITES) {
            const as: Array<{ person: LedgerPerson } | { key: string }> = [{ person: 'reader' }, { key: keys[w.T1] }];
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
        for (const route of WRITES) {
            expect([route.name, (await ask(route, w.T1, { person: 'owner' }, { tenantId: w.T3 })).status]).toEqual([route.name, 400]);
        }
        expect(await counts()).toEqual(before);
    });

    it('exports the register as a file of the month asked for', async () => {
        const res = await ask(ROUTES.find((r) => r.name === 'GET assets/export') as AssetRoute, w.T1, { person: 'reader' });
        expect(res.headers.get('content-type')).toContain('text/csv');
        expect((await res.text()).trim().split('\n')).toHaveLength(2);
    });
});
