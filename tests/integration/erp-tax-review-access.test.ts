/**
 * The hardening review of the VAT return and VIES (Inflect Business P17.H):
 * who reaches a tax route, what two people pressing at once leave behind, and
 * what the database refuses by itself. The routes are read from disk, so a
 * new one is reviewed or fails here. The figures, НАП's answers and dates are
 * in erp-tax-review.test.ts. Synthetic companies and numbers only.
 */
import { readdirSync, readFileSync, statSync } from 'fs';
import { join } from 'path';
import { NextRequest } from 'next/server';
import { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf, type LedgerPerson } from '../helpers/erp-ledger-fixture';
import { FILER, taxWorld, type TaxBook, type TaxService } from '../helpers/erp-tax-fixture';
import { generateApiKey } from '@/lib/auth/api-key-auth';
import { runInTenantContext } from '@/lib/db-context';
import { ERP_MANIFEST } from '@/lib/modules/erp/manifest';
import { decideErpTaxSource } from '@/app-layer/usecases/erp/tax-entries';
import {
    approveErpTaxPackage, generateErpTaxPackage, getErpTaxPackage, returnErpTaxPackage, submitErpTaxPackage, withdrawErpTaxPackage,
} from '@/app-layer/usecases/erp/tax-packages';
import { recordErpTaxProcessingDecision, recordErpTaxReceipt } from '@/app-layer/usecases/erp/tax-filings';
import { createErpFiling, handOffErpFiling, recordErpFilingOutcome } from '@/app-layer/usecases/erp/filings';
import { getErpTaxRules } from '@/app-layer/usecases/erp/tax-rules';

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
const w = ledgerWorld(prisma, 'erptaxa');
const t = taxWorld(prisma, w);

const YEAR = ['2026-01', '2026-02', '2026-03', '2026-04', '2026-05', '2026-06', '2026-07', '2026-08', '2026-09', '2026-10'];
const SHA = 'a'.repeat(64);
const keys: Record<string, string> = {};
let access: TaxBook;
let approvedId = '';
let draftId = '';
let entryId = '';
let rulesHash = '';

// ─── The routes, as they are on disk ──────────────────────────────────────

const ROOT = join(process.cwd(), 'src/app/api/t/[tenantSlug]/erp/tax');

function routeFiles(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) return routeFiles(path);
        return name === 'route.ts' ? [path] : [];
    });
}

interface TaxRoute {
    /** `POST packages/[packageId]/submit` */
    readonly name: string;
    readonly method: string;
    readonly file: string;
}
const ROUTES: TaxRoute[] = routeFiles(ROOT).flatMap((file) =>
    [...readFileSync(file, 'utf8').matchAll(/export const (GET|POST|PUT|PATCH|DELETE)\b/g)].map((m) => ({
        name: `${m[1]} ${file.slice(ROOT.length + 1, -'/route.ts'.length)}`, method: m[1], file,
    }))).sort((a, b) => a.name.localeCompare(b.name));
const READS = ROUTES.filter((r) => r.method === 'GET');
const WRITES = ROUTES.filter((r) => r.method !== 'GET');

/** The query each read asks for; the rest take none. */
const QUERY: Record<string, () => string> = {
    'GET packages': () => `bookId=${access.bookId}`,
    'GET entries': () => `bookId=${access.bookId}`,
    'GET rules': () => `bookId=${access.bookId}&periodCode=2026-01`,
    'GET sources': () => `bookId=${access.bookId}&periodCode=2026-01`,
    'GET coefficients': () => `bookId=${access.bookId}`,
    'GET filer-profile': () => `bookId=${access.bookId}`,
    'GET approver-setting': () => `bookId=${access.bookId}`,
};

/** A body each write accepts, so a refusal is about the person and never about the form. */
const BODY: Record<string, () => Record<string, unknown>> = {
    'POST packages': () => ({ bookId: access.bookId, service: 'VAT_RETURN', periodCode: '2026-03', commandId: t.cmd() }),
    'POST packages/[packageId]/signoffs': () => ({ expectedVersion: 1, groupCode: 'TIMING', differenceMinor: 1, signoffCode: 'NOT_YET_POSTED' }),
    'POST packages/[packageId]/withdraw': () => ({ expectedVersion: 1, code: 'OTHER' }),
    'POST packages/[packageId]/submit': () => ({ expectedVersion: 1 }),
    'POST packages/[packageId]/decision': () => ({ expectedVersion: 1, outcome: 'APPROVE' }),
    'POST packages/[packageId]/receipts': () => ({
        expectedVersion: 1, incomingNumber: 'NAP-A-1', receivedAt: new Date().toISOString(), acquisition: 'PORTAL', commandId: t.cmd(),
    }),
    'POST packages/[packageId]/processing-decisions': () => ({
        expectedVersion: 1, outcome: 'ACCEPTED', decidedAt: new Date().toISOString(), acquisition: 'PORTAL', commandId: t.cmd(),
    }),
    'PUT approver-setting': () => ({ bookId: access.bookId, secondApprover: false, expectedRevision: 0 }),
    'PUT filer-profile': () => ({ bookId: access.bookId, expectedRevision: 1, filer: FILER }),
    'POST rules/reviews': () => ({ bookId: access.bookId, periodCode: '2026-01', rulesetHash: rulesHash || SHA, reviewOutcome: 'REFUSED', opinionRef: 'Opinion X' }),
    'POST entries': () => ({
        bookId: access.bookId, commandId: t.cmd(), sourceKind: 'MANUAL', decision: 'INCLUDE', subject: 'Проба', supportRef: 'Memo X',
        manual: {
            register: 'SALES', documentCode: '01', documentNumber: '9100000001', documentDay: '2026-04-10', taxPointDay: '2026-04-10',
            counterparty: { legalName: 'Партньор ООД', countryCode: 'BG', vatNumber: 'BG123456789' }, lines: [{ taxCode: 'OUT_DOM_20', base: '10.00', vat: '2.00' }],
        },
    }),
    'POST entries/[entryId]/decision': () => ({ expectedVersion: 1, outcome: 'ACCEPT' }),
    'POST coefficients': () => ({ bookId: access.bookId, taxYear: 2026, coefficientBp: 5000, calculationRef: 'Calc X' }),
};

