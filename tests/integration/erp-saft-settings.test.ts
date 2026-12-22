/**
 * The company's details and codes behind a SAF-T file, and who reaches the
 * routes that read and write them (Inflect Business P19). The routes are read
 * from disk, so a new one is asked about here or fails here.
 */
import { readdirSync, readFileSync, statSync } from 'fs';
import { join } from 'path';
import { NextRequest } from 'next/server';
import { prismaTestClient } from '../helpers/db';
import { reasonOf, type LedgerPerson } from '../helpers/erp-ledger-fixture';
import { months, saftWorld } from '../helpers/erp-saft-world';
import { address, saftProfile } from '../helpers/erp-saft-files';
import type { AssetBook } from '../helpers/erp-assets-fixture';
import { runInTenantContext } from '@/lib/db-context';
import { generateApiKey } from '@/lib/auth/api-key-auth';
import { getErpSaftParty, getErpSaftProfile, listErpSaftParties, saveErpSaftParty, saveErpSaftProfile } from '@/app-layer/usecases/erp/saft/profile';
import { listErpSaftMappings, setErpSaftMappings } from '@/app-layer/usecases/erp/saft/mappings';

let mockSignedIn: { userId: string; email: string } | null = null;
jest.mock('@/lib/auth', () => {
    const actual = jest.requireActual('@/lib/auth');
    return { ...actual, getSessionOrThrow: async () => mockSignedIn ?? actual.getSessionOrThrow() };
});

const prisma = prismaTestClient();
jest.setTimeout(300_000);
const s = saftWorld(prisma, 'erpsaftset');
let book: AssetBook;
let customerId: string;
let abroadId: string;
const keys: Record<string, string> = {};

beforeAll(async () => {
    await s.w.setUp();
    book = await s.openBook('SS1', '999999995', months(2026, 2));
    customerId = await s.t.customer('Иван Петров', 'BG', null);
    abroadId = await s.t.customer('Muster GmbH', 'DE', '123456788');
    for (const [tenant, person] of [[s.w.T1, 'owner'], [s.w.T3, 'owner3']] as const) {
        const { plaintext, keyHash, keyPrefix } = generateApiKey();
        await prisma.tenantApiKey.create({ data: { tenantId: tenant, name: `saft-${tenant}`, keyPrefix, keyHash, scopes: ['*'], createdById: s.w.user[person] } });
        keys[tenant] = plaintext;
    }
});
afterAll(async () => {
    await prisma.tenantApiKey.deleteMany({ where: { tenantId: { in: [s.w.T1, s.w.T3] } } });
    await s.tearDown();
    await prisma.$disconnect();
});

/** What was refused about a field. */
const fieldOf = async (p: Promise<unknown>) => {
    try { await p; } catch (e) { return (e as { details?: { field?: string; code?: string } }).details; }
    return null;
};
const auditText = async (action: string) => JSON.stringify(await prisma.auditLog.findMany({ where: { tenantId: s.w.T1, action }, select: { details: true, detailsJson: true, diffJson: true }, take: 50 }));

describe('the company', () => {
    it('is stated in revisions: the same again changes nothing, and a stale page is refused', async () => {
        const clerk = await s.t.as('clerk');
        expect((await getErpSaftProfile(await s.t.as('reader'), { bookId: book.bookId }))).toMatchObject({ details: null, can: { edit: false } });
        const first = await saveErpSaftProfile(clerk, { bookId: book.bookId, expectedRevision: 0, profile: saftProfile() });
        expect(first).toMatchObject({ revision: 1, replayed: false });
        expect(await saveErpSaftProfile(clerk, { bookId: book.bookId, expectedRevision: 0, profile: saftProfile() })).toMatchObject({ revision: 1, replayed: true });
        const moved = saftProfile({ address: address('Пловдив') });
        expect(await reasonOf(saveErpSaftProfile(clerk, { bookId: book.bookId, expectedRevision: 0, profile: moved }))).toBe('ERP_STALE_VERSION');
        expect(await saveErpSaftProfile(clerk, { bookId: book.bookId, expectedRevision: 1, profile: moved })).toMatchObject({ revision: 2 });
        expect((await getErpSaftProfile(clerk, { bookId: book.bookId })).details).toMatchObject({ revision: 2, profile: { address: { city: 'Пловдив' } } });
        expect(await prisma.erpSaftProfile.count({ where: { bookId: book.bookId } })).toBe(2);
    });

    it('is cleaned before it is checked, kept encrypted, and named in no audit row', async () => {
        const clerk = await s.t.as('clerk');
        const contact = { firstName: '<b>Мария</b>', lastName: 'Стоянова', telephone: '+359 2 000 0000', email: 'maria@example.test' };
        const saved = await saveErpSaftProfile(clerk, { bookId: book.bookId, expectedRevision: 2, profile: saftProfile({ contact }) });
        expect(saved.profile.contact.firstName).toBe('Мария');
        expect(await fieldOf(saveErpSaftProfile(clerk, { bookId: book.bookId, expectedRevision: 3, profile: saftProfile({ companyName: '<i></i>' }) }))).toMatchObject({ field: 'companyName', code: 'REQUIRED' });
        const [{ stored }] = await prisma.$queryRaw<Array<{ stored: string }>>`SELECT "saftProfileJson" AS stored FROM "ErpSaftProfile" WHERE "bookId" = ${book.bookId} AND revision = 3`;
        expect(stored).toMatch(/^v[12]:/);
        expect(await auditText('ERP_SAFT_PROFILE_SAVED')).not.toMatch(/Стоянова|maria@/);
    });
});

