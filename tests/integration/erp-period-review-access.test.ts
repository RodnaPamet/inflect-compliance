/**
 * The hardening review of the period close (Inflect Business P18.H): who
 * reaches the fixed assets, the depreciation, the close and the annual
 * statements, over one workspace that holds all three. The routes are read
 * from disk, so a new one is reviewed or fails here. The figures are in
 * erp-period-review.test.ts, the races and the database's own refusals in
 * erp-period-review-database.test.ts. Synthetic companies only.
 */
import { readdirSync, readFileSync, statSync } from 'fs';
import { join } from 'path';
import { NextRequest } from 'next/server';
import { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf, type LedgerPerson } from '../helpers/erp-ledger-fixture';
import { assetWorld, type AssetBook } from '../helpers/erp-assets-fixture';
import { closeCommand, closeLine, closeWorld } from '../helpers/erp-close';
import { command, components, sha, statementsFixture } from '../helpers/erp-statements-fixture';
import { generateApiKey } from '@/lib/auth/api-key-auth';
import { ERP_MANIFEST } from '@/lib/modules/erp/manifest';
import { ERP_AGENT_TOOLS } from '@/lib/modules/erp/agent-tools';
import { approveErpAsset } from '@/app-layer/usecases/erp/assets/capitalize';
import { approveErpDepreciation, prepareErpDepreciation } from '@/app-layer/usecases/erp/assets/depreciation';
import { decideErpCloseImport, importErpCloseBalances } from '@/app-layer/usecases/erp/close/imports';
import { proposeErpCloseAdjustment, withdrawErpCloseAdjustment } from '@/app-layer/usecases/erp/close/adjustments';
import { decideErpPeriodReopening, requestErpPeriodReopening } from '@/app-layer/usecases/erp/close/reopenings';
import { freezeErpCloseRun, lockErpCloseRun } from '@/app-layer/usecases/erp/close/lock';
import { startErpCloseRun } from '@/app-layer/usecases/erp/close/runs';
import { proposeErpStatementComparative } from '@/app-layer/usecases/erp/statements/comparatives';
import { approveErpStatements } from '@/app-layer/usecases/erp/statements/sets';
import { recordErpStatementSignature } from '@/app-layer/usecases/erp/statements/signatures';
import { prepareErpPublicationPackage, recordErpPublicationFiled } from '@/app-layer/usecases/erp/statements/publication';
import type { RequestContext } from '@/app-layer/types';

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
const w = ledgerWorld(prisma, 'erppra', { explicitT1: true });
const a = assetWorld(prisma, w);
const cw = closeWorld(prisma, w);
const f = statementsFixture(prisma, w);
const keys: Record<string, string> = {};
const TODAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Sofia' }).format(new Date());

// ─── The routes, as they are on disk ──────────────────────────────────────

const ROOT = join(process.cwd(), 'src/app/api/t/[tenantSlug]/erp/books/[bookId]');
const GROUPS = ['assets', 'depreciation', 'close', 'financial-statements'] as const;
type Group = (typeof GROUPS)[number];

function routeFiles(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) return routeFiles(path);
        return name === 'route.ts' ? [path] : [];
    });
}

