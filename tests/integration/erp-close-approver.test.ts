/**
 * Whether a book's assets, month closes and annual statements need a second
 * person (Inflect Business P18; owner decision of 2026-12-22), against the
 * real database: two people until the workspace's owner says otherwise, one
 * setting for every kind of record, and a mark that stays on whatever one
 * person approved.
 */
import { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf, type LedgerPerson } from '../helpers/erp-ledger-fixture';
import { assetWorld, type AssetBook } from '../helpers/erp-assets-fixture';
import { closeCommand, closeLine, closeWorld, type CloseCompany } from '../helpers/erp-close';
import { command, statementsFixture, type StatementsCompany } from '../helpers/erp-statements-fixture';
import { runInTenantContext } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import { approveErpAsset } from '@/app-layer/usecases/erp/assets/capitalize';
import { draftErpAsset, submitErpAsset } from '@/app-layer/usecases/erp/assets/assets';
import { approveErpDepreciation, prepareErpDepreciation } from '@/app-layer/usecases/erp/assets/depreciation';
import { approveErpAssetEvent, proposeErpAssetEvent } from '@/app-layer/usecases/erp/assets/events';
import { decideErpCloseAdjustment, proposeErpCloseAdjustment } from '@/app-layer/usecases/erp/close/adjustments';
import { getErpCloseApproverSetting, setErpCloseApproverSetting } from '@/app-layer/usecases/erp/close/approver';
import { decideErpCloseImport, importErpCloseBalances } from '@/app-layer/usecases/erp/close/imports';
import { freezeErpCloseRun, lockErpCloseRun } from '@/app-layer/usecases/erp/close/lock';
import { decideErpPeriodReopening, requestErpPeriodReopening } from '@/app-layer/usecases/erp/close/reopenings';
import { startErpCloseRun } from '@/app-layer/usecases/erp/close/runs';
import { decideErpStatementComparative, listErpStatementComparatives, proposeErpStatementComparative } from '@/app-layer/usecases/erp/statements/comparatives';
import { decideErpReportingProfile, listErpReportingProfiles, proposeErpReportingProfile } from '@/app-layer/usecases/erp/statements/profiles';
import { approveErpStatements, getErpStatements, prepareErpStatements, submitErpStatements } from '@/app-layer/usecases/erp/statements/sets';

jest.mock('@/lib/storage/av-scan', () => {
    const actual = jest.requireActual('@/lib/storage/av-scan');
    return { ...actual, scanBuffer: async () => ({ status: 'CLEAN', engine: 'test', durationMs: 1 }) };
});

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);
const w = ledgerWorld(prisma, 'erpcloseone');
const a = assetWorld(prisma, w);
const cw = closeWorld(prisma, w);
const f = statementsFixture(prisma, w);

const as = (person: LedgerPerson) => a.as(person);
const set = async (person: LedgerPerson, bookId: string, secondApprover: boolean, expectedRevision: number) =>
    setErpCloseApproverSetting(await as(person), { bookId, secondApprover, expectedRevision });
/** Whatever it says now, make it say this. */
async function put(bookId: string, secondApprover: boolean) {
    const now = await getErpCloseApproverSetting(await as('owner'), { bookId });
    if (now.secondApprover !== secondApprover) await set('owner', bookId, secondApprover, now.revision);
}
const denials = (reason: string) => prisma.auditLog.count({ where: { tenantId: w.T1, action: 'AUTHZ_DENIED', detailsJson: { path: ['reason'], equals: reason } } });
const raw = async (sql: string, ...args: unknown[]) => prisma.$executeRawUnsafe(sql, ...args).then(() => 'admitted', (err: Error) => String(err.message));

