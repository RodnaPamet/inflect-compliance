/**
 * Who decides that a filing is owed, and what the year's calendar says
 * (Inflect Business P19), against the real database. The rules propose; two
 * people decide, unless the workspace's owner allows one.
 */
import { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { taxWorld } from '../helpers/erp-tax-fixture';
import { filingWorld } from '../helpers/erp-filing-fixture';
import { activateNapAuthority, createErpFiling, requestNapAuthority } from '@/app-layer/usecases/erp/filings';
import { getErpFilingApproverSetting, setErpFilingApproverSetting } from '@/app-layer/usecases/erp/filing/approver';
import { prepareErpFilingAttempt } from '@/app-layer/usecases/erp/filing/attempts';
import { recordErpFilingNotSent } from '@/app-layer/usecases/erp/filing/attempt-outcomes';
import { withdrawErpFilingPacket } from '@/app-layer/usecases/erp/filing/packets';
import type { FilingPacketService } from '@/app-layer/usecases/erp/filing/packet-service';
import { getErpFilingCalendar } from '@/app-layer/usecases/erp/filing/register';
import { decideErpFilingScope, getErpFilingScopeInForce, listErpFilingScopes, proposeErpFilingScope, type ErpFilingScopeInput } from '@/app-layer/usecases/erp/filing/scope';
import { standingsInTx } from '@/app-layer/usecases/erp/filing/standing';
import { runInTenantContext } from '@/lib/db-context';
import type { ErpPacketService } from '@/lib/erp/filing/contract';
import type { SaftScopeFacts } from '@/lib/erp/filing/scope-rules';

const mockServiceOf = (service: ErpPacketService): FilingPacketService => ({
    service,
    rulesOf: () => ({ version: 'stand-in/1', hash: 'c'.repeat(64) }),
    readSourceHash: async () => 'b'.repeat(64),
    buildStep: async () => ({ done: true, parts: [{ partKind: 'SAFT_XML', partNo: 1, bytes: Buffer.from('x'), recordCount: 1 }], content: {}, findings: [], contributorUserIds: [] }),
    correctionBasis: () => 'STATUTORY_CORRECTION',
    handoffRefusal: () => null,
    fileOf: () => ({ fileName: 'x.xml', contentType: 'application/xml' }),
});
jest.mock('@/app-layer/usecases/erp/filing/services', () => ({ packetServiceOf: (s: ErpPacketService) => mockServiceOf(s) }));

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);
const w = ledgerWorld(prisma, 'erpfilscope');
const t = taxWorld(prisma, w);
const f = filingWorld(prisma, w, t);

const SHA = 'd'.repeat(64);
let books = 0;
const newBook = () => t.openTaxBook(`FS${++books}`, `2000009${String(50 + books)}`, ['2026-01'], { reviewed: false });

/** A large company of 2023: the first group, from January 2026. */
const LARGE: SaftScopeFacts = {
    service: 'SAF_T', foundedYear: 2001, vatRegistered: true, exemptKind: null, leftScopeOn: null, years: [{ year: 2023, size: 'LARGE', netSalesMinor: 20_000_000_000, napReceiptsMinor: null }],
};
const EXEMPT: SaftScopeFacts = { ...LARGE, exemptKind: 'PENSION_FUND', years: [] };
const stated = (bookId: string, over: Partial<ErpFilingScopeInput> = {}): ErpFilingScopeInput => ({
    bookId, facts: LARGE, scopeDecision: 'IN_SCOPE', effectiveFrom: '2026-01-01', basisCode: 'SAFT_COHORT_1', proofRef: 'DMS-114', proofSha256: SHA, commandId: t.cmd(), ...over,
});
const notOwed = (bookId: string) => stated(bookId, { facts: EXEMPT, scopeDecision: 'OUT_OF_SCOPE', basisCode: 'SAFT_EXEMPT_KIND' });

beforeAll(w.setUp);
afterAll(async () => {
    await w.tearDown(f.tables());
    await prisma.$disconnect();
});