interface PeriodRoute {
    /** `POST close/runs/[runId]/lock` */
    readonly name: string;
    readonly method: string;
    readonly file: string;
    readonly group: Group;
    /** The key its `requirePermission` names. */
    readonly key: string;
}
const ROUTES: PeriodRoute[] = GROUPS.flatMap((group) => routeFiles(join(ROOT, group)).flatMap((file) =>
    [...readFileSync(file, 'utf8').matchAll(/export const (GET|POST|PUT|PATCH|DELETE)\b[^\n]*\n?[^\n]*?requirePermission(?:<[^(]*>)?\(\s*'([a-z_.]+)'/g)].map((m) => ({
        name: `${m[1]} ${file.slice(ROOT.length + 1, -'/route.ts'.length)}`, method: m[1], file, group, key: m[2],
    })))).sort((x, y) => x.name.localeCompare(y.name));
const HANDLERS = GROUPS.flatMap((group) => routeFiles(join(ROOT, group)).flatMap((file) => [...readFileSync(file, 'utf8').matchAll(/export const (?:GET|POST|PUT|PATCH|DELETE)\b/g)])).length;
const READS = ROUTES.filter((r) => r.method === 'GET');
const WRITES = ROUTES.filter((r) => r.method !== 'GET');
const APPROVALS = ROUTES.filter((r) => r.key === 'erp_accounting.accounting_approve');

// ─── What each route is asked about ───────────────────────────────────────

let assets: AssetBook;
let waitingId = '';
/** The address parameters of each group: every id is of that group's own book. */
const params: Record<Group, Record<string, string>> = { assets: {}, depreciation: {}, close: {}, 'financial-statements': {} };
const ids = (group: Group) => params[group];
const fs = 'financial-statements' as const;

const QUERY: Record<string, string> = { 'GET assets/export': 'periodCode=2026-01', 'GET assets/roll-forward': 'fromPeriod=2026-01' };
const reopening = () => ({ periodCode: '2026-01', periodVersion: 2, requestCode: 'LATE_DOCUMENT', evidenceReference: 'MEMO-1', commandId: closeCommand() });
const accrual = () => ({
    adjustmentKind: 'ACCRUAL', lines: [closeLine('602', 'DEBIT', '9.00'), closeLine('498', 'CREDIT', '9.00')], reversesOn: '2026-02-01', evidenceReference: 'NOTE-1', commandId: closeCommand(),
});
const publication = (setId: string) => ({
    commandId: command(), setId, route: 'ATTACHED' as const, adoption: { evidenceReference: 'DMS-ADOPT-1', sha256: sha('a'), adoptedOn: TODAY }, representative: { evidenceReference: 'DMS-POWER-1', sha256: sha('p') },
    attachments: [{ component: 'NOTES' as const, evidenceReference: 'DMS-NOTES-1', sha256: sha('n') }, { component: 'ACTIVITY_REPORT' as const, evidenceReference: 'DMS-REPORT-1', sha256: sha('r') }],
});
const signature = (signerRole: 'PREPARER' | 'MANAGER', contentHash: string) => ({ signerRole, contentHash, signedOn: TODAY, evidenceReference: `DMS-${signerRole}`, evidenceSha256: sha(signerRole) });

/** A body each write accepts, so a refusal is about the person and never about the form. */
const BODY: Record<string, () => Record<string, unknown>> = {
    'POST assets': () => ({
        commandId: a.cmd(), label: 'Laptop', classId: assets.classId, source: { kind: 'OPENING', openingPeriod: '2026-01' }, reference: 'INV-9', acquiredOn: '2025-01-10', inServiceOn: '2025-01-10',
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
    'PUT close/approver-setting': () => ({ secondApprover: false, expectedRevision: 0 }),
    'POST close/runs': () => ({ periodCode: '2026-03', commandId: closeCommand() }),
    'POST close/runs/[runId]/refresh': () => ({}),
    'POST close/runs/[runId]/items/[itemCode]/sign': () => ({ expectedVersion: 1 }),
    'POST close/runs/[runId]/freeze': () => ({ expectedVersion: 1 }),
    'POST close/runs/[runId]/lock': () => ({ expectedVersion: 2 }),
    'POST close/runs/[runId]/adjustments': accrual,
    'POST close/adjustments/[adjustmentId]/decision': () => ({ decision: 'APPROVE', expectedVersion: 1 }),
    'POST close/adjustments/[adjustmentId]/withdrawal': () => ({ expectedVersion: 1 }),
    'POST close/imports': () => ({
        periodCode: '2026-02', sourceCode: 'BANK', asOfDay: '2026-02-28', balances: [{ accountCode: '503', balance: '75.00' }], pending: [], evidenceReference: 'STATEMENT-02', commandId: closeCommand(),
    }),
    'POST close/imports/[importId]/decision': () => ({ decision: 'APPROVE', expectedVersion: 1 }),
    'POST close/reversals': () => ({ periodCode: '2026-02' }),
    'POST close/reopenings': reopening,
    'POST close/reopenings/[reopeningId]/decision': () => ({ decision: 'APPROVE', expectedVersion: 1 }),
    'POST close/reopenings/[reopeningId]/withdrawal': () => ({ expectedVersion: 1 }),
    [`POST ${fs}/profiles`]: () => ({
        commandId: command(), fiscalYear: 2027, framework: 'NAS', entitySize: 'SMALL', auditRequired: false, activityStatus: 'ACTIVE', groupPosition: 'NONE',
        components: components(), evidenceReference: 'DMS-PROFILE-2',
    }),
    [`POST ${fs}/profiles/[profileId]/decision`]: () => ({ expectedVersion: 1, decision: 'APPROVE' }),
    [`POST ${fs}/mappings`]: () => ({ accountCode: '603', cashFlowLine: 'CF.A.8', equityColumn: null, expectedRevision: 0 }),
    [`POST ${fs}/comparatives`]: () => ({
        commandId: command(), fiscalYear: 2025, currency: 'BGN', statedIn: 'EXACT', evidenceReference: 'DMS-FS-2025', lines: [{ line: 'BS.B.IV.2', amount: '0.00' }, { line: 'BS.C.I', amount: '0.00' }],
    }),
    [`POST ${fs}/comparatives/[comparativeId]/decision`]: () => ({ expectedVersion: 1, decision: 'REJECT', code: 'EVIDENCE_MISSING' }),
    [`POST ${fs}/sets`]: () => ({ commandId: command(), fiscalYear: 2026, basis: 'FINAL' }),
    [`POST ${fs}/sets/[setId]/submit`]: () => ({ expectedVersion: 1 }),
    [`POST ${fs}/sets/[setId]/withdraw`]: () => ({ expectedVersion: 1 }),
    [`POST ${fs}/sets/[setId]/decision`]: () => ({ expectedVersion: 2, decision: 'APPROVE' }),
    [`POST ${fs}/sets/[setId]/signatures`]: () => signature('MANAGER', sha('content')),
    [`POST ${fs}/publications`]: () => publication(ids(fs).setId),
    [`POST ${fs}/publications/[packageId]/withdraw`]: () => ({ expectedVersion: 1, code: 'ATTACHMENT_WRONG' }),
    [`POST ${fs}/publications/[packageId]/filed`]: () => ({ expectedVersion: 1, externalReference: '20270315100000', filedOn: TODAY }),
};

type Handler = (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;
type Who = { person: LedgerPerson } | { key: string };

/** One request. `bookId` asks about these ids under another book's address. */
async function ask(route: PeriodRoute, tenant: string, as: Who, bookId = ids(route.group).bookId) {
    const at: Record<string, string> = { ...ids(route.group), bookId, tenantSlug: tenant };
    // An event is asked about the asset it belongs to; the other steps about the one waiting.
    if (route.group === 'assets' && route.method !== 'GET' && !route.name.includes('/events')) at.assetId = waitingId;
    const path = route.name.slice(route.method.length + 1).replace(/\[(\w+)\]/g, (_, key: string) => at[key]);
    const headers = new Headers();
    if ('key' in as) headers.set('authorization', `Bearer ${as.key}`);
    else mockSignedIn = { userId: w.user[as.person], email: `${as.person}@example.test` };
    const body = route.method === 'GET' ? undefined : JSON.stringify(BODY[route.name]());
    if (body) headers.set('content-type', 'application/json');
    const query = QUERY[route.name];
    const handler = ((await import(route.file)) as Record<string, Handler>)[route.method];
    try {
        const req = new NextRequest(`http://localhost/api/t/${tenant}/erp/books/${bookId}/${path}${query ? `?${query}` : ''}`, { method: route.method, headers, body });
        const res = await handler(req, { params: Promise.resolve(at) });
        const json = (await res.clone().json().catch(() => null)) as { error?: { details?: { reason?: string } } } | null;
        return { status: res.status, reason: json?.error?.details?.reason ?? null };
    } finally {
        mockSignedIn = null;
    }
}

/** What T1 holds in every P18 table, versions included, to show that a refused act wrote nothing. */
async function held() {
    const where = { where: { tenantId: w.T1 } };
    const sum = { ...where, _sum: { version: true }, _count: true } as const;
    return {
        versioned: await Promise.all([
            prisma.erpAssetClass.aggregate(sum), prisma.fixedAsset.aggregate(sum), prisma.fixedAssetEvent.aggregate(sum), prisma.erpDepreciationRun.aggregate(sum),
            prisma.erpCloseRun.aggregate(sum), prisma.erpCloseItem.aggregate(sum), prisma.erpCloseImport.aggregate(sum), prisma.erpCloseAdjustment.aggregate(sum), prisma.erpPeriodReopening.aggregate(sum),
            prisma.erpReportingProfile.aggregate(sum), prisma.erpStatementComparative.aggregate(sum), prisma.erpStatementSet.aggregate(sum), prisma.erpPublicationPackage.aggregate(sum),
            prisma.erpFiscalPeriod.aggregate(sum),
        ]),
        written: await Promise.all([
            prisma.fixedAssetComponent.count(where), prisma.fixedAssetSchedule.count(where), prisma.fixedAssetAllocation.count(where), prisma.erpDepreciationLine.count(where),
            prisma.erpCloseSnapshot.count(where), prisma.erpStatementMapping.count(where), prisma.erpStatementSignature.count(where), prisma.erpJournal.count(where),
        ]),
    };
}
const denials = () => prisma.auditLog.count({ where: { tenantId: w.T1, action: 'AUTHZ_DENIED' } });

async function openAssets() {
    const clerk = await a.as('clerk');
    assets = await a.openAssetBook('ACC', '200000651', ['2026-01', '2026-02', '2026-03']);
    const { bookId, classId } = assets;
    const assetId = (await a.owned(assets, '2026-01-10', 120_000)).id;
    const second = await a.bill(assets, '2026-01-11', 50_000);
    waitingId = (await a.submitted(assets, a.draftOf(assets, second.id, '2026-01-11', 50_000))).id;
    const eventId = (await a.propose(assets, assetId, '2026-02-01', { kind: 'TRANSFER', shares: [{ costCenter: 'CC-A', shareBp: 10_000 }] })).id;
    params.assets = { bookId, classId, assetId, eventId };
    params.depreciation = { bookId, runId: (await prepareErpDepreciation(clerk, bookId, { commandId: a.cmd(), periodCode: '2026-01' })).id };
}

/** January closed and asked to open again; February brought in, adjusted and left waiting. */
async function openClose() {
    const c = await cw.company(['2026-01', '2026-02', '2026-03']);
    await c.post('2026-01-10', [closeLine('503', 'DEBIT', '75.00'), closeLine('702', 'CREDIT', '75.00')], 'BANK');
    const balances = (month: string, asOfDay: string) => importErpCloseBalances(c.owner, {
        bookId: c.bookId, periodCode: month, sourceCode: 'BANK', asOfDay, balances: [{ accountCode: '503', balance: '75.00' }], pending: [], evidenceReference: `STATEMENT-${month}`, commandId: closeCommand(),
    } as Parameters<typeof importErpCloseBalances>[1]);
    await decideErpCloseImport(c.controller, c.bookId, (await balances('2026-01', '2026-01-31')).id, { decision: 'APPROVE', expectedVersion: 1 });
    const january = await startErpCloseRun(c.owner, { bookId: c.bookId, periodCode: '2026-01', commandId: closeCommand() });
    const wrong = await proposeErpCloseAdjustment(c.owner, c.bookId, january.id, accrual() as Parameters<typeof proposeErpCloseAdjustment>[3]);
    await withdrawErpCloseAdjustment(c.owner, c.bookId, wrong.id, { expectedVersion: 1 });
    await c.signAll(january.id);
    const frozen = await freezeErpCloseRun(c.owner, c.bookId, january.id, { expectedVersion: 1 });
    await lockErpCloseRun(c.controller, c.bookId, january.id, { expectedVersion: frozen.version });
    const importId = (await balances('2026-02', '2026-02-28')).id;
    const february = await startErpCloseRun(c.owner, { bookId: c.bookId, periodCode: '2026-02', commandId: closeCommand() });
    const adjustmentId = (await proposeErpCloseAdjustment(c.owner, c.bookId, february.id, { ...accrual(), reversesOn: '2026-03-01' } as Parameters<typeof proposeErpCloseAdjustment>[3])).id;
    const reopeningId = (await requestErpPeriodReopening(c.owner, { bookId: c.bookId, ...reopening() } as Parameters<typeof requestErpPeriodReopening>[1])).id;
    params.close = { bookId: c.bookId, runId: january.id, importId, adjustmentId, reopeningId, snapshotNo: '1', itemCode: 'TRIAL_BALANCE' };
}

async function openStatements() {
    const c = await f.companyYear();
    await f.closeYear(c);
    const profileId = await f.profile(c);
    const set = await f.approved(c);
    for (const role of ['PREPARER', 'MANAGER'] as const) await recordErpStatementSignature(c.owner, c.bookId, set.id, signature(role, set.contentHash));
    const packageId = (await prepareErpPublicationPackage(c.owner, c.bookId, publication(set.id))).id;
    const comparativeId = (await proposeErpStatementComparative(c.owner, c.bookId, BODY[`POST ${fs}/comparatives`]() as unknown as Parameters<typeof proposeErpStatementComparative>[2])).id;
    const { id: accountId } = await prisma.erpAccount.findFirstOrThrow({ where: { bookId: c.bookId, code: '503' }, select: { id: true } });
    params[fs] = { bookId: c.bookId, profileId, setId: set.id, packageId, comparativeId, accountId, fileKind: 'csv', line: 'BS.B.IV.2' };
}

beforeAll(async () => {
    await w.setUp();
    await openAssets();
    await openClose();
    await openStatements();
    for (const [tenant, person] of [[w.T1, 'owner'], [w.T3, 'owner3']] as const) {
        const { plaintext, keyHash, keyPrefix } = generateApiKey();
        await prisma.tenantApiKey.create({ data: { tenantId: tenant, name: `erppra-${tenant}`, keyPrefix, keyHash, scopes: ['*'], createdById: w.user[person] } });
        keys[tenant] = plaintext;
    }
});
afterAll(async () => {
    await cw.tearDown([...a.tables(), (q) => prisma.tenantApiKey.deleteMany(q)]);
    await prisma.$disconnect();
});

/** Every route asked; what did not answer as it should. */
async function wrong(routes: readonly PeriodRoute[], want: (status: number) => boolean, asked: (route: PeriodRoute) => Promise<{ status: number; reason: string | null }>) {
    const seen: string[] = [];
    for (const route of routes) {
        const { status, reason } = await asked(route);
        if (!want(status)) seen.push(`${route.name} ${status} ${reason}`);
    }
    return seen;
}
const is = (status: number) => (seen: number) => seen === status;

describe('who reaches the assets, the close and the statements', () => {
    test('the routes on disk are the ones reviewed here, each behind one key of ERP', () => {
        expect(ROUTES).toHaveLength(HANDLERS);
        expect(ROUTES.length).toBeGreaterThanOrEqual(69);
        expect(WRITES.map((r) => r.name).sort()).toEqual(Object.keys(BODY).sort());
        expect(READS.filter((r) => r.key !== 'erp_accounting.view')).toEqual([]);
        expect(WRITES.filter((r) => !/^erp_accounting\.(accounting_manage|accounting_approve|filings_manage)$/.test(r.key))).toEqual([]);
        expect(APPROVALS).toHaveLength(13);
    });

    test.each(['owner', 'reader', 'auditor'] as const)('%s reads every one', async (person) => {
        expect(await wrong(READS, is(200), (r) => ask(r, w.T1, { person }))).toEqual([]);
    });

    test('a workspace without ERP gets 404 from every route, signed in or by key', async () => {
        const before = await held();
        expect(await wrong(ROUTES, is(404), (r) => ask(r, w.T3, { person: 'owner3' }))).toEqual([]);
        expect(await wrong(ROUTES, is(404), (r) => ask(r, w.T3, { key: keys[w.T3] }))).toEqual([]);
        expect(await held()).toEqual(before);
    });

    test('a reader and an auditor write nothing, and a clerk approves nothing: 403 with exactly one AUTHZ_DENIED row', async () => {
        const before = await held();
        const asked: Array<[LedgerPerson, readonly PeriodRoute[]]> = [['reader', WRITES], ['auditor', WRITES], ['clerk', APPROVALS]];
        for (const [person, routes] of asked) {
            for (const route of routes) {
                const rows = await denials();
                const { status } = await ask(route, w.T1, { person });
                expect([person, route.name, status, (await denials()) - rows]).toEqual([person, route.name, 403, 1]);
            }
        }
        expect(await held()).toEqual(before);
    });

    test('an API key with every scope reads, and does none of the acts: each is a person\'s', async () => {
        const before = await held();
        expect(await wrong(READS, is(200), (r) => ask(r, w.T1, { key: keys[w.T1] }))).toEqual([]);
        for (const route of WRITES) {
            const rows = await denials();
            const res = await ask(route, w.T1, { key: keys[w.T1] });
            expect([route.name, res.status, res.reason, (await denials()) - rows]).toEqual([route.name, 403, 'ERP_PERSON_REQUIRED', 1]);
        }
        expect(await held()).toEqual(before);
    });

    test('an agent and a job borrow nobody\'s hand to approve, lock, reopen or file', async () => {
        const before = await held();
        const controller = await w.ctxOf(w.T1, 'controller');
        const { bookId, runId, importId, reopeningId } = ids('close');
        const acts: Array<(ctx: RequestContext) => Promise<unknown>> = [
            (ctx) => approveErpAsset(ctx, assets.bookId, waitingId, { expectedVersion: 2 }),
            (ctx) => approveErpDepreciation(ctx, assets.bookId, ids('depreciation').runId, { expectedVersion: 1 }),
            (ctx) => decideErpCloseImport(ctx, bookId, importId, { decision: 'APPROVE', expectedVersion: 1 }),
            (ctx) => lockErpCloseRun(ctx, bookId, runId, { expectedVersion: 2 }),
            (ctx) => decideErpPeriodReopening(ctx, bookId, reopeningId, { decision: 'APPROVE', expectedVersion: 1 }),
            (ctx) => approveErpStatements(ctx, ids(fs).bookId, ids(fs).setId, { expectedVersion: 2 }),
            (ctx) => recordErpPublicationFiled(ctx, ids(fs).bookId, ids(fs).packageId, { expectedVersion: 1, externalReference: 'X-1', filedOn: TODAY }),
        ];
        for (const act of acts) {
            expect(await reasonOf(act({ ...controller, agentId: 'agent-1' }))).toBe('ERP_PERSON_REQUIRED');
            expect(await reasonOf(act({ ...controller, actorType: 'JOB' }))).toBe('ERP_PERSON_REQUIRED');
        }
        expect(await held()).toEqual(before);
    });

    test('another workspace\'s ids are not there, and its owner is no one here', async () => {
        const before = await held();
        expect(await wrong(ROUTES.filter((r) => r.name !== `GET ${fs}/catalogue`), is(404), (r) => ask(r, w.T2, { person: 'owner2' }))).toEqual([]);
        expect(await wrong(ROUTES, (s) => s === 403 || s === 404, (r) => ask(r, w.T1, { person: 'owner2' }))).toEqual([]);
        expect(await held()).toEqual(before);
    });

    test('one book\'s asset, close and statements are not there under another book of the same workspace', async () => {
        const before = await held();
        const elsewhere: Record<Group, string> = { assets: ids(fs).bookId, depreciation: ids('close').bookId, close: ids(fs).bookId, 'financial-statements': ids('close').bookId };
        const byId = ROUTES.filter((r) => r.name.includes('[') || r.name === 'POST assets' || r.name === `POST ${fs}/publications`);
        expect(byId.length).toBeGreaterThanOrEqual(43);
        expect(await wrong(byId, is(404), (r) => ask(r, w.T1, { person: 'controller' }, elsewhere[r.group]))).toEqual([]);
        expect(await held()).toEqual(before);
    });
});

describe('a permission that is gone', () => {
    test('a member lowered or removed after the proposal approves nothing; the same approval stands once restored', async () => {
        const before = await held();
        const member = { tenantId: w.T1, userId: w.user.controller };
        try {
            await prisma.tenantMembership.updateMany({ where: member, data: { role: 'EDITOR' } });
            expect(await wrong(APPROVALS, is(403), (r) => ask(r, w.T1, { person: 'controller' }))).toEqual([]);
            await prisma.tenantMembership.updateMany({ where: member, data: { role: 'OWNER', status: 'DEACTIVATED' } });
            expect(await wrong(WRITES, (s) => [401, 403, 404].includes(s), (r) => ask(r, w.T1, { person: 'controller' }))).toEqual([]);
        } finally {
            await prisma.tenantMembership.updateMany({ where: member, data: { role: 'OWNER', status: 'ACTIVE' } });
        }
        expect(await held()).toEqual(before);
        for (const name of ['POST assets/[assetId]/approve', 'POST close/imports/[importId]/decision', 'POST close/reopenings/[reopeningId]/decision']) {
            expect([name, (await ask(ROUTES.find((r) => r.name === name) as PeriodRoute, w.T1, { person: 'controller' })).status]).toEqual([name, 200]);
        }
    });

    test('a workspace that stops holding ERP keeps its records and reaches none of them until it holds it again', async () => {
        const before = await held();
        const off = await prisma.tenantModuleOptOut.create({ data: { tenantId: w.T1, module: 'ERP' } });
        try {
            expect(await wrong(ROUTES, is(404), (r) => ask(r, w.T1, { person: 'owner' }))).toEqual([]);
            expect(await wrong(ROUTES, is(404), (r) => ask(r, w.T1, { key: keys[w.T1] }))).toEqual([]);
        } finally {
            await prisma.tenantModuleOptOut.delete({ where: { id: off.id } });
        }
        expect(await held()).toEqual(before);
        expect(await wrong(READS, is(200), (r) => ask(r, w.T1, { person: 'reader' }))).toEqual([]);
    });

    test('nothing of a close is found by search, run as a job or offered to an agent', async () => {
        // The palette's search reads items, orders, accounts and assets alone (tests/unit/erp/search-reads.test.ts).
        expect(ERP_MANIFEST.search).toEqual(['erp.search.quick']);
        // Another phase may bring ERP a job of its own; the assets, the close and the statements bring none.
        expect(ERP_MANIFEST.jobs.filter((job) => /asset|deprec|close|reopen|statement|period/.test(job))).toEqual([]);
        // The bank offers agents tools of its own, none of them about these.
        expect(ERP_AGENT_TOOLS.filter((t) => /asset|close|period|depreciation|publication/i.test(t.name)).map((t) => t.name)).toEqual([]);
        const search = (await import('@/app/api/t/[tenantSlug]/search/route')) as unknown as Record<string, Handler>;
        for (const [tenant, person] of [[w.T1, 'owner'], [w.T3, 'owner3']] as const) {
            for (const q of ['Laptop', 'MEMO-1', 'DMS-ADOPT-1']) {
                mockSignedIn = { userId: w.user[person], email: `${person}@example.test` };
                const res = await search.GET(new NextRequest(`http://localhost/api/t/${tenant}/search?q=${q}`), { params: Promise.resolve({ tenantSlug: tenant }) });
                mockSignedIn = null;
                expect([tenant, q, res.status, ((await res.json()) as { hits: unknown[] }).hits]).toEqual([tenant, q, 200, []]);
            }
        }
    });

    test('ERP alone, without CRM, GRC or Audit, ran everything above; the other modules stay closed to it', async () => {
        for (const file of ['crm/accounts', 'controls', 'audits']) {
            const route = (await import(join(process.cwd(), `src/app/api/t/[tenantSlug]/${file}/route.ts`))) as Record<string, Handler>;
            mockSignedIn = { userId: w.user.owner, email: 'owner@example.test' };
            const res = await route.GET(new NextRequest(`http://localhost/api/t/${w.T1}/${file}`), { params: Promise.resolve({ tenantSlug: w.T1 }) });
            mockSignedIn = null;
            expect([file, res.status]).toEqual([file, 404]);
        }
    });
});