let assets: AssetBook;
let close: CloseCompany;
let reopened: CloseCompany;
let year: StatementsCompany;
beforeAll(async () => {
    await w.setUp();
    assets = await a.openAssetBook('ONE', '200000771', ['2026-01', '2026-02', '2026-03', '2026-04', '2026-05', '2026-06']);
    await a.owned(assets, '2026-01-10', 120_000);
    close = await cw.company(['2026-01', '2026-02', '2026-03', '2026-04', '2026-05']);
    await close.post('2026-01-10', [closeLine('501', 'DEBIT', '75.00'), closeLine('702', 'CREDIT', '75.00')]);
    reopened = await cw.company(['2026-01']);
    year = await f.companyYear();
    await f.closeYear(year);
    await f.profile(year);
});
afterAll(async () => {
    await cw.tearDown(a.tables());
    await prisma.$disconnect();
});

describe('who decides whether one person is enough', () => {
    let bookId = '';
    beforeAll(async () => { bookId = (await cw.company(['2026-01'])).bookId; });

    it('needs two people until somebody says otherwise, and everybody who reads the books can see it', async () => {
        expect(await getErpCloseApproverSetting(await as('reader'), { bookId })).toEqual({ bookId, secondApprover: true, revision: 0, history: [], can: { change: false } });
        expect((await getErpCloseApproverSetting(await as('owner'), { bookId })).can).toEqual({ change: true });
    });

    it('is the workspace owner\'s alone: an administrator who approves is refused, on the record', async () => {
        const member = { tenantId: w.T1, userId: w.user.controller };
        await prisma.tenantMembership.updateMany({ where: member, data: { role: 'ADMIN' } });
        try {
            const admin = await as('controller');
            expect(admin.appPermissions.erp_accounting.accounting_approve).toBe(true);
            expect((await getErpCloseApproverSetting(admin, { bookId })).can).toEqual({ change: false });
            const before = await denials('ERP_CLOSE_APPROVER_OWNER_ONLY');
            expect(await reasonOf(set('controller', bookId, false, 0))).toBe('ERP_CLOSE_APPROVER_OWNER_ONLY');
            expect(await denials('ERP_CLOSE_APPROVER_OWNER_ONLY')).toBe(before + 1);
        } finally {
            await prisma.tenantMembership.updateMany({ where: member, data: { role: 'OWNER' } });
        }
        for (const person of ['clerk', 'reader', 'auditor'] as const) expect([person, await reasonOf(set(person, bookId, false, 0))]).toEqual([person, 'ERP_ACCOUNTING_APPROVE_REQUIRED']);
        const owner = await as('owner');
        const input = { bookId, secondApprover: false, expectedRevision: 0 };
        expect(await reasonOf(setErpCloseApproverSetting({ ...owner, apiKeyId: 'key-1' }, input))).toBe('ERP_PERSON_REQUIRED');
        expect(await reasonOf(setErpCloseApproverSetting({ ...owner, agentId: 'agent-1' }, input))).toBe('ERP_PERSON_REQUIRED');
        expect(await prisma.erpCloseApproverSetting.count({ where: { tenantId: w.T1 } })).toBe(0);
    });

    it('keeps every change with who made it, answers a repeat with what stands, and refuses a page that is behind', async () => {
        expect(await set('owner', bookId, false, 0)).toMatchObject({ secondApprover: false, revision: 1, replayed: false });
        expect(await set('owner', bookId, false, 0)).toMatchObject({ secondApprover: false, revision: 1, replayed: true });
        expect(await reasonOf(set('controller', bookId, true, 0))).toBe('ERP_STALE_VERSION');
        expect(await set('controller', bookId, true, 1)).toMatchObject({ secondApprover: true, revision: 2 });
        const seen = await getErpCloseApproverSetting(await as('owner'), { bookId });
        expect(seen.history.map((h) => [h.revision, h.secondApprover, h.changedByUserId])).toEqual([[2, true, w.user.controller], [1, false, w.user.owner]]);
        const rows = await prisma.auditLog.findMany({ where: { tenantId: w.T1, action: 'ERP_CLOSE_APPROVER_SETTING_CHANGED' }, orderBy: { createdAt: 'asc' } });
        expect(rows.map((r) => (r.detailsJson as { after: unknown }).after)).toEqual([{ secondApprover: false }, { secondApprover: true }]);
    });

    it('two owners at once leave one change', async () => {
        expect(await Promise.all([reasonOf(set('owner', bookId, false, 2)), reasonOf(set('controller', bookId, false, 2))])).toEqual(['resolved', 'resolved']);
        expect(await prisma.erpCloseApproverSetting.count({ where: { bookId } })).toBe(3);
        await set('owner', bookId, true, 3);
    });

    it('is written once, belongs to its workspace, and is one book\'s own', async () => {
        const row = await prisma.erpCloseApproverSetting.findFirstOrThrow({ where: { bookId }, orderBy: { revision: 'asc' } });
        expect(await raw(`UPDATE "ErpCloseApproverSetting" SET "secondApprover" = true WHERE "id" = $1`, row.id)).toContain('ERP_CLOSE_APPROVER_SETTING_FIXED');
        const foreign = await as('owner2');
        expect(await runInTenantContext(foreign, (db) => db.erpCloseApproverSetting.count())).toBe(0);
        expect(await reasonOf(setErpCloseApproverSetting(foreign, { bookId, secondApprover: false, expectedRevision: 4 }))).toBe('status-404');
        const other = (await cw.company(['2026-01'])).bookId;
        await set('owner', bookId, false, 4);
        expect((await getErpCloseApproverSetting(await as('owner'), { bookId: other })).secondApprover).toBe(true);
    });
});