describe('stating a position', () => {
    it('takes what the rules give for the facts, once, and keeps the facts and the rules beside it', async () => {
        const { bookId } = await newBook();
        const owner = await t.as('owner');
        const input = stated(bookId);
        const s = await proposeErpFilingScope(owner, input);
        expect(s).toMatchObject({ revision: 1, scopeStatus: 'PROPOSED', basisCode: 'SAFT_COHORT_1', effectiveTo: null, stated: { facts: LARGE, proposal: { cohort: 1, confidence: 'CONFIRMED' } }, replayed: false });
        expect(await proposeErpFilingScope(owner, input)).toMatchObject({ id: s.id, replayed: true });
        expect(await reasonOf(proposeErpFilingScope(owner, { ...input, proofRef: 'DMS-115' }))).toBe('ERP_COMMAND_REUSED');
        expect(await reasonOf(proposeErpFilingScope(owner, stated(bookId)))).toBe('ERP_FILING_SCOPE_PROPOSED');
        // Stated is not decided: nothing is in force yet.
        expect(await getErpFilingScopeInForce(owner, { bookId, service: 'SAF_T', periodLabel: '2026-01' })).toMatchObject({ scope: null, datasetKind: 'MONTHLY' });
    });

    it('refuses an answer the rules do not give, unless an adviser\'s opinion carries it', async () => {
        const { bookId } = await newBook();
        const owner = await t.as('owner');
        const wrong = stated(bookId, { scopeDecision: 'OUT_OF_SCOPE', basisCode: 'SAFT_NOT_YET_DUE' });
        await expect(proposeErpFilingScope(owner, wrong)).rejects.toMatchObject({ details: { reason: 'ERP_FILING_SCOPE_NOT_PROPOSED', proposal: { cohort: 1 } } });
        for (const bad of [
            stated(bookId, { proofSha256: 'nope' }), stated(bookId, { effectiveTo: '2025-01-01' }), stated(bookId, { basisCode: 'CIT_COMPANY' }),
            stated(bookId, { facts: { ...LARGE, years: [...LARGE.years, ...LARGE.years] } }), stated(bookId, { facts: { ...LARGE, years: [{ ...LARGE.years[0], netSalesMinor: -1 }] } }),
            stated(bookId, { facts: { ...LARGE, leftScopeOn: '2026-02-30' } }),
        ]) expect(await reasonOf(proposeErpFilingScope(owner, bad))).toBe('ERP_FIELD_INVALID');
        const clerk = await t.as('clerk');
        expect(await reasonOf(proposeErpFilingScope(clerk, stated(bookId)))).toBe('ERP_FILINGS_MANAGE_REQUIRED');
        expect(await proposeErpFilingScope(owner, { ...wrong, basisCode: 'ADVISER_OPINION', commandId: t.cmd() })).toMatchObject({ scopeStatus: 'PROPOSED', basisCode: 'ADVISER_OPINION' });
    });
});