type Handler = (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;

async function ask(route: TaxRoute, tenant: string, as: { person: LedgerPerson } | { key: string }, packageId = approvedId) {
    const params: Record<string, string> = { tenantSlug: tenant, packageId, entryId, fileKind: 'DEKLAR', box: '01' };
    const path = route.name.slice(route.method.length + 1).replace(/\[(\w+)\]/g, (_, key: string) => params[key]);
    const headers = new Headers();
    if ('key' in as) headers.set('authorization', `Bearer ${as.key}`);
    else mockSignedIn = { userId: w.user[as.person], email: `${as.person}@example.test` };
    const body = route.method === 'GET' ? undefined : JSON.stringify(BODY[route.name]());
    if (body) headers.set('content-type', 'application/json');
    const query = QUERY[route.name]?.();
    const handler = ((await import(route.file)) as Record<string, Handler>)[route.method];
    try {
        const req = new NextRequest(`http://localhost/api/t/${tenant}/erp/tax/${path}${query ? `?${query}` : ''}`, { method: route.method, headers, body });
        const res = await handler(req, { params: Promise.resolve(params) });
        const json = (await res.clone().json().catch(() => null)) as { error?: { details?: { reason?: string } } } | null;
        return { status: res.status, reason: json?.error?.details?.reason ?? null };
    } finally {
        mockSignedIn = null;
    }
}

/** What T1 holds in every tax table, to show that a refused act wrote nothing. */
async function counts() {
    const where = { where: { tenantId: w.T1 } };
    return {
        packages: await prisma.erpTaxPackage.count(where), files: await prisma.erpTaxPackageFile.count(where), events: await prisma.erpTaxPackageEvent.count(where),
        signoffs: await prisma.erpTaxBridgeSignoff.count(where), entries: await prisma.erpTaxEntry.count(where), filers: await prisma.erpTaxFilerProfile.count(where),
        reviews: await prisma.erpTaxRulesetReview.count(where), coefficients: await prisma.erpTaxCoefficient.count(where), approverSettings: await prisma.erpTaxApproverSetting.count(where),
        versions: (await prisma.erpTaxPackage.aggregate({ ...where, _sum: { version: true } }))._sum.version,
    };
}
const denials = (tenantId: string) => prisma.auditLog.count({ where: { tenantId, action: 'AUTHZ_DENIED' } });

beforeAll(async () => {
    await w.setUp();
    access = await t.openTaxBook('ACC', '200000701', YEAR);
    const typed = await t.classify(access, 'MANUAL', '', '', {
        sourceId: undefined, lines: undefined, subject: 'Проба', supportRef: 'Memo 1',
        manual: {
            register: 'SALES', documentCode: '01', documentNumber: '9000000001', documentDay: '2026-01-10', taxPointDay: '2026-01-10',
            counterparty: { legalName: 'Партньор ООД', countryCode: 'BG', vatNumber: 'BG123456789' }, lines: [{ taxCode: 'OUT_DOM_20', baseMinor: 1000, vatMinor: 200 }],
        },
    });
    entryId = typed.id;
    approvedId = (await t.approved(access, 'VAT_RETURN', '2026-01')).id;
    draftId = (await t.generate(access, 'VAT_RETURN', '2026-02')).id;
    rulesHash = (await getErpTaxRules(await t.as('owner'), { bookId: access.bookId, periodCode: '2026-01' })).hash;
    for (const [tenant, person] of [[w.T1, 'owner'], [w.T3, 'owner3']] as const) {
        const { plaintext, keyHash, keyPrefix } = generateApiKey();
        await prisma.tenantApiKey.create({ data: { tenantId: tenant, name: `erptaxa-${tenant}`, keyPrefix, keyHash, scopes: ['*'], createdById: w.user[person] } });
        keys[tenant] = plaintext;
    }
});

afterAll(async () => {
    await w.tearDown([...t.tables(), (q) => prisma.tenantApiKey.deleteMany(q)]);
    await prisma.$disconnect();
});

describe('who reaches a tax route', () => {
    test('the routes on disk are the ones reviewed here, and an owner reads every one', async () => {
        expect(ROUTES.length).toBeGreaterThanOrEqual(22);
        expect(WRITES.map((r) => r.name).sort()).toEqual(Object.keys(BODY).sort());
        const seen: Record<string, number> = {};
        for (const route of READS) seen[route.name] = (await ask(route, w.T1, { person: 'owner' })).status;
        expect(seen).toEqual(Object.fromEntries(READS.map((r) => [r.name, 200])));
    });

    test('a workspace without ERP gets 404 from every route, signed in or by key', async () => {
        const before = await counts();
        const seen: string[] = [];
        for (const route of ROUTES) {
            for (const as of [{ person: 'owner3' as const }, { key: keys[w.T3] }]) {
                const res = await ask(route, w.T3, as);
                if (res.status !== 404) seen.push(`${route.name} ${'key' in as ? 'key' : 'person'} ${res.status} ${res.reason}`);
            }
        }
        expect(seen).toEqual([]);
        expect(await counts()).toEqual(before);
    });

    test('a reader writes nothing: every write is a 403 with exactly one AUTHZ_DENIED row', async () => {
        const before = await counts();
        for (const route of WRITES) {
            const rows = await denials(w.T1);
            const res = await ask(route, w.T1, { person: 'reader' });
            expect([route.name, res.status, (await denials(w.T1)) - rows]).toEqual([route.name, 403, 1]);
        }
        expect(await counts()).toEqual(before);
    });

    test('a reader sees the figures, but never the files or the filer: they carry a personal number', async () => {
        const seen: Record<string, number> = {};
        for (const route of READS) seen[route.name] = (await ask(route, w.T1, { person: 'reader' })).status;
        const closed = ['GET filer-profile', 'GET packages/[packageId]/files/[fileKind]'];
        expect(seen).toEqual(Object.fromEntries(READS.map((r) => [r.name, closed.includes(r.name) ? 403 : 200])));
    });

    test('an API key with every scope signs, approves and files nothing: those are a person\'s acts', async () => {
        const before = await counts();
        for (const route of WRITES) {
            const rows = await denials(w.T1);
            const res = await ask(route, w.T1, { key: keys[w.T1] });
            expect([route.name, res.status, res.reason, (await denials(w.T1)) - rows]).toEqual([route.name, 403, 'ERP_PERSON_REQUIRED', 1]);
        }
        const file = READS.find((r) => r.name.includes('[fileKind]')) as TaxRoute;
        expect((await ask(file, w.T1, { key: keys[w.T1] })).status).toBe(403);
        expect(await counts()).toEqual(before);
    });

    test('another workspace\'s book, package and entry are not there', async () => {
        const before = await counts();
        const seen: string[] = [];
        for (const route of ROUTES) {
            const foreign = await ask(route, w.T2, { person: 'owner2' });
            if (foreign.status !== 404) seen.push(`${route.name} ${foreign.status} ${foreign.reason}`);
        }
        expect(seen).toEqual([]);
        // The person is no member of T1 at all, so its address opens nothing either.
        for (const route of ROUTES) expect([route.name, [403, 404].includes((await ask(route, w.T1, { person: 'owner2' })).status)]).toEqual([route.name, true]);
        expect(await counts()).toEqual(before);
    });

    test('a permission lost between submission and approval is gone at approval', async () => {
        const draft = await t.generate(access, 'VAT_RETURN', '2026-05');
        const submitted = await submitErpTaxPackage(await t.as('clerk'), draft.id, { expectedVersion: draft.version });
        const decision = WRITES.find((r) => r.name === 'POST packages/[packageId]/decision') as TaxRoute;
        const body = BODY[decision.name];
        BODY[decision.name] = () => ({ expectedVersion: submitted.version, outcome: 'APPROVE' });
        const member = { tenantId: w.T1, userId: w.user.controller };
        try {
            await prisma.tenantMembership.updateMany({ where: member, data: { role: 'EDITOR' } });
            expect((await ask(decision, w.T1, { person: 'controller' }, draft.id)).status).toBe(403);
            await prisma.tenantMembership.updateMany({ where: member, data: { role: 'OWNER', status: 'DEACTIVATED' } });
            expect([401, 403, 404]).toContain((await ask(decision, w.T1, { person: 'controller' }, draft.id)).status);
            expect((await getErpTaxPackage(await t.as('owner'), draft.id)).package.packageStatus).toBe('PENDING_APPROVAL');
        } finally {
            await prisma.tenantMembership.updateMany({ where: member, data: { role: 'OWNER', status: 'ACTIVE' } });
        }
        expect((await ask(decision, w.T1, { person: 'controller' }, draft.id)).status).toBe(200);
        BODY[decision.name] = body;
    });

    test('nothing of a return is found by search, listed as an export or run as a job', async () => {
        // The palette's search reads items, orders, accounts and assets alone (tests/unit/erp/search-reads.test.ts).
        expect(ERP_MANIFEST.search).toEqual(['erp.search.quick']);
        expect(ERP_MANIFEST.jobs.filter((job) => /tax|vat|vies/i.test(typeof job === 'string' ? job : JSON.stringify(job)))).toEqual([]);
        const search = (await import('@/app/api/t/[tenantSlug]/search/route')) as unknown as Record<string, Handler>;
        for (const [tenant, person] of [[w.T1, 'owner'], [w.T3, 'owner3']] as const) {
            mockSignedIn = { userId: w.user[person], email: `${person}@example.test` };
            const res = await search.GET(new NextRequest(`http://localhost/api/t/${tenant}/search?q=9000000001`), { params: Promise.resolve({ tenantSlug: tenant }) });
            mockSignedIn = null;
            expect([res.status, ((await res.json()) as { hits: unknown[] }).hits]).toEqual([200, []]);
        }
    });

    test('ERP alone, without CRM, GRC or Audit, ran everything above; CRM stays closed to it', async () => {
        const accounts = (await import('@/app/api/t/[tenantSlug]/crm/accounts/route')) as unknown as Record<string, Handler>;
        mockSignedIn = { userId: w.user.owner, email: 'owner@example.test' };
        const res = await accounts.GET(new NextRequest(`http://localhost/api/t/${w.T1}/crm/accounts`), { params: Promise.resolve({ tenantSlug: w.T1 }) });
        mockSignedIn = null;
        expect(res.status).toBe(404);
    });
});

// ─── Two people at once ───────────────────────────────────────────────────

async function settle(...acts: Array<Promise<unknown>>) {
    const done = await Promise.allSettled(acts);
    return done.map((r) => {
        if (r.status === 'fulfilled') return 'ok';
        const e = r.reason as { status?: number; details?: { reason?: string } };
        return e.details?.reason ?? `unmapped ${e.status ?? String(r.reason)}`;
    });
}
const auditOf = (entity: string, action: string) => prisma.auditLog.count({ where: { tenantId: w.T1, entityId: entity, action } });

/** Hold the book's lock while `inside` runs, with `waiting` started first and made to queue. */
async function whileBookIsHeld(bookId: string, start: () => Promise<unknown>, inside: string, ...args: unknown[]) {
    let waiting: Promise<string> = Promise.resolve('');
    await prisma.$transaction(async (db) => {
        await db.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', `erp-book:${bookId}`);
        waiting = reasonOf(start());
        await new Promise((resolve) => setTimeout(resolve, 1500));
        await db.$executeRawUnsafe(inside, ...args);
    }, { timeout: 20_000 });
    return waiting;
}
const WITHDRAW_SQL = `UPDATE "ErpTaxPackage" SET "packageStatus" = 'WITHDRAWN', "closedCode" = 'OTHER', "closedAt" = now(), "version" = "version" + 1 WHERE "id" = $1`;
const APPROVE_SQL = `UPDATE "ErpTaxPackage" SET "packageStatus" = 'APPROVED', "approvedByUserId" = $2, "approvedAt" = now(), "packetHash" = $3, "version" = "version" + 1 WHERE "id" = $1`;

describe('two people at once', () => {
    let race: TaxBook;
    beforeAll(async () => { race = await t.openTaxBook('RACE', '200000702', YEAR); });

    async function pending(periodCode: string, book = race) {
        const draft = await t.generate(book, 'VAT_RETURN', periodCode);
        return submitErpTaxPackage(await t.as('clerk'), draft.id, { expectedVersion: draft.version });
    }
    const sale = async (book: TaxBook, periodCode: string, no: number) => decideErpTaxSource(await t.as('clerk'), {
        bookId: book.bookId, commandId: t.cmd(), sourceKind: 'MANUAL', decision: 'INCLUDE', subject: 'Продажба', supportRef: `Memo ${no}`,
        manual: {
            register: 'SALES', documentCode: '01', documentNumber: String(9_200_000_000 + no), documentDay: `${periodCode}-10`, taxPointDay: `${periodCode}-10`,
            counterparty: { legalName: 'Партньор ООД', countryCode: 'BG', vatNumber: 'BG123456789' }, lines: [{ taxCode: 'OUT_DOM_20', baseMinor: 1000, vatMinor: 200 }],
        },
    });

    test('two approvers: one approves, and one act is on the record', async () => {
        const p = await pending('2026-01');
        const seen = await settle(
            approveErpTaxPackage(await t.as('owner'), p.id, { expectedVersion: p.version }),
            approveErpTaxPackage(await t.as('controller'), p.id, { expectedVersion: p.version }),
        );
        expect(seen.filter((s) => s === 'ok')).toHaveLength(1);
        expect(seen.filter((s) => s !== 'ok')).toEqual([expect.stringMatching(/^ERP_(TAX_PACKAGE_STATE|STALE_VERSION)$/)]);
        expect(await auditOf(p.id, 'ERP_TAX_PACKAGE_APPROVED')).toBe(1);
        // Approve against return, and a double click by one person.
        const q = await pending('2026-02');
        const mixed = await settle(
            approveErpTaxPackage(await t.as('owner'), q.id, { expectedVersion: q.version }),
            returnErpTaxPackage(await t.as('controller'), q.id, { expectedVersion: q.version }),
        );
        expect(mixed.filter((s) => s === 'ok')).toHaveLength(1);
        const r = await pending('2026-03');
        const owner = await t.as('owner');
        const twice = await Promise.all([1, 2].map(() => approveErpTaxPackage(owner, r.id, { expectedVersion: r.version })));
        expect(twice.map((x) => x.replayed).sort()).toEqual([false, true]);
        expect(await auditOf(r.id, 'ERP_TAX_PACKAGE_APPROVED')).toBe(1);
    });

    test('approval against a new sale of the month: the sale is in no return it is missing from', async () => {
        const seen: string[] = [];
        const periodCode = '2026-01';
        for (const i of [0, 1, 2, 3, 4, 5]) {
            // A book each: a sale held in one month would stop the next month's return.
            const book = await t.openTaxBook(`SALE${i}`, `20000071${i}`, [periodCode]);
            const p = await pending(periodCode, book);
            const controller = await t.as('controller');
            const acts = [() => approveErpTaxPackage(controller, p.id, { expectedVersion: p.version }), () => sale(book, periodCode, i)];
            if (i % 2) acts.reverse();
            await settle(...acts.map((act) => act()));
            const after = await prisma.erpTaxPackage.findUniqueOrThrow({ where: { id: p.id } });
            const entry = await prisma.erpTaxEntry.findFirstOrThrow({ where: { tenantId: w.T1, bookId: book.bookId, documentNumber: String(9_200_000_000 + i) } });
            seen.push(`${after.packageStatus}/${entry.entryStatus}`);
        }
        // Approved first: the sale is late and waits. Typed first: the draft is void.
        for (const pair of seen) expect(['APPROVED/HELD', 'INVALIDATED/INCLUDED']).toContain(pair);
    });

    test('two people prepare one month: one package, and the other is told which', async () => {
        const [clerk, owner] = [await t.as('clerk'), await t.as('owner')];
        const ask2 = (ctx: typeof clerk, commandId = t.cmd()) => generateErpTaxPackage(ctx, { bookId: race.bookId, service: 'VAT_RETURN', periodCode: '2026-08', commandId });
        const seen = await settle(ask2(clerk), ask2(owner));
        expect(seen.sort()).toEqual(['ERP_TAX_PACKAGE_OPEN', 'ok'].sort());
        const open = await prisma.erpTaxPackage.findMany({ where: { tenantId: w.T1, bookId: race.bookId, periodCode: '2026-08' } });
        expect(open).toHaveLength(1);
        expect(await prisma.erpTaxPackageFile.count({ where: { packageId: open[0].id } })).toBe(3);
        // One command sent twice is one package too.
        await withdrawErpTaxPackage(await t.as('clerk'), open[0].id, { expectedVersion: open[0].version, code: 'OTHER' });
        const command = t.cmd();
        const [a, b] = await Promise.all([ask2(clerk, command), ask2(clerk, command)]);
        expect(a.id).toBe(b.id);
        expect([a.replayed, b.replayed].sort()).toEqual([false, true]);
    });

    test('one incoming number typed on two returns at once stays with one', async () => {
        // Two books of the workspace, so the book's own lock cannot be what decides.
        const other = await t.openTaxBook('RACE2', '200000703', ['2026-01', '2026-02']);
        const now = new Date();
        const waiting = [];
        for (const [book, period] of [[race, '2026-01'], [other, '2026-01']] as const) {
            const open = await prisma.erpTaxPackage.findFirst({ where: { tenantId: w.T1, bookId: book.bookId, periodCode: period, packageStatus: 'APPROVED' } });
            const p = open ?? (await t.approved(book, 'VAT_RETURN', period));
            await t.handOff(book, 'VAT_RETURN', period, '2026-02-16');
            waiting.push({ id: p.id, version: p.version });
        }
        const owner = await t.as('owner');
        const receipt = (p: { id: string; version: number }, incomingNumber: string) =>
            recordErpTaxReceipt(owner, p.id, { expectedVersion: p.version, incomingNumber, receivedAt: new Date(now.getTime() + 60_000).toISOString(), acquisition: 'PORTAL', commandId: t.cmd() });
        const seen = await settle(...waiting.map((p) => receipt(p, 'NAP-ONE')));
        expect(seen.sort()).toEqual(['ERP_TAX_INCOMING_NUMBER_USED', 'ok']);
        expect(await prisma.erpTaxPackage.count({ where: { tenantId: w.T1, incomingNumber: 'NAP-ONE' } })).toBe(1);
        expect(await prisma.erpTaxPackageEvent.count({ where: { tenantId: w.T1, incomingNumber: 'NAP-ONE' } })).toBe(1);
        // And two decisions on the received one: a return is accepted or rejected, never both.
        const received = await prisma.erpTaxPackage.findFirstOrThrow({ where: { tenantId: w.T1, incomingNumber: 'NAP-ONE' } });
        const decide = (outcome: 'ACCEPTED' | 'REJECTED') => recordErpTaxProcessingDecision(owner, received.id, {
            expectedVersion: received.version, outcome, decidedAt: new Date(now.getTime() + 90_000).toISOString(), acquisition: 'PORTAL', commandId: t.cmd(),
            ...(outcome === 'REJECTED' ? { rejectionCodes: ['E1'] } : {}),
        });
        const both = await settle(decide('ACCEPTED'), decide('REJECTED'));
        expect(both.filter((s) => s === 'ok')).toHaveLength(1);
        expect(await prisma.erpTaxPackageEvent.count({ where: { packageId: received.id, eventKind: { not: 'RECEIPT' } } })).toBe(1);
    });

    test('a handoff that waited behind a withdrawal finds no approved package and hands nothing off', async () => {
        const p = await t.approved(race, 'VAT_RETURN', '2026-09');
        const owner = await t.as('owner');
        const live = await prisma.erpNapAuthority.findFirstOrThrow({ where: { tenantId: w.T1, taxpayerId: race.taxpayerId, status: 'ACTIVE' } });
        const filing = await createErpFiling(owner, { bookId: race.bookId, service: 'VAT_RETURN', periodLabel: '2026-09', deadline: '2026-10-14' });
        const seen = await whileBookIsHeld(race.bookId, () => handOffErpFiling(owner, filing.id, { authorityId: live.id, expectedVersion: filing.version }), WITHDRAW_SQL, p.id);
        expect(seen).toBe('ERP_FILING_NEEDS_APPROVED_PACKAGE');
        expect((await prisma.erpFilingObligation.findUniqueOrThrow({ where: { id: filing.id } })).status).toBe('OPEN');
    });

    test('"not required" that waited behind an approval is refused', async () => {
        const vies = await prisma.erpTaxPackage.findFirst({ where: { tenantId: w.T1, bookId: race.bookId, taxService: 'VIES_RETURN' } });
        expect(vies).toBeNull();
        const service: TaxService = 'VIES_RETURN';
        await decideErpTaxSource(await t.as('clerk'), {
            bookId: race.bookId, commandId: t.cmd(), sourceKind: 'MANUAL', decision: 'INCLUDE', subject: 'Услуга', supportRef: 'Memo V', evidenceCodes: ['CONTRACT'], numberProofRef: 'VIES 1',
            manual: {
                register: 'SALES', documentCode: '01', documentNumber: '9200000900', documentDay: '2026-10-10', taxPointDay: '2026-10-10',
                counterparty: { legalName: 'Buyer GmbH', countryCode: 'DE', vatNumber: 'DE123456788' }, lines: [{ taxCode: 'OUT_EU_SERVICE', baseMinor: 1000, vatMinor: 0 }],
            },
        });
        const owner = await t.as('owner');
        const filing = await createErpFiling(owner, { bookId: race.bookId, service, periodLabel: '2026-10', deadline: '2026-11-16' });
        expect(await reasonOf(recordErpFilingOutcome(owner, filing.id, { outcome: 'NOT_REQUIRED', expectedVersion: filing.version }))).toBe('ERP_FILING_REQUIRED');
    });

    test('a clerk who guesses the next version cannot withdraw a package approved while they waited', async () => {
        const p = await t.generate(race, 'VAT_RETURN', '2026-10');
        const submitted = await submitErpTaxPackage(await t.as('clerk'), p.id, { expectedVersion: p.version });
        const clerk = await t.as('clerk');
        const seen = await whileBookIsHeld(race.bookId, () => withdrawErpTaxPackage(clerk, p.id, { expectedVersion: submitted.version + 1, code: 'OTHER' }),
            APPROVE_SQL, p.id, w.user.controller, SHA);
        expect(seen).not.toBe('resolved');
        expect((await prisma.erpTaxPackage.findUniqueOrThrow({ where: { id: p.id } })).packageStatus).toBe('APPROVED');
    });
});

// ─── The database, asked directly ─────────────────────────────────────────

const messageOf = async (p: Promise<unknown>) => {
    try {
        await p;
        return 'admitted';
    } catch (err) {
        return String((err as Error).message);
    }
};
/** The same statement as the application's own role, inside the workspace. */
const asApp = async (person: LedgerPerson, sql: string, ...args: unknown[]) => {
    const ctx = await t.as(person);
    return messageOf(runInTenantContext(ctx, (db) => db.$executeRawUnsafe(sql, ...args)));
};
const raw = (sql: string, ...args: unknown[]) => messageOf(prisma.$executeRawUnsafe(sql, ...args));

describe('the database refuses it without the application', () => {
    let book: TaxBook;
    let filed: { id: string };
    let handedOff: { id: string };
    let draft: { id: string; version: number };
    let pendingId = '';

    beforeAll(async () => {
        book = await t.openTaxBook('RAW', '200000704', YEAR);
        const approved = await t.approved(book, 'VAT_RETURN', '2026-01');
        handedOff = await t.handOff(book, 'VAT_RETURN', '2026-01', '2026-02-16');
        filed = approved;
        await t.classify(book, 'MANUAL', '', '', {
            sourceId: undefined, lines: undefined, subject: 'Проба', supportRef: 'Memo R',
            manual: {
                register: 'SALES', documentCode: '01', documentNumber: '9300000001', documentDay: '2026-02-10', taxPointDay: '2026-02-10',
                counterparty: { legalName: 'Партньор ООД', countryCode: 'BG', vatNumber: 'BG123456789' }, lines: [{ taxCode: 'OUT_DOM_20', baseMinor: 1000, vatMinor: 200 }],
            },
        });
        draft = await t.generate(book, 'VAT_RETURN', '2026-02');
        const p = await t.generate(book, 'VAT_RETURN', '2026-03');
        pendingId = (await submitErpTaxPackage(await t.as('clerk'), p.id, { expectedVersion: p.version })).id;
    });

    test('nobody approves what they prepared or submitted, and no draft is approved or filed in one step', async () => {
        expect(await asApp('clerk', APPROVE_SQL, pendingId, w.user.clerk, SHA)).toContain('ERP_TAX_SELF_APPROVAL');
        expect(await raw(APPROVE_SQL, pendingId, w.user.clerk, SHA)).toContain('ERP_TAX_SELF_APPROVAL');
        expect(await raw(APPROVE_SQL, draft.id, w.user.controller, SHA)).toContain('ERP_TAX_PACKAGE_FIXED');
        expect(await raw(`UPDATE "ErpTaxPackage" SET "packageStatus" = 'ACCEPTED', "version" = "version" + 1 WHERE "id" = $1`, filed.id)).toContain('ERP_TAX_PACKAGE_FIXED');
    });

    test('a return is received, accepted and FILED only behind the authority\'s recorded answer', async () => {
        expect(await raw(`UPDATE "ErpTaxPackage" SET "packageStatus" = 'RECEIVED', "incomingNumber" = 'X-1', "receivedAt" = now(), "version" = "version" + 1 WHERE "id" = $1`, filed.id))
            .toContain('the authority\'s answer is recorded first');
        const file = `UPDATE "ErpFilingObligation" SET "status" = 'FILED', "filingReference" = 'X-1', "filedOn" = current_date, "recordedByUserId" = $2, "version" = "version" + 1 WHERE "id" = $1`;
        expect(await asApp('owner', file, handedOff.id, w.user.owner)).toContain('ERP_FILING_NEEDS_PROCESSING_DECISION');
        expect(await raw(file, handedOff.id, w.user.owner)).toContain('ERP_FILING_NEEDS_PROCESSING_DECISION');
    });

    test('an approved package\'s figures, hashes and files never change, and nothing joins it', async () => {
        for (const set of [`"boxesJson" = '{}'::jsonb`, `"manifestHash" = '${SHA}'`, `"entryIds" = '{}'`, `"periodCode" = '2026-04'`, `"packetHash" = '${SHA}'`, `"approvedAt" = now()`]) {
            expect([set, await raw(`UPDATE "ErpTaxPackage" SET ${set}, "version" = "version" + 1 WHERE "id" = $1`, filed.id)]).toEqual([set, expect.stringContaining('ERP_TAX_PACKAGE_FIXED')]);
        }
        for (const set of [`"fileSha256" = '${SHA}'`, `"byteLength" = 1`, `"recordCount" = 9`, `"taxFileBase64" = 'AAAA'`]) {
            expect([set, await raw(`UPDATE "ErpTaxPackageFile" SET ${set} WHERE "packageId" = $1`, filed.id)]).toEqual([set, expect.stringContaining('ERP_TAX_WRITTEN_ONCE')]);
        }
        expect(await raw(
            `INSERT INTO "ErpTaxPackageFile" ("id","tenantId","packageId","fileKind","fileSha256","byteLength","recordCount","taxFileBase64") VALUES ('x-${filed.id}', $2, $1, 'VIES', '${SHA}', 0, 0, 'x')`,
            filed.id, w.T1)).toContain('ERP_TAX_PACKAGE_FIXED');
        expect(await raw(
            `INSERT INTO "ErpTaxBridgeSignoff" ("id","tenantId","packageId","groupCode","differenceMinor","signoffCode","signedByUserId") VALUES ('s-${filed.id}', $2, $1, 'TIMING', 1, 'NOT_YET_POSTED', $3)`,
            filed.id, w.T1, w.user.clerk)).toContain('ERP_TAX_PACKAGE_FIXED');
    });

    test('the application\'s role deletes none of it, and reaches no other workspace\'s', async () => {
        const tables = ['ErpTaxPackage', 'ErpTaxPackageFile', 'ErpTaxPackageEvent', 'ErpTaxBridgeSignoff', 'ErpTaxEntry', 'ErpTaxFilerProfile', 'ErpTaxRulesetReview', 'ErpTaxCoefficient', 'ErpTaxApproverSetting'];
        for (const table of tables) {
            expect([table, await asApp('owner', `DELETE FROM "${table}" WHERE "tenantId" = $1`, w.T1)]).toEqual([table, expect.stringContaining('permission denied')]);
        }
        const foreign = await t.as('owner2');
        const seen = await runInTenantContext(foreign, async (db) => [
            await db.erpTaxPackage.count(), await db.erpTaxEntry.count(), await db.erpTaxPackageFile.count(), await db.erpTaxFilerProfile.count(),
        ]);
        expect(seen).toEqual([0, 0, 0, 0]);
        const off = await w.ctxOf(w.T1, 'owner');
        const withoutErp = { ...off, heldModules: [] };
        expect(await runInTenantContext(withoutErp, (db) => db.erpTaxPackage.count())).toBe(0);
    });

    test('a key rotation re-wraps the encrypted columns, and only a re-wrap is admitted', async () => {
        const targets: Array<[string, string, string]> = [
            ['ErpTaxFilerProfile', 'taxFilerJson', `"bookId" = '${book.bookId}'`],
            ['ErpTaxPackageFile', 'taxFileBase64', `"packageId" = '${filed.id}' AND "fileKind" = 'DEKLAR'`],
        ];
        const signoffId = `rw-${draft.id}`;
        await prisma.$executeRawUnsafe(
            `INSERT INTO "ErpTaxBridgeSignoff" ("id","tenantId","packageId","groupCode","differenceMinor","signoffCode","signoffNote","signedByUserId") VALUES ($1, $2, $3, 'TIMING', 1, 'NOT_YET_POSTED', 'v1:first', $4)`,
            signoffId, w.T1, draft.id, w.user.clerk);
        targets.push(['ErpTaxBridgeSignoff', 'signoffNote', `"id" = '${signoffId}'`]);
        for (const [table, column, where] of targets) {
            const [{ text }] = await prisma.$queryRawUnsafe<Array<{ text: string }>>(`SELECT "${column}" AS text FROM "${table}" WHERE ${where}`);
            expect([table, text]).toEqual([table, expect.stringMatching(/^v[12]:/)]);
            const set = (value: string, more = '') => raw(`UPDATE "${table}" SET "${column}" = $1${more} WHERE ${where}`, value);
            for (const wrap of [...(text.startsWith('v1:') ? ['v1:rewrapped'] : []), 'v2:rewrapped', 'v2:again']) expect([table, wrap, await set(wrap)]).toEqual([table, wrap, 'admitted']);
            // Never back from the workspace's own key to the master key.
            expect([table, await set('v1:rewrapped')]).toEqual([table, expect.stringContaining('ERP_TAX_WRITTEN_ONCE')]);
            expect([table, await set('plain text')]).toEqual([table, expect.stringContaining('ERP_TAX_WRITTEN_ONCE')]);
            expect([table, await set('')]).toEqual([table, expect.stringContaining('ERP_TAX_WRITTEN_ONCE')]);
            expect([table, await set('v2:moved', `, "createdAt" = "createdAt" + interval '1 day'`)]).toEqual([table, expect.stringContaining('ERP_TAX_WRITTEN_ONCE')]);
            // The stored text goes back past the trigger, so the later tests still read it.
            await prisma.$transaction([
                prisma.$executeRawUnsafe(`SET LOCAL session_replication_role = replica`),
                prisma.$executeRawUnsafe(`UPDATE "${table}" SET "${column}" = $1 WHERE ${where}`, text),
            ]);
        }
    });

    test('a decision, a review and an answer are written once, and a tax decision is only ever replaced', async () => {
        const entry = `FROM "ErpTaxEntry"`;
        const [{ id }] = await prisma.$queryRawUnsafe<Array<{ id: string }>>(`SELECT "id" ${entry} WHERE "bookId" = $1 AND "entryStatus" = 'INCLUDED' LIMIT 1`, book.bookId);
        for (const set of [`"counterpartyJson" = '{}'::jsonb`, `"linesJson" = '[]'::jsonb`, `"taxPointDay" = '2026-03-01'`, `"periodCode" = '2026-03'`, `"decidedByUserId" = '${w.user.controller}', "decidedAt" = now()`]) {
            expect([set, await raw(`UPDATE "ErpTaxEntry" SET ${set}, "version" = "version" + 1 WHERE "id" = $1`, id)]).toEqual([set, expect.stringContaining('ERP_TAX_ENTRY_FIXED')]);
        }
        expect(await raw(`UPDATE "ErpTaxRulesetReview" SET "opinionRef" = 'other' WHERE "bookId" = $1`, book.bookId)).toContain('ERP_TAX_WRITTEN_ONCE');
    });

    test('a filing starts open, and a return takes only the incoming number its receipt names', async () => {
        const columns = `"id","tenantId","bookId","service","periodLabel","deadline","channel","status","authorityId","handedOffAt","handedOffByUserId","version","createdByUserId","updatedAt"`;
        const insert = (id: string, status: string, extra = '', values = '') => asApp('owner',
            `INSERT INTO "ErpFilingObligation" (${columns}${extra}) SELECT $2,"tenantId","bookId","service",'2026-07',"deadline","channel",'${status}',"authorityId",now(),$3,1,$3,now()${values} FROM "ErpFilingObligation" WHERE "id" = $1`,
            handedOff.id, id, w.user.owner);
        expect(await insert(`h-${draft.id}`, 'HANDED_OFF')).toContain('ERP_FILING_FIXED');
        expect(await insert(`f-${draft.id}`, 'FILED', ',"filingReference","filedOn"', ',\'X-9\',current_date')).toContain('ERP_FILING_FIXED');

        expect(await asApp('owner',
            `INSERT INTO "ErpTaxPackageEvent" ("id","tenantId","packageId","eventKind","occurredAt","acquisition","incomingNumber","rejectionCodes","recordedByUserId","commandId","commandHash") VALUES ($4,$2,$1,'RECEIPT',now(),'PORTAL','NAP-TRUE','{}',$3,$4,'${SHA}')`,
            filed.id, w.T1, w.user.owner, `ev-${filed.id}`)).toBe('admitted');
        const received = (n: string) => asApp('owner', `UPDATE "ErpTaxPackage" SET "packageStatus" = 'RECEIVED', "incomingNumber" = $2, "receivedAt" = now(), "version" = "version" + 1 WHERE "id" = $1`, filed.id, n);
        expect(await received('NAP-OTHER')).toContain('ERP_TAX_PACKAGE_FIXED');
        expect(await received('NAP-TRUE')).toBe('admitted');
    });
});