// ─── Every kind of record ─────────────────────────────────────────────────

/** A record the owner prepared, waiting, and how anybody asks to approve it. */
interface Waiting { readonly id: string; approve(ctx: RequestContext): Promise<unknown> }
interface Kind {
    readonly table: string;
    readonly refusal: string;
    readonly audit: string;
    book(): string;
    /** The nth of its kind, prepared by the owner. */
    prepare(n: number): Promise<Waiting>;
    /** Who approved it and what it is marked with. */
    stored(id: string): Promise<{ by: string | null; alone: boolean }>;
}
const decided = (r: { decidedByUserId: string | null; approvedAlone: boolean }) => ({ by: r.decidedByUserId, alone: r.approvedAlone });
const approvedBy = (r: { approvedByUserId: string | null; approvedAlone: boolean }) => ({ by: r.approvedByUserId, alone: r.approvedAlone });

/** One close run stands open for the entries proposed on it. */
let openRun: Promise<string> | null = null;
const runForEntries = () => (openRun ??= startErpCloseRun(close.owner, { bookId: close.bookId, periodCode: '2026-04', commandId: closeCommand() }).then((r) => r.id));

/** The facts the year already stands on, proposed again under other evidence. */
async function proposeProfile(evidenceReference: string) {
    const facts = await prisma.erpReportingProfile.findFirstOrThrow({ where: { bookId: year.bookId, profileStatus: 'APPROVED' } });
    return proposeErpReportingProfile(year.owner, year.bookId, {
        commandId: command(), fiscalYear: 2026, framework: 'NAS', entitySize: 'SMALL', auditRequired: false, activityStatus: 'ACTIVE', groupPosition: 'NONE',
        components: facts.componentsJson as unknown as Parameters<typeof proposeErpReportingProfile>[2]['components'], evidenceReference,
    });
}
async function freshProfile(evidenceReference: string) {
    const p = await proposeProfile(evidenceReference);
    await decideErpReportingProfile(year.controller, year.bookId, p.id, { expectedVersion: 1, decision: 'APPROVE' });
}

