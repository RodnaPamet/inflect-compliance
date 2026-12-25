/**
 * P27 — EVERY ROUTE OF THE MOVE TO ERP (Inflect Business), called as a client
 * calls them, against the real database. The routes are read from disk, so a
 * new one is in the table below or fails here. Each is refused to a workspace
 * without ERP and to a member without its key, and each write to an API key and
 * to a body with a field nobody asked for. Then a pack of records, a cutover
 * and a restore are each walked through the API. A rehearsal, its months and
 * its exercises are walked in `erp-parallel-routes.test.ts`.
 */
import { readdirSync, readFileSync, statSync } from 'fs';
import { join } from 'path';
import { NextRequest } from 'next/server';
import type { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { CUTOVER_DAY, CUTOVER_NOW, RESTORE_SIGN_OFF, cutoverCommand, cutoverPath, eraseWorkspaceRows, type CutoverPath } from '../helpers/erp-cutover-path';
import type { LedgerPerson } from '../helpers/erp-ledger-fixture';
import { openMigrationBook, postOpening, sourceRows } from '../helpers/erp-migration-fixture';
import { rawRows } from '../helpers/erp-raw-rows';
import { generateApiKey } from '@/lib/auth/api-key-auth';
import { placeErpRestoreHold } from '@/app-layer/usecases/erp/restore-hold';

/** The person a request is signed in as. */
let mockSignedIn: { userId: string; email: string } | null = null;
jest.mock('@/lib/auth', () => {
    const actual = jest.requireActual('@/lib/auth');
    return { ...actual, getSessionOrThrow: async () => mockSignedIn ?? actual.getSessionOrThrow() };
});
/** What a release puts back in the queue; the queue itself is not this suite's. */
const mockRepublished: unknown[][] = [];
jest.mock('@/app-layer/automation/module-dispatch-hold', () => ({
    ...jest.requireActual('@/app-layer/automation/module-dispatch-hold'),
    republishModuleEvents: async (events: unknown[]) => { mockRepublished.push(events); return { queued: events.length, failed: 0 }; },
}));

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(240_000);
let p: CutoverPath;
let key = '';

const ROOT = join(process.cwd(), 'src/app/api/t/[tenantSlug]/erp');
const AREAS = [
    'cutovers', 'drills', 'lost-effects', 'migration-packs', 'parallel-runs', 'rehearsal', 'restore-hold',
    ...['authority-check', 'cutovers', 'drills', 'migration-packs', 'parallel-certificates', 'parallel-runs', 'release-gate', 'unsettled-effects'].map((a) => `books/[bookId]/${a}`),
];
function routeFiles(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) return routeFiles(path);
        return name === 'route.ts' ? [path] : [];
    });
}
/** `POST cutovers/[cutoverId]/sign` for every handler on disk. */
const ROUTES = AREAS.flatMap((area) => routeFiles(join(ROOT, area))).flatMap((file) =>
    [...readFileSync(file, 'utf8').matchAll(/export const (GET|POST|PUT|PATCH|DELETE)\b/g)].map((m) => `${m[1]} ${file.slice(ROOT.length + 1, -'/route.ts'.length)}`)).sort();
const READS = ROUTES.filter((r) => r.startsWith('GET'));