describe('a customer', () => {
    const inBulgaria = (identifier: { kind: string; value: string | null }) => ({ address: address(), identifier, related: false });

    it('gives a personal number once: afterwards it is shown by its last digits, and sent back so it stays', async () => {
        const clerk = await s.t.as('clerk');
        const save = (expectedRevision: number, details: unknown) => saveErpSaftParty(clerk, { bookId: book.bookId, partyKind: 'CUSTOMER', partyId: customerId, expectedRevision, details });
        expect(await fieldOf(save(0, inBulgaria({ kind: 'PERSON_BG', value: '0000000001' })))).toMatchObject({ reason: 'ERP_FIELD_INVALID' });
        // A made-up number that only passes the arithmetic of one.
        await save(0, inBulgaria({ kind: 'PERSON_BG', value: '0041010002' }));
        const shown = await getErpSaftParty(clerk, { bookId: book.bookId, partyKind: 'CUSTOMER', partyId: customerId });
        const masked = shown.details?.identifier.value as string;
        expect(masked).toMatch(/0002$/);
        expect(masked).not.toBe('0041010002');
        const again = await save(1, { ...inBulgaria({ kind: 'PERSON_BG', value: masked }), address: address('Варна') });
        expect(again).toMatchObject({ revision: 2, replayed: false });
        const row = await runInTenantContext(clerk, (db) => db.erpSaftParty.findFirstOrThrow({ where: { bookId: book.bookId, partyId: customerId, revision: 2 } }));
        expect(JSON.parse(row.saftPartyJson)).toMatchObject({ identifier: { kind: 'PERSON_BG', value: '0041010002' }, address: { city: 'Варна' } });
        expect(await auditText('ERP_SAFT_PARTY_SAVED')).not.toMatch(/0041010002|Петров|Варна/);
    });

    it('is listed with whether the file has what it needs', async () => {
        const { items } = await listErpSaftParties(await s.t.as('reader'), { bookId: book.bookId, partyKind: 'CUSTOMER' });
        expect(items.map((i) => [i.partyId, i.complete]).sort()).toEqual([[customerId, true], [abroadId, false]].sort());
        expect(await reasonOf(getErpSaftParty(await s.t.as('reader'), { bookId: book.bookId, partyKind: 'SUPPLIER', partyId: customerId }))).not.toBeNull();
    });
});

describe('the codes', () => {
    it('are suggested and never set by themselves', async () => {
        const { items } = await listErpSaftMappings(await s.t.as('reader'), { bookId: book.bookId, mappingKind: 'ACCOUNT', limit: 100 });
        const bank = items.find((i) => i.sourceKey === '503');
        expect(bank).toMatchObject({ targetCode: null, revision: 0, suggestion: { targetCode: '503' } });
        expect(await prisma.erpSaftMapping.count({ where: { bookId: book.bookId } })).toBe(0);
    });

    it('are set all together or not at all', async () => {
        const clerk = await s.t.as('clerk');
        const set = (...changes: Array<{ sourceKey: string; targetCode: string | null; expectedRevision: number }>) => setErpSaftMappings(clerk, { bookId: book.bookId, mappingKind: 'ACCOUNT', changes });
        const good = { sourceKey: '503', targetCode: '503', expectedRevision: 0 };
        expect(await reasonOf(set(good, { sourceKey: '101', targetCode: '99999', expectedRevision: 0 }))).toBe('ERP_SAFT_CODE_UNKNOWN');
        expect(await reasonOf(set(good, { sourceKey: 'NONE', targetCode: '101', expectedRevision: 0 }))).toBe('ERP_SAFT_SOURCE_UNKNOWN');
        expect(await fieldOf(set(good, good))).toMatchObject({ field: 'changes' });
        expect(await prisma.erpSaftMapping.count({ where: { bookId: book.bookId } })).toBe(0);

        await set(good);
        expect(await reasonOf(set({ sourceKey: '101', targetCode: '101', expectedRevision: 0 }, { ...good, targetCode: '501' }))).toBe('ERP_STALE_VERSION');
        await set({ sourceKey: '503', targetCode: null, expectedRevision: 1 });
        const after = await listErpSaftMappings(clerk, { bookId: book.bookId, mappingKind: 'ACCOUNT', limit: 100 });
        expect(after.items.find((i) => i.sourceKey === '503')).toMatchObject({ targetCode: null, revision: 2 });
        expect(await prisma.erpSaftMapping.count({ where: { bookId: book.bookId } })).toBe(2);
    });
});

// ─── Who reaches a route ───────────────────────────────────────────────