const KINDS: readonly Kind[] = [
    {
        table: 'FixedAsset', refusal: 'ERP_ASSET_SELF_APPROVAL', audit: 'ERP_ASSET_APPROVED', book: () => assets.bookId,
        async prepare() {
            const owner = await as('owner');
            const bill = await a.bill(assets, '2026-01-12', 60_000);
            const draft = await draftErpAsset(owner, assets.bookId, a.draftOf(assets, bill.id, '2026-06-12', 60_000, { acquiredOn: '2026-01-12' }));
            const row = await submitErpAsset(owner, assets.bookId, draft.id, { expectedVersion: draft.version });
            return { id: row.id, approve: (ctx) => approveErpAsset(ctx, assets.bookId, row.id, { expectedVersion: row.version }) };
        },
        stored: async (id) => approvedBy(await prisma.fixedAsset.findUniqueOrThrow({ where: { id } })),
    },
    {
        table: 'FixedAssetEvent', refusal: 'ERP_ASSET_SELF_APPROVAL', audit: 'ERP_ASSET_CHANGE_APPROVED', book: () => assets.bookId,
        async prepare() {
            const asset = await a.owned(assets, '2026-01-15', 30_000, { inServiceOn: '2026-06-15' });
            const row = await proposeErpAssetEvent(await as('owner'), assets.bookId, asset.id, {
                commandId: a.cmd(), effectiveOn: '2026-06-20', reference: 'PROT-1', change: { kind: 'TRANSFER', shares: [{ costCenter: 'CC-A', shareBp: 10_000 }] },
            });
            return { id: row.id, approve: (ctx) => approveErpAssetEvent(ctx, assets.bookId, asset.id, row.id, { expectedVersion: row.version }) };
        },
        stored: async (id) => decided(await prisma.fixedAssetEvent.findUniqueOrThrow({ where: { id } })),
    },
    {
        table: 'ErpDepreciationRun', refusal: 'ERP_ASSET_SELF_APPROVAL', audit: 'ERP_DEPRECIATION_POSTED', book: () => assets.bookId,
        async prepare(n) {
            const row = await prepareErpDepreciation(await as('owner'), assets.bookId, { commandId: a.cmd(), periodCode: `2026-0${n}` });
            return { id: row.id, approve: (ctx) => approveErpDepreciation(ctx, assets.bookId, row.id, { expectedVersion: row.version }) };
        },
        stored: async (id) => approvedBy(await prisma.erpDepreciationRun.findUniqueOrThrow({ where: { id } })),
    },
    {
        table: 'ErpCloseRun', refusal: 'ERP_CLOSE_SELF_APPROVAL', audit: 'ERP_CLOSE_LOCKED', book: () => close.bookId,
        async prepare(n) {
            const run = await startErpCloseRun(close.owner, { bookId: close.bookId, periodCode: `2026-0${n}`, commandId: closeCommand() });
            await close.signAll(run.id);
            const frozen = await freezeErpCloseRun(close.owner, close.bookId, run.id, { expectedVersion: 1 });
            return { id: run.id, approve: (ctx) => lockErpCloseRun(ctx, close.bookId, run.id, { expectedVersion: frozen.version }) };
        },
        stored: async (id) => {
            const r = await prisma.erpCloseRun.findUniqueOrThrow({ where: { id } });
            return { by: r.lockedByUserId, alone: r.approvedAlone };
        },
    },
    {
        table: 'ErpCloseImport', refusal: 'ERP_CLOSE_IMPORT_SELF_APPROVAL', audit: 'ERP_CLOSE_IMPORT_APPROVED', book: () => close.bookId,
        async prepare(n) {
            const row = await importErpCloseBalances(close.owner, {
                bookId: close.bookId, periodCode: '2026-05', sourceCode: 'BANK', asOfDay: '2026-05-31', balances: [{ accountCode: '503', balance: '0.00' }], pending: [],
                evidenceReference: `STATEMENT-${n}`, commandId: closeCommand(),
            });
            return { id: row.id, approve: (ctx) => decideErpCloseImport(ctx, close.bookId, row.id, { decision: 'APPROVE', expectedVersion: 1 }) };
        },
        stored: async (id) => decided(await prisma.erpCloseImport.findUniqueOrThrow({ where: { id } })),
    },
    {
        table: 'ErpCloseAdjustment', refusal: 'ERP_CLOSE_ADJUSTMENT_SELF_APPROVAL', audit: 'ERP_CLOSE_ADJUSTMENT_POSTED', book: () => close.bookId,
        async prepare(n) {
            const row = await proposeErpCloseAdjustment(close.owner, close.bookId, await runForEntries(), {
                adjustmentKind: 'OTHER', lines: [closeLine('602', 'DEBIT', '9.00'), closeLine('601', 'CREDIT', '9.00')], evidenceReference: `NOTE-${n}`, commandId: closeCommand(),
            } as Parameters<typeof proposeErpCloseAdjustment>[3]);
            return { id: row.id, approve: (ctx) => decideErpCloseAdjustment(ctx, close.bookId, row.id, { decision: 'APPROVE', expectedVersion: 1 }) };
        },
        stored: async (id) => decided(await prisma.erpCloseAdjustment.findUniqueOrThrow({ where: { id } })),
    },
    {
        table: 'ErpPeriodReopening', refusal: 'ERP_REOPENING_SELF_APPROVAL', audit: 'ERP_PERIOD_REOPENED', book: () => reopened.bookId,
        async prepare() {
            if ((await reopened.period('2026-01')).status === 'OPEN') await reopened.closeMonth('2026-01');
            const row = await requestErpPeriodReopening(reopened.owner, {
                bookId: reopened.bookId, periodCode: '2026-01', periodVersion: (await reopened.period('2026-01')).version, requestCode: 'LATE_DOCUMENT', evidenceReference: 'MEMO-1', commandId: closeCommand(),
            });
            return { id: row.id, approve: (ctx) => decideErpPeriodReopening(ctx, reopened.bookId, row.id, { decision: 'APPROVE', expectedVersion: 1 }) };
        },
        stored: async (id) => decided(await prisma.erpPeriodReopening.findUniqueOrThrow({ where: { id } })),
    },
    {
        table: 'ErpReportingProfile', refusal: 'ERP_REPORTING_PROFILE_SELF_APPROVAL', audit: 'ERP_REPORTING_PROFILE_APPROVED', book: () => year.bookId,
        async prepare(n) {
            const row = await proposeProfile(`DMS-PROFILE-${n}0`);
            return { id: row.id, approve: (ctx) => decideErpReportingProfile(ctx, year.bookId, row.id, { expectedVersion: 1, decision: 'APPROVE' }) };
        },
        stored: async (id) => decided(await prisma.erpReportingProfile.findUniqueOrThrow({ where: { id } })),
    },
    {
        table: 'ErpStatementComparative', refusal: 'ERP_STATEMENT_COMPARATIVE_SELF_APPROVAL', audit: 'ERP_STATEMENT_COMPARATIVE_APPROVED', book: () => year.bookId,
        async prepare(n) {
            const row = await proposeErpStatementComparative(year.owner, year.bookId, {
                commandId: command(), fiscalYear: 2025, currency: 'BGN', statedIn: 'EXACT', evidenceReference: `DMS-FS-${n}`, lines: [{ line: 'BS.B.IV.2', amount: '0.00' }, { line: 'BS.C.I', amount: '0.00' }],
            });
            return { id: row.id, approve: (ctx) => decideErpStatementComparative(ctx, year.bookId, row.id, { expectedVersion: 1, decision: 'APPROVE' }) };
        },
        stored: async (id) => decided(await prisma.erpStatementComparative.findUniqueOrThrow({ where: { id } })),
    },
    {
        table: 'ErpStatementSet', refusal: 'ERP_STATEMENTS_SELF_APPROVAL', audit: 'ERP_STATEMENTS_APPROVED', book: () => year.bookId,
        async prepare(n) {
            // Statements are prepared again only when something they rest on changed.
            if (n > 1) await freshProfile(`DMS-SET-${n}`);
            const row = await prepareErpStatements(year.owner, year.bookId, { commandId: command(), fiscalYear: 2026, basis: 'FINAL' });
            await submitErpStatements(year.owner, year.bookId, row.id, { expectedVersion: 1 });
            return { id: row.id, approve: (ctx) => approveErpStatements(ctx, year.bookId, row.id, { expectedVersion: 2 }) };
        },
        stored: async (id) => approvedBy(await prisma.erpStatementSet.findUniqueOrThrow({ where: { id } })),
    },
];