type Body = Record<string, unknown>;
/** Who must be refused: a role without the view key, one that only reads, and one that writes but approves nothing. */
type Without = Extract<LedgerPerson, 'auditor' | 'reader' | 'clerk'>;
const hash = 'a'.repeat(64);
const v1 = { expectedVersion: 1 };
const seen = { evidenceReference: 'REF-1' };
/** Every write, who is refused it, and a body its schema takes. `null`: the route reads no body. */
const WRITES: Record<string, readonly [Without, Body | null]> = {
    'POST books/[bookId]/cutovers': ['reader', { cutoverDay: CUTOVER_DAY, areas: ['SALES'], withCrm: false, commandId: 'command-1' }],
    'POST books/[bookId]/drills': ['reader', { drillKind: 'RESTORE', outcome: 'PASSED', startedAt: '2026-06-01T08:00:00.000Z', finishedAt: '2026-06-01T09:00:00.000Z', measures: { ROWS: 1 }, ...seen, commandId: 'command-1' }],
    'POST books/[bookId]/migration-packs': ['reader', { commandId: 'command-1', sourceLabel: 'Former', sourceExportedAt: '2026-05-31T18:00:00.000Z', cutoverDay: CUTOVER_DAY, sourceCurrency: 'EUR' }],
    'POST books/[bookId]/parallel-certificates': ['reader', { certificate: {}, certificateHash: hash, seal: hash }],
    'POST books/[bookId]/parallel-runs': ['reader', { periodCode: '2026-05', formerSystemLabel: 'Former', commandId: 'command-1' }],
    'POST cutovers/[cutoverId]/abandon': ['clerk', { ...v1, abandonCode: 'POSTPONED' }],
    'POST cutovers/[cutoverId]/areas/[area]/abandon': ['clerk', { ...v1, abandonCode: 'POSTPONED' }],
    'POST cutovers/[cutoverId]/areas/[area]/activate': ['clerk', v1],
    'POST cutovers/[cutoverId]/areas/[area]/return': ['clerk', { ...v1, returnedCode: 'FIGURES_WRONG' }],
    'POST cutovers/[cutoverId]/close': ['clerk', v1],
    'POST cutovers/[cutoverId]/freeze': ['clerk', v1],
    'POST cutovers/[cutoverId]/items/[itemId]/answer': ['reader', { ...v1, answer: 'DONE', ...seen }],
    'POST cutovers/[cutoverId]/refresh': ['reader', null],
    'POST cutovers/[cutoverId]/sign': ['auditor', { capacity: 'OWNER', freezeHash: hash }],
    'POST cutovers/[cutoverId]/unfreeze': ['clerk', v1],
    'POST drills/[drillId]/review': ['clerk', { ...v1, decision: 'CONFIRMED' }],
    'POST lost-effects': ['clerk', { kind: 'FILING', bookId: 'x', reference: 'attempt-1', sourceReference: 'obligation-1', day: CUTOVER_DAY }],
    'POST lost-effects/[effectId]/recover-document': ['clerk', { ...v1, voidCode: 'DUPLICATE' }],
    'POST lost-effects/[effectId]/settle': ['clerk', { ...v1, settlement: 'CONFIRMED_ABSENT', ...seen }],
    'POST lost-effects/[effectId]/void-number': ['clerk', v1],
    'POST migration-packs/[packId]/accept': ['clerk', v1],
    'POST migration-packs/[packId]/parts/[kind]/load': ['reader', {}],
    'POST migration-packs/[packId]/refresh': ['auditor', {}],
    'POST migration-packs/[packId]/rows': ['reader', { rowKind: 'CUSTOMERS', fromLine: 1, rows: [{ sourceId: 'K1', content: {} }] }],
    'POST migration-packs/[packId]/rows/[rowId]/set-aside': ['reader', { code: 'NOT_NEEDED' }],
    'POST migration-packs/[packId]/sign': ['clerk', { ...v1, manifestHash: hash }],
    'POST migration-packs/[packId]/stock-costs': ['reader', {}],
    'POST migration-packs/[packId]/withdraw': ['reader', { ...v1, withdrawnCode: 'ROWS_WRONG' }],
    'POST parallel-runs/[runId]/abandon': ['reader', { ...v1, abandonCode: 'WRONG_MONTH' }],
    'POST parallel-runs/[runId]/checks': ['reader', { checkKind: 'SALES', former: [], ...seen }],
    'POST parallel-runs/[runId]/sign-off': ['clerk', v1],
    'POST parallel-runs/[runId]/variances/[varianceId]/explain': ['reader', { ...v1, causeCode: 'TIMING', ...seen }],
    'POST rehearsal': ['clerk', {}],
    'POST restore-hold/checks': ['clerk', null],
    'POST restore-hold/release': ['clerk', v1],
};

type Params = Record<string, string>;
type Handler = (req: NextRequest, ctx: { params: Promise<Params> }) => Promise<Response>;
interface Answer { readonly status: number; readonly json: Body & { readonly error?: { readonly details?: { readonly reason?: string } & ReadonlyArray<{ readonly code: string }> } } }