const ROOT = join(process.cwd(), 'src/app/api/t/[tenantSlug]/erp/filings/saft');
const routeFiles = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? routeFiles(path) : name === 'route.ts' ? [path] : [];
});
const ROUTES = routeFiles(ROOT).flatMap((file) =>
    [...readFileSync(file, 'utf8').matchAll(/export const (GET|POST|PUT|PATCH|DELETE)\b/g)].map((m) => ({ name: `${m[1]} ${file.slice(ROOT.length + 1, -'/route.ts'.length)}`, method: m[1], file })));
type SaftRoute = (typeof ROUTES)[number];

const QUERY: Record<string, () => string> = {
    'GET profile': () => `bookId=${book.bookId}`, 'GET parties': () => `bookId=${book.bookId}&partyKind=CUSTOMER`, 'GET parties/[partyId]': () => `bookId=${book.bookId}&partyKind=CUSTOMER`,
    'GET mappings': () => `bookId=${book.bookId}&mappingKind=UNIT`, 'GET units': () => 'words=kg', 'GET readiness': () => `bookId=${book.bookId}&periodLabel=2026-01`,
};
const BODY: Record<string, () => Record<string, unknown>> = {
    'PUT profile': () => ({ bookId: book.bookId, expectedRevision: 3, profile: saftProfile({ address: address('Русе') }) }),
    'PUT parties/[partyId]': () => ({ bookId: book.bookId, partyKind: 'CUSTOMER', expectedRevision: 2, details: { address: address('Русе'), identifier: { kind: 'PERSON_BG', value: '0041010002' }, related: false } }),
    'PUT mappings': () => ({ bookId: book.bookId, mappingKind: 'ACCOUNT', changes: [{ sourceKey: '101', targetCode: '101', expectedRevision: 0 }] }),
};
type Handler = (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;

async function ask(route: SaftRoute, tenant: string, as: { person: LedgerPerson } | { key: string }, extra: Record<string, unknown> = {}) {
    const headers = new Headers();
    if ('key' in as) headers.set('authorization', `Bearer ${as.key}`);
    else mockSignedIn = { userId: s.w.user[as.person], email: `${as.person}@example.test` };
    const body = route.method === 'GET' ? undefined : JSON.stringify({ ...BODY[route.name](), ...extra });
    if (body) headers.set('content-type', 'application/json');
    const path = route.name.slice(route.method.length + 1).replace('[partyId]', customerId);
    const query = route.method === 'GET' ? `?${QUERY[route.name]()}` : '';
    try {
        const handler = ((await import(route.file)) as Record<string, Handler>)[route.method];
        return await handler(new NextRequest(`http://localhost/api/t/${tenant}/erp/filings/saft/${path}${query}`, { method: route.method, headers, body }), { params: Promise.resolve({ tenantSlug: tenant, partyId: customerId }) });
    } finally {
        mockSignedIn = null;
    }
}
const kept = async () => [
    await prisma.erpSaftProfile.count({ where: { tenantId: s.w.T1 } }), await prisma.erpSaftParty.count({ where: { tenantId: s.w.T1 } }), await prisma.erpSaftMapping.count({ where: { tenantId: s.w.T1 } }),
];

describe('who reaches a SAF-T route', () => {
    it('asks about every route on disk, and a reader reads each one', async () => {
        expect(ROUTES.map((r) => r.name).sort()).toEqual([...Object.keys(QUERY), ...Object.keys(BODY)].sort());
        for (const route of ROUTES.filter((r) => r.method === 'GET')) expect([route.name, (await ask(route, s.w.T1, { person: 'reader' })).status]).toEqual([route.name, 200]);
    });

    it('gives a workspace without ERP a 404 from each, signed in or by key', async () => {
        const seen: string[] = [];
        for (const route of ROUTES) {
            for (const as of [{ person: 'owner3' as const }, { key: keys[s.w.T3] }]) {
                const { status } = await ask(route, s.w.T3, as);
                if (status !== 404) seen.push(`${route.name} ${status}`);
            }
        }
        expect(seen).toEqual([]);
    });

    it('refuses a reader and a key every write with a record of it, and a field it does not take', async () => {
        const before = await kept();
        const denials = () => prisma.auditLog.count({ where: { tenantId: s.w.T1, action: 'AUTHZ_DENIED' } });
        for (const route of ROUTES.filter((r) => r.method !== 'GET')) {
            for (const who of [{ person: 'reader' as const }, { key: keys[s.w.T1] }]) {
                const rows = await denials();
                expect([route.name, (await ask(route, s.w.T1, who)).status, (await denials()) - rows]).toEqual([route.name, 403, 1]);
            }
            expect([route.name, (await ask(route, s.w.T1, { person: 'owner' }, { tenantId: s.w.T3 })).status]).toEqual([route.name, 400]);
        }
        expect(await kept()).toEqual(before);
        for (const route of ROUTES.filter((r) => r.method !== 'GET')) expect([route.name, (await ask(route, s.w.T1, { person: 'clerk' })).status]).toEqual([route.name, 200]);
        expect(await kept()).toEqual(before.map((n) => n + 1));
    });
});