describe('deciding', () => {
    it('takes another person, and records nothing when the one who stated it tries', async () => {
        const { bookId } = await newBook();
        const [owner, controller] = [await t.as('owner'), await t.as('controller')];
        const s = await proposeErpFilingScope(owner, stated(bookId));
        expect((await listErpFilingScopes(owner, { bookId })).rows[0].can).toEqual({ approve: false, decline: true });
        expect((await listErpFilingScopes(controller, { bookId })).rows[0].can).toEqual({ approve: true, decline: true });
        expect(await reasonOf(decideErpFilingScope(owner, s.id, { expectedVersion: 1, outcome: 'APPROVED' }))).toBe('ERP_FILING_SELF_APPROVAL');
        expect(await prisma.auditLog.count({ where: { tenantId: w.T1, action: 'AUTHZ_DENIED', entityId: s.id } })).toBe(1);
        expect(await reasonOf(decideErpFilingScope(controller, s.id, { expectedVersion: 7, outcome: 'APPROVED' }))).toBe('ERP_STALE_VERSION');
        const race = await Promise.allSettled([
            decideErpFilingScope(controller, s.id, { expectedVersion: 1, outcome: 'APPROVED' }), decideErpFilingScope(owner, s.id, { expectedVersion: 1, outcome: 'DECLINED' }),
        ]);
        expect(race.map((x) => x.status).sort()).toEqual(['fulfilled', 'rejected']);
        const row = await prisma.erpFilingScope.findFirstOrThrow({ where: { id: s.id } });
        expect(row).toMatchObject({ version: 2, approvedAlone: false });
        const [by, outcome] = row.scopeStatus === 'APPROVED' ? [controller, 'APPROVED' as const] : [owner, 'DECLINED' as const];
        expect(await decideErpFilingScope(by, s.id, { expectedVersion: 1, outcome })).toMatchObject({ replayed: true });
        expect(await reasonOf(decideErpFilingScope(by, s.id, { expectedVersion: 2, outcome }))).toBe('ERP_FILING_SCOPE_DECIDED');
    });

    it('lets one person decide only where the owner allowed it, and marks what they decided alone', async () => {
        const { bookId } = await newBook();
        const [owner, controller, clerk] = [await t.as('owner'), await t.as('controller'), await t.as('clerk')];
        // An administrator of the books is not the workspace's owner.
        const admin = { ...controller, role: 'ADMIN' as const, appPermissions: { ...controller.appPermissions, admin: { ...controller.appPermissions.admin, tenant_lifecycle: false } } };
        expect(await reasonOf(setErpFilingApproverSetting(admin, { bookId, secondApprover: false, expectedRevision: 0 }))).toBe('ERP_FILING_APPROVER_OWNER_ONLY');
        expect(await reasonOf(setErpFilingApproverSetting(clerk, { bookId, secondApprover: false, expectedRevision: 0 }))).toBe('ERP_ACCOUNTING_APPROVE_REQUIRED');
        expect((await getErpFilingApproverSetting(admin, { bookId })).can).toEqual({ change: false });

        const s = await proposeErpFilingScope(owner, stated(bookId));
        expect(await setErpFilingApproverSetting(owner, { bookId, secondApprover: false, expectedRevision: 0 })).toMatchObject({ secondApprover: false, revision: 1, replayed: false });
        expect(await setErpFilingApproverSetting(owner, { bookId, secondApprover: false, expectedRevision: 0 })).toMatchObject({ revision: 1, replayed: true });
        expect(await reasonOf(setErpFilingApproverSetting(owner, { bookId, secondApprover: true, expectedRevision: 0 }))).toBe('ERP_STALE_VERSION');
        expect(await decideErpFilingScope(owner, s.id, { expectedVersion: 1, outcome: 'APPROVED' })).toMatchObject({ scopeStatus: 'APPROVED', approvedAlone: true });

        expect(await setErpFilingApproverSetting(owner, { bookId, secondApprover: true, expectedRevision: 1 })).toMatchObject({ revision: 2 });
        const next = await proposeErpFilingScope(owner, stated(bookId));
        expect(await reasonOf(decideErpFilingScope(owner, next.id, { expectedVersion: 1, outcome: 'APPROVED' }))).toBe('ERP_FILING_SELF_APPROVAL');
        const setting = await getErpFilingApproverSetting(clerk, { bookId });
        expect(setting).toMatchObject({ secondApprover: true, revision: 2, can: { change: false } });
        expect(setting.history.map((h) => [h.revision, h.secondApprover])).toEqual([[2, true], [1, false]]);
    });

    it('decides nothing is owed only once what was under way is closed', async () => {
        const { bookId, taxpayerId } = await newBook();
        const [owner, controller] = [await t.as('owner'), await t.as('controller')];
        await f.approveScope(bookId, 'SAF_T');
        await f.approveRules(bookId, 'SAF_T', '2026-01');
        const packet = await f.approved(bookId, 'SAF_T', '2026-01');
        const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
        const requested = await requestNapAuthority(owner, {
            taxpayerId, representativeRef: 'REP-1', services: ['SAF_T'], credentialKind: 'KEP', secretRef: 'vault://synthetic/nap', delegationEvidenceRef: 'DEL-1', validFrom: day(-1), validTo: day(30),
        } as Parameters<typeof requestNapAuthority>[1]);
        const authority = await activateNapAuthority(controller, requested.authority.id, { activationCode: requested.activationCode, expectedVersion: 1 });
        const attempt = await prepareErpFilingAttempt(owner, { packetId: packet.id, authorityId: authority.id, ownerUserId: owner.userId as string, commandId: t.cmd() });

        const s = await proposeErpFilingScope(owner, notOwed(bookId));
        const approve = () => decideErpFilingScope(controller, s.id, { expectedVersion: 1, outcome: 'APPROVED' });
        await expect(approve()).rejects.toMatchObject({ details: { reason: 'ERP_FILING_ATTEMPT_OPEN', attemptId: attempt.id } });
        await recordErpFilingNotSent(owner, attempt.id, { expectedVersion: 1, code: 'CANCELLED_BEFORE_HANDOFF', commandId: t.cmd() });
        await expect(approve()).rejects.toMatchObject({ details: { reason: 'ERP_FILING_PACKET_OPEN', packetId: packet.id } });
        await withdrawErpFilingPacket(controller, packet.id, { expectedVersion: packet.version, code: 'NOT_SUBMITTED' });
        expect(await approve()).toMatchObject({ scopeStatus: 'APPROVED' });
        expect(await getErpFilingScopeInForce(owner, { bookId, service: 'SAF_T', periodLabel: '2026-01' })).toMatchObject({ scope: { id: s.id, scopeDecision: 'OUT_OF_SCOPE' } });
        const page = await listErpFilingScopes(owner, { bookId, service: 'SAF_T', limit: 1 });
        expect(page.nextCursor).toBe(s.id);
        expect((await listErpFilingScopes(owner, { bookId, service: 'SAF_T', cursor: page.nextCursor as string })).rows).toHaveLength(1);
        await expect(getErpFilingScopeInForce(await t.as('owner2'), { bookId, service: 'SAF_T', periodLabel: '2026-01' })).rejects.toMatchObject({ status: 404 });
    });
});