describe('one setting for every kind of record', () => {
    it.each(KINDS.map((k) => [k.table, k] as const))('%s: a second person by default; alone only where the owner allows it, and it says so for good', async (_table, kind) => {
        const [owner, controller] = [await as('owner'), await as('controller')];
        await put(kind.book(), true);
        const first = await kind.prepare(1);
        const before = await denials(kind.refusal);
        expect(await reasonOf(first.approve(owner))).toBe(kind.refusal);
        expect(await denials(kind.refusal)).toBe(before + 1);
        expect(await kind.stored(first.id)).toEqual({ by: null, alone: false });

        await put(kind.book(), false);
        expect(await reasonOf(first.approve(owner))).toBe('resolved');
        expect(await kind.stored(first.id)).toEqual({ by: w.user.owner, alone: true });
        const [audit] = await prisma.auditLog.findMany({ where: { tenantId: w.T1, entityId: first.id, action: kind.audit } });
        expect(audit?.detailsJson).toMatchObject({ approvedAlone: true });

        // A second person approving is a second person, whatever the setting says.
        const second = await kind.prepare(2);
        expect(await reasonOf(second.approve(controller))).toBe('resolved');
        expect(await kind.stored(second.id)).toEqual({ by: w.user.controller, alone: false });

        // Turning it back on asks the next one for a second person, and never clears the mark.
        await put(kind.book(), true);
        const third = await kind.prepare(3);
        expect(await reasonOf(third.approve(owner))).toBe(kind.refusal);
        expect(await reasonOf(third.approve(controller))).toBe('resolved');
        expect((await kind.stored(first.id)).alone).toBe(true);
        expect(await raw(`UPDATE "${kind.table}" SET "approvedAlone" = false, "version" = "version" + 1 WHERE "id" = $1`, first.id)).toMatch(/_two_people|ERP_[A-Z_]+/);
        expect((await kind.stored(first.id)).alone).toBe(true);
    });

    it('the reads say whether the person who prepared it may approve it', async () => {
        await put(year.bookId, true);
        await freshProfile('DMS-SET-READS');
        const set1 = await prepareErpStatements(year.owner, year.bookId, { commandId: command(), fiscalYear: 2026, basis: 'FINAL' });
        await submitErpStatements(year.clerk, year.bookId, set1.id, { expectedVersion: 1 });
        const seen = async () => {
            const s = await getErpStatements(year.owner, year.bookId, set1.id);
            return [s.onePersonAllowed, s.can.approve, (await listErpReportingProfiles(year.owner, year.bookId)).onePersonAllowed, (await listErpStatementComparatives(year.owner, year.bookId)).onePersonAllowed];
        };
        expect(await seen()).toEqual([false, false, false, false]);
        await put(year.bookId, false);
        expect(await seen()).toEqual([true, true, true, true]);
        await put(year.bookId, true);
    });
});