/** Ids nobody has, for the refusals that come before any record is read. */
const nowhere: Params = {
    bookId: 'x', cutoverId: 'x', itemId: 'x', drillId: 'x', effectId: 'x', packId: 'x', rowId: 'x', runId: 'x', varianceId: 'x', area: 'SALES', kind: 'CUSTOMERS',
};
async function call(route: string, tenant: string, params: Params, headers: Record<string, string>, body?: Body | null, query = ''): Promise<Answer> {
    const [method, path] = route.split(' ');
    const url = `http://localhost/api/t/${tenant}/erp/${path.replace(/\[(\w+)\]/g, (_, name: string) => params[name])}${query}`;
    const req = new NextRequest(url, { method, headers: { ...headers, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const handler = ((await import(join(ROOT, path, 'route.ts'))) as Record<string, Handler>)[method];
    const res = await handler(req, { params: Promise.resolve({ ...params, tenantSlug: tenant }) });
    return { status: res.status, json: ((await res.json().catch(() => ({}))) ?? {}) as Answer['json'] };
}
async function ask(route: string, person: LedgerPerson, params: Params, body?: Body | null, query = '', tenant = p.w.T1): Promise<Answer> {
    mockSignedIn = { userId: p.w.user[person], email: `${person}@example.test` };
    try {
        return await call(route, tenant, params, {}, body, query);
    } finally {
        mockSignedIn = null;
    }
}
const reason = (a: Answer) => [a.status, a.json.error?.details?.reason];
/** `route: what it answered`, for every route, so a failure names the route. */
const each = async (routes: readonly string[], answer: (route: string) => Promise<unknown>): Promise<string[]> => {
    const out: string[] = [];
    for (const route of routes) out.push(`${route}: ${String(await answer(route))}`);
    return out;
};
const all = (routes: readonly string[], answer: string) => routes.map((r) => `${r}: ${answer}`);

beforeAll(async () => {
    p = await cutoverPath(prisma, 'erpcutrt');
    const { plaintext, keyHash, keyPrefix } = generateApiKey();
    await prisma.tenantApiKey.create({ data: { tenantId: p.w.T1, name: 'all scopes', keyPrefix, keyHash, scopes: ['*'], createdById: p.w.user.owner } });
    key = plaintext;
    // Every built-in role reads the books; a role of the workspace's own may not.
    const keyless = { view: false, records_manage: false, accounting_manage: false, accounting_approve: false, filings_manage: false };
    const role = await prisma.tenantCustomRole.create({ data: { tenantId: p.w.T1, name: 'No books', baseRole: 'READER', permissionsJson: { erp_accounting: keyless } } });
    await prisma.tenantMembership.updateMany({ where: { tenantId: p.w.T1, userId: p.w.user.auditor }, data: { customRoleId: role.id } });
});
afterAll(async () => {
    await eraseWorkspaceRows(prisma, p.w.tenants);
    await p.tearDown();
    await prisma.$disconnect();
});

describe('every route', () => {
    it('is in the table, and there is nothing else to call', () => {
        expect(Object.keys(WRITES).sort()).toEqual(ROUTES.filter((r) => !r.startsWith('GET')));
        expect(READS.length).toBeGreaterThan(0);
    });

    it('is not there for a workspace without ERP', async () => {
        const answers = await each(ROUTES, async (r) => reason(await ask(r, 'owner3', nowhere, WRITES[r]?.[1], '', p.w.T3)));
        expect(answers).toEqual(all(ROUTES, '404,MODULE_NOT_GRANTED'));
    });

    it('is refused to a member without its key', async () => {
        const without = (r: string): Without => WRITES[r]?.[0] ?? 'auditor';
        expect(await each(ROUTES, async (r) => (await ask(r, without(r), nowhere, WRITES[r]?.[1])).status)).toEqual(all(ROUTES, '403'));
        // The rows of a pack are read by whoever prepares it, not by everybody who reads the books.
        expect((await ask('GET migration-packs/[packId]/rows', 'reader', nowhere, null, '?rowKind=CUSTOMERS')).status).toBe(403);
    });

    it('is a person\'s to write: an API key with every scope is refused', async () => {
        const writes = Object.keys(WRITES);
        const answers = await each(writes, async (r) => (await call(r, p.w.T1, nowhere, { authorization: `Bearer ${key}` }, WRITES[r][1])).status);
        expect(answers).toEqual(all(writes, '403'));
    });

    it('takes the body it names and no field besides', async () => {
        const writes = Object.keys(WRITES).filter((r) => WRITES[r][1] !== null);
        const issues = (a: Answer) => {
            const details = a.json.error?.details;
            return `${a.status} ${Array.isArray(details) ? details.map((d: { code: string }) => d.code).join() : ''}`;
        };
        expect(await each(writes, async (r) => issues(await ask(r, 'owner', nowhere, { ...WRITES[r][1], tenantId: p.w.T2 })))).toEqual(all(writes, '400 unrecognized_keys'));
        // A query is held to its names too, and a path to the areas and kinds there are.
        expect((await ask('GET lost-effects', 'owner', nowhere, null, '?tenantId=x')).status).toBe(400);
        expect((await ask('GET books/[bookId]/cutovers', 'owner', nowhere, null, '?tenantId=x')).status).toBe(400);
        expect((await ask('POST cutovers/[cutoverId]/areas/[area]/activate', 'owner', { ...nowhere, area: 'EVERYTHING' }, v1)).status).toBe(400);
        expect((await ask('POST migration-packs/[packId]/parts/[kind]/load', 'owner', { ...nowhere, kind: 'EVERYTHING' }, {})).status).toBe(400);
    });
});

describe('through the API', () => {
    it('a former system\'s records are staged, signed, loaded and accepted', async () => {
        const bookId = await openMigrationBook(p.owner, 'RT1');
        const at: Params = { ...nowhere, bookId };
        const pack = { commandId: cutoverCommand(), sourceLabel: 'Former books', sourceExportedAt: '2026-01-05T08:00:00.000Z', cutoverDay: '2026-01-01', sourceCurrency: 'EUR' };
        const made = await ask('POST books/[bookId]/migration-packs', 'clerk', at, pack);
        expect([made.status, (await ask('POST books/[bookId]/migration-packs', 'clerk', at, pack)).status]).toEqual([201, 200]);
        at.packId = String(made.json.id);
        expect((await ask('GET books/[bookId]/migration-packs', 'reader', at)).status).toBe(200);

        const stage = { rowKind: 'CUSTOMERS', fromLine: 1, rows: sourceRows('K', { legalName: 'Buyer one', countryCode: 'BG' }) };
        expect((await ask('POST migration-packs/[packId]/rows', 'clerk', at, stage)).status).toBe(201);
        expect((await ask('POST migration-packs/[packId]/rows', 'clerk', at, stage)).status).toBe(200);
        const balances = sourceRows('B', { accountCode: '123', side: 'DEBIT', amount: '100.00' }, { accountCode: '101', side: 'CREDIT', amount: '100.00' });
        expect((await ask('POST migration-packs/[packId]/rows', 'clerk', at, { rowKind: 'OPENING_BALANCES', fromLine: 1, rows: balances })).status).toBe(201);
        const rows = await ask('GET migration-packs/[packId]/rows', 'clerk', at, null, '?rowKind=CUSTOMERS');
        expect([rows.status, JSON.stringify(rows.json)]).toEqual([200, expect.stringContaining('Buyer one')]);

        const manifest = (await ask('GET migration-packs/[packId]/manifest', 'owner', at)).json;
        const signed = await ask('POST migration-packs/[packId]/sign', 'owner', at, { expectedVersion: manifest.version, manifestHash: manifest.manifestHash });
        expect([signed.status, signed.json.packStatus]).toEqual([200, 'SIGNED']);
        for (const kind of ['CUSTOMERS', 'OPENING_BALANCES']) expect((await ask('POST migration-packs/[packId]/parts/[kind]/load', 'clerk', { ...at, kind }, {})).status).toBe(200);
        await postOpening(prisma, p.controller, bookId);
        expect((await ask('POST migration-packs/[packId]/refresh', 'clerk', at, {})).status).toBe(200);
        expect((await ask('GET migration-packs/[packId]/reading', 'controller', at)).status).toBe(200);
        const { version } = (await ask('GET migration-packs/[packId]', 'reader', at)).json;
        const accepted = await ask('POST migration-packs/[packId]/accept', 'controller', at, { expectedVersion: version });
        expect([accepted.status, accepted.json.packStatus]).toEqual([200, 'ACCEPTED']);

        // One nobody wants is withdrawn, and says so.
        const second = await ask('POST books/[bookId]/migration-packs', 'clerk', at, { ...pack, commandId: cutoverCommand() });
        const gone = await ask('POST migration-packs/[packId]/withdraw', 'owner', { ...at, packId: String(second.json.id) }, { expectedVersion: second.json.version ?? 1, withdrawnCode: 'ROWS_WRONG' });
        expect([gone.status, gone.json.packStatus]).toEqual([200, 'WITHDRAWN']);
    });

    describe('on the day of a cutover', () => {
        beforeAll(() => {
            // Only the clock: the database and its driver keep their own timers.
            jest.useFakeTimers({
                now: CUTOVER_NOW,
                doNotFake: ['hrtime', 'nextTick', 'performance', 'queueMicrotask', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'],
            });
        });
        afterAll(() => { jest.useRealTimers(); });

        const version = async (at: Params) => ({ expectedVersion: await p.version(at.cutoverId) });
        type Seen = Body & { freezeHash: string; missing: string[]; items: Array<{ id: string; version: number; itemCode: string }>; can: Body };
        const view = async (at: Params) => (await ask('GET cutovers/[cutoverId]', 'owner', at)).json as Seen;

        it('a company is planned, frozen, signed, started and given back', async () => {
            const at: Params = { ...nowhere, bookId: await p.book() };
            await p.prove(at.bookId);
            const plan = { cutoverDay: CUTOVER_DAY, areas: ['SALES', 'FILINGS'], formerSystemLabel: 'Former books', withCrm: false, commandId: cutoverCommand() };
            const planned = await ask('POST books/[bookId]/cutovers', 'clerk', at, plan);
            expect([planned.status, (await ask('POST books/[bookId]/cutovers', 'clerk', at, plan)).status]).toEqual([201, 200]);
            at.cutoverId = String((planned.json.cutover as { id: string }).id);
            expect((await ask('GET books/[bookId]/cutovers', 'reader', at, null, '?limit=5')).status).toBe(200);

            const line = (await view(at)).items.find((i) => i.itemCode === 'BACKUP_RUNNING');
            expect((await ask('POST cutovers/[cutoverId]/items/[itemId]/answer', 'clerk', { ...at, itemId: String(line?.id) }, { answer: 'DONE', evidenceReference: 'BACKUP-1', expectedVersion: line?.version })).status).toBe(200);
            await p.answerAll(at.cutoverId);
            await p.drain();
            expect((await ask('POST cutovers/[cutoverId]/refresh', 'clerk', at)).status).toBe(200);

            expect((await ask('POST cutovers/[cutoverId]/freeze', 'controller', at, await version(at))).status).toBe(200);
            expect((await ask('POST cutovers/[cutoverId]/unfreeze', 'controller', at, await version(at))).status).toBe(200);
            expect((await ask('POST cutovers/[cutoverId]/freeze', 'controller', at, await version(at))).status).toBe(200);
            const { missing, freezeHash } = await view(at);
            expect(missing).toEqual(expect.arrayContaining(['OWNER', 'CONTROLLER']));
            for (const capacity of missing) expect((await ask('POST cutovers/[cutoverId]/sign', capacity === 'CONTROLLER' ? 'controller' : 'owner', at, { capacity, freezeHash })).status).toBe(200);

            expect((await ask('POST cutovers/[cutoverId]/areas/[area]/activate', 'owner', at, await version(at))).status).toBe(200);
            // The area still waiting is given up by itself.
            expect((await ask('POST cutovers/[cutoverId]/areas/[area]/abandon', 'owner', { ...at, area: 'FILINGS' }, { ...(await version(at)), abandonCode: 'POSTPONED' })).status).toBe(200);
            for (const read of ['authority-check', 'release-gate', 'unsettled-effects']) expect([read, (await ask(`GET books/[bookId]/${read}`, 'reader', at)).status]).toEqual([read, 200]);
            const back = await ask('POST cutovers/[cutoverId]/areas/[area]/return', 'owner', at, { ...(await version(at)), returnedCode: 'PEOPLE_NOT_READY' });
            expect([back.status, back.json.cutover]).toEqual([200, expect.objectContaining({ cutoverStatus: 'RETURNED' })]);

            const later = await ask('POST books/[bookId]/cutovers', 'clerk', at, { ...plan, cutoverDay: '2026-07-01', commandId: cutoverCommand() });
            at.cutoverId = String((later.json.cutover as { id: string }).id);
            const left = await ask('POST cutovers/[cutoverId]/abandon', 'owner', at, { ...(await version(at)), abandonCode: 'POSTPONED' });
            expect([left.status, left.json.cutover]).toEqual([200, expect.objectContaining({ cutoverStatus: 'ABANDONED' })]);
        });

        it('a cutover is over once its first month is closed', async () => {
            const made = await p.signed({ areas: ['SALES'] });
            const at: Params = { ...nowhere, bookId: made.bookId, cutoverId: made.id };
            expect((await ask('POST cutovers/[cutoverId]/areas/[area]/activate', 'owner', at, await version(at))).status).toBe(200);
            expect(reason(await ask('POST cutovers/[cutoverId]/close', 'controller', at, await version(at)))).toEqual([409, 'ERP_CUTOVER_MONTH_NOT_CLOSED']);
            const by = { startedByUserId: p.w.user.owner, frozenByUserId: p.w.user.owner, lockedByUserId: p.w.user.controller, frozenAt: CUTOVER_NOW, lockedAt: CUTOVER_NOW };
            await rawRows(prisma, [['ErpCloseRun', { tenantId: p.w.T1, bookId: made.bookId, periodCode: '2026-06', currency: 'EUR', closeStatus: 'LOCKED', frozenHash: hash, snapshotNo: 1, lockedPeriodVersion: 2, ...by }]]);
            const closed = await ask('POST cutovers/[cutoverId]/close', 'controller', at, await version(at));
            expect([closed.status, closed.json.cutover]).toEqual([200, expect.objectContaining({ cutoverStatus: 'CLOSED' })]);
        });
    });

    it('ERP held after a restore has what was lost settled, is checked and released', async () => {
        const books = (await prisma.erpBook.findMany({ where: { tenantId: p.w.T1 }, select: { id: true } })).map((b) => ({ bookId: b.id, highestNumber: 0 }));
        await placeErpRestoreHold({ tenantSlug: p.w.T1, restoredFromAt: new Date(), manifest: { contract: 'erp-restore-manifest/1', books, effects: [] } });
        const hold = async () => (await ask('GET restore-hold', 'reader', nowhere)).json as Body & { held: boolean; hold: { version: number } };
        expect(await hold()).toMatchObject({ held: true });

        const found = await ask('POST lost-effects', 'owner', nowhere, { ...WRITES['POST lost-effects'][1], bookId: books[0].bookId });
        expect(found.status).toBe(201);
        const listed = (await ask('GET lost-effects', 'reader', nowhere, null, '?state=OPEN')).json.items as Array<{ id: string }>;
        expect(listed).toHaveLength(1);
        const at: Params = { ...nowhere, effectId: listed[0].id };
        expect(reason(await ask('POST restore-hold/release', 'owner', at, { expectedVersion: (await hold()).hold.version, ...RESTORE_SIGN_OFF }))).toEqual([409, 'ERP_RESTORE_CHECKS_FAILED']);
        expect((await ask('POST lost-effects/[effectId]/settle', 'owner', at, { ...v1, settlement: 'CONFIRMED_ABSENT', ...seen })).status).toBe(200);
        expect((await ask('POST restore-hold/checks', 'owner', at)).status).toBe(200);
        const released = await ask('POST restore-hold/release', 'owner', at, { expectedVersion: (await hold()).hold.version, ...RESTORE_SIGN_OFF });
        expect([released.status, released.json]).toEqual([200, expect.objectContaining({ held: false, republishFailed: 0 })]);
        expect(mockRepublished).toHaveLength(1);
    });
});