describe('the calendar', () => {
    const NOW = new Date('2026-04-02T09:00:00Z');
    it('lists what a year asks for with its day, its owner and one next step', async () => {
        const { bookId } = await newBook();
        const reader = await t.as('reader');
        const before = await getErpFilingCalendar(reader, { bookId, year: 2026 }, NOW);
        const row = (c: typeof before, service: string, periodLabel: string) => c.rows.find((r) => r.service === service && r.periodLabel === periodLabel);
        // Nobody decided yet: shown, asked about, and not called late.
        expect(row(before, 'SAF_T', '2026-01')).toMatchObject({ position: 'UNDECIDED', dueDay: '2026-03-02', nominalDay: '2026-02-28', moved: true, overdue: false, nextStep: 'DECIDE_SCOPE' });
        await f.approveScope(bookId, 'SAF_T');
        await f.approveScope(bookId, 'CIT_ANNUAL_RETURN', 'OUT_OF_SCOPE');
        const after = await getErpFilingCalendar(reader, { bookId, year: 2026 }, NOW);
        expect(row(after, 'SAF_T', '2026-01')).toMatchObject({ position: 'IN_SCOPE', overdue: true, settled: false, nextStep: 'PREPARE_PACKET' });
        expect(row(after, 'SAF_T', '2026-03')).toMatchObject({ dueDay: '2026-04-30', overdue: false, nextStep: 'PREPARE_PACKET' });
        expect(row(after, 'SAF_T', '2026-04')).toMatchObject({ nextStep: 'WAIT_FOR_PERIOD_END' });
        expect(row(after, 'SAF_T', '2026')).toMatchObject({ datasetKind: 'ANNUAL', dueDay: '2027-06-30' });
        expect(row(after, 'CIT_ANNUAL_RETURN', '2026')).toMatchObject({ position: 'OUT_OF_SCOPE', settled: true, nextStep: 'NONE' });
        // VAT keeps to its own service and is only shown here.
        expect(row(after, 'VAT_RETURN', '2026-01')).toMatchObject({ dueDay: '2026-02-16', overdue: true, nextStep: 'USE_TAX_PACKAGES', packet: null, attempt: null });
        expect(row(after, 'VIES_RETURN', '2026-01')).toBeUndefined();
        expect(after).toMatchObject({ today: '2026-04-02', can: { prepareAttempt: false } });
        const days = after.rows.map((r) => r.dueDay ?? '9999');
        expect(days).toEqual([...days].sort());

        await f.draft(bookId, 'SAF_T', '2026-01');
        await createErpFiling(await t.as('owner'), { bookId, service: 'SAF_T', periodLabel: '2026-03-01..2026-03-09', deadline: '2026-04-20' });
        const last = await getErpFilingCalendar(await t.as('owner'), { bookId, year: 2026 }, NOW);
        expect(row(last, 'SAF_T', '2026-01')).toMatchObject({ nextStep: 'SUBMIT_PACKET', packet: { packetStatus: 'DRAFT', revision: 1 } });
        expect(row(last, 'SAF_T', '2026-03-01..2026-03-09')).toMatchObject({ datasetKind: 'ON_DEMAND', dueDay: '2026-04-20', nominalDay: null });
        const same = await runInTenantContext(reader, (db) => standingsInTx(db, reader, bookId, ['2026-01'], NOW));
        expect(same('SAF_T', '2026-01').nextStep).toBe('SUBMIT_PACKET');
    });

    it('refuses what is not a year', async () => {
        const { bookId } = await newBook();
        const reader = await t.as('reader');
        for (const year of [26, 1999, 2099, 2026.5]) expect([year, await reasonOf(getErpFilingCalendar(reader, { bookId, year }))]).toEqual([year, 'ERP_FIELD_INVALID']);
        expect((await getErpFilingCalendar(reader, { bookId, year: 2098 })).rows.length).toBeGreaterThan(0);
    });
});