describe('turning it on while one person approves', () => {
    it('is approved under the old rule or refused, never in between, and a second person finishes what was refused', async () => {
        const kind = KINDS[0];
        const [owner, controller] = [await as('owner'), await as('controller')];
        for (const i of [0, 1, 2, 3]) {
            await put(kind.book(), false);
            const { revision } = await getErpCloseApproverSetting(owner, { bookId: kind.book() });
            const p = await kind.prepare(1);
            const acts = [() => p.approve(owner), () => set('controller', kind.book(), true, revision)];
            const [x, y] = i % 2 ? [acts[1], acts[0]] : acts;
            const [ax, ay] = await Promise.all([reasonOf(x()), reasonOf(y())]);
            const row = await kind.stored(p.id);
            expect([`resolved/${w.user.owner}/true`, `${kind.refusal}/null/false`]).toContain(`${i % 2 ? ay : ax}/${row.by}/${row.alone}`);
            if (row.by === null) {
                expect(await reasonOf(p.approve(controller))).toBe('resolved');
                expect(await kind.stored(p.id)).toEqual({ by: w.user.controller, alone: false });
            }
            expect(await prisma.erpSourceEvent.count({ where: { tenantId: w.T1, sourceSystem: 'ERP_ASSETS', sourceId: p.id } })).toBe(1);
        }
    });
});
