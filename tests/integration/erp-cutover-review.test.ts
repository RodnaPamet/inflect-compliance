/**
 * P27.H — THE REVIEW OF WHO REACHES THE MOVE TO ERP (Inflect Business), against
 * the real database with row-level security live. Written by somebody who did
 * not build P27, to find how it breaks. Three kinds of workspace: ERP alone,
 * CRM and ERP together, and a GRC and Audit workspace with neither.
 *
 *  1. ERP alone, then both modules, then each one taken away: what P27 added is
 *     not there for a workspace without ERP, its jobs and events stop, and the
 *     records come back as they were.
 *  2. Every P27 command, given the ids of another workspace or book, finds
 *     nothing and writes nothing; an API key, an agent and a job do no act of a
 *     person's. The table of commands is held against the source.
 *  3. The GRC and Audit workspace holds no row, key or page of P27, and its
 *     people read the same before and after.
 *  4. Two people release ERP after a restore at once, and a release that dies
 *     half way releases nothing.
 *
 * Not repeated here: that no table is read across workspaces
 * (`erp-cutover-tables-isolation`), the restore (`erp-cutover-restore*`), acts
 * that stop half way (`erp-cutover-failure-review`), and one month compared,
 * closed, corrected and restored (`erp-cutover-close-review`). P27's routes and
 * pages have suites of their own; here a page is asked of the gate it goes
 * through.
 */
const died = { on: null as string | null };
jest.mock('@/app-layer/events/audit', () => {
    const real = jest.requireActual('@/app-layer/events/audit');
    return {
        ...real,
        logEvent: async (...args: unknown[]) => {
            if (died.on !== null && (args[2] as { action?: string }).action === died.on) throw new Error('The process died here.');
            return real.logEvent(...args);
        },
    };
});

import { readdirSync, readFileSync } from 'fs';
import type { PrismaClient } from '@prisma/client';
import { NextRequest } from 'next/server';
import { prismaTestClient } from '../helpers/db';
import { MOVE_ACTS, MOVE_LISTS, MOVE_READS, MOVE_WORKSPACE_ACTS, seedMove, type MoveIds } from '../helpers/erp-cutover-commands';
import {
    CUTOVER_DAY, CUTOVER_NOW, RESTORE_SIGN_OFF, SALES_ACCOUNTS, crmBesideErp, cutoverCommand, cutoverPath, eraseWorkspaceRows, issuingBook, saleOf, sourceOf, workspaceContent, workspaceCounts, type CutoverPath,
} from '../helpers/erp-cutover-path';
import { reasonOf } from '../helpers/erp-ledger-fixture';
import { rawRows } from '../helpers/erp-raw-rows';
import type { RequestContext } from '@/app-layer/types';
import { executorRegistry } from '@/app-layer/jobs/executor-registry';
import { dispatchModuleOutbox } from '@/app-layer/jobs/module-outbox-dispatch';
import { listAudits } from '@/app-layer/usecases/audit';
import { listControls } from '@/app-layer/usecases/control/queries';
import { getCrmInvoiceIntent, type CrmInvoiceIntentView } from '@/app-layer/usecases/crm/invoice-intents';
import { createErpBook, openErpFiscalPeriod } from '@/app-layer/usecases/erp/books';
import { activateErpArea } from '@/app-layer/usecases/erp/cutover/activation';
import { answerErpCutoverItem } from '@/app-layer/usecases/erp/cutover/checklist';
import { planErpCutover } from '@/app-layer/usecases/erp/cutover/cutovers';
import { recordErpDrill } from '@/app-layer/usecases/erp/cutover/drills';
import { appendErpAuthorityChangedInTx, appendErpEffectUnconfirmedInTx } from '@/app-layer/usecases/erp/cutover/events';
import { setAsideErpMigrationRow } from '@/app-layer/usecases/erp/cutover/migration-load';
import { postErpSalesDocument } from '@/app-layer/usecases/erp/document-posting';
import { releaseErpRestoreHold } from '@/app-layer/usecases/erp/restore-checks';
import { placeErpRestoreHold, readErpRestoreStanding } from '@/app-layer/usecases/erp/restore-hold';
import { issueErpSalesInvoice } from '@/app-layer/usecases/erp/sales-documents';
import { setOrganizationModuleGrantAsPlatform } from '@/app-layer/usecases/org-module-grants';
import { listRisks } from '@/app-layer/usecases/risk';
import { runInTenantContext } from '@/lib/db-context';
import { assertModuleAdmitsRequest } from '@/lib/server/module-grants.server';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(400_000);
const republish = async () => ({ queued: 0, failed: 0 });
/** The sixteen tables of P27, and the hold it shares with CRM. */
const P27_TABLES = [
    'ErpRehearsalWorkspace', 'ErpMigrationPack', 'ErpMigrationPart', 'ErpMigrationRow', 'ErpPayrollHistoryMonth', 'ErpParallelRun', 'ErpParallelCheck', 'ErpParallelVariance', 'ErpParallelCertificate',
    'ErpCutoverDrill', 'ErpCutover', 'ErpCutoverDomain', 'ErpCutoverItem', 'ErpCutoverSignature', 'ErpNumberFloor', 'ErpLostEffect', 'ModuleDispatchHold',
];
/** What a refusal may add: who was refused. */
const TRAIL = ['AuditLog'];

/** ERP held after a restore that lost nothing: the list names every book and the last number it gave. */
async function hold(tenantId: string) {
    const books = await prisma.erpBook.findMany({ where: { tenantId }, select: { id: true } });
    const highest = await prisma.erpSalesDocument.groupBy({ by: ['bookId'], where: { tenantId }, _max: { number: true } });
    const named = books.map((b) => ({ bookId: b.id, highestNumber: highest.find((h) => h.bookId === b.id)?._max.number ?? 0 }));
    await placeErpRestoreHold({ tenantSlug: tenantId, restoredFromAt: new Date(), manifest: { contract: 'erp-restore-manifest/1', books: named, effects: [] } });
}

let p: CutoverPath;
let bookId = '';
let otherBook = '';
let customerId = '';
let cutoverId = '';
let mine: MoveIds;
let theirs: MoveIds;
let legacyBefore: unknown;

const owner = () => p.w.ctxOf(p.w.T1, 'owner');
const clerk = () => p.w.ctxOf(p.w.T1, 'clerk');
const other = () => p.w.ctxOf(p.w.T2, 'owner2');
const T = () => ({ tenantId: p.w.T1 });
const contents = () => Promise.all([p.w.T1, p.w.T2].map((t) => workspaceContent(prisma, t, TRAIL)));
const everyAct = () => Object.entries({ ...MOVE_ACTS, ...MOVE_WORKSPACE_ACTS });
const everyAsk = () => [...everyAct(), ...Object.entries({ ...MOVE_READS, ...MOVE_LISTS })];
/** What each asked thing answered, as `name: reason`, so a failure names the command. */
async function answers(asks: [string, (ctx: RequestContext, i: MoveIds) => Promise<unknown>][], ctx: RequestContext, ids: MoveIds): Promise<string[]> {
    const out: string[] = [];
    for (const [name, ask] of asks) out.push(`${name}: ${await reasonOf(ask(ctx, ids))}`);
    return out;
}
const all = (asks: [string, unknown][], reason: string) => asks.map(([name]) => `${name}: ${reason}`);

/** Whether a workspace's page or API path is there, by the gate every request goes through. */
async function pathOf(tenantId: string, path: string, method = 'GET'): Promise<string> {
    const tenant = await prisma.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { id: true, slug: true, organizationId: true } });
    return reasonOf(assertModuleAdmitsRequest(tenant, new NextRequest(`http://localhost${path.replace('[slug]', tenant.slug)}`, { method })));
}
const CUTOVER_PATHS = ['/t/[slug]/erp/cutover', '/api/t/[slug]/erp/cutovers', '/t/[slug]/admin/erp/restore', '/api/t/[slug]/admin/erp/restore'];

async function legacyReads(tenantId: string, people: ('reader' | 'auditor' | 'owner3')[]) {
    return Promise.all(people.map(async (person) => {
        const ctx = await p.w.ctxOf(tenantId, person);
        return {
            permissions: ctx.permissions, legacyKeys: Object.fromEntries(Object.entries(ctx.appPermissions ?? {}).filter(([k]) => !/^(crm|erp)/.test(k))),
            audits: (await listAudits(ctx)).map((a) => a.id), controls: (await listControls(ctx)).map((c) => c.id), risks: (await listRisks(ctx)).map((r) => r.id),
        };
    }));
}
const legacyNow = async () => [
    await legacyReads(p.w.T1, ['reader', 'auditor']), await legacyReads(p.w.T3, ['owner3']),
    await workspaceContent(prisma, p.w.T3, TRAIL), (await workspaceContent(prisma, p.w.T1)).Risk, (await workspaceContent(prisma, p.w.T1)).Control, (await workspaceContent(prisma, p.w.T1)).Audit,
];

async function grant(module: 'CRM' | 'ERP', granted: boolean) {
    const { organization } = await prisma.tenant.findUniqueOrThrow({ where: { id: p.w.T1 }, select: { organization: { select: { slug: true } } } });
    await setOrganizationModuleGrantAsPlatform({ organizationSlug: organization?.slug as string, module, granted });
}
/** The every-minute dispatcher, with the real list of jobs. It publishes to a list instead of the queue. */
async function dispatched(): Promise<string[]> {
    const jobs: string[] = [];
    await dispatchModuleOutbox(T(), { isConsumer: async (name) => executorRegistry.has(name as never), publish: async (job) => void jobs.push(job) });
    return jobs;
}
const heldBack = async () => (await prisma.moduleOutboxEvent.findMany({ where: { ...T(), heldBackAt: { not: null } }, select: { jobName: true, heldBackCode: true }, orderBy: { jobName: 'asc' } }))
    .map((e) => `${e.jobName} ${e.heldBackCode}`);
const run = async (name: string, payload: object) => executorRegistry.execute(name as never, payload as never);

beforeAll(async () => {
    p = await cutoverPath(prisma, 'erpcutrv');
    for (const tenantId of [p.w.T1, p.w.T3]) {
        await prisma.risk.create({ data: { tenantId, title: 'A risk' } });
        await prisma.control.create({ data: { tenantId, name: 'A control' } });
        await prisma.audit.create({ data: { tenantId, title: 'An audit' } });
    }
    legacyBefore = await legacyNow();
    bookId = await p.book();
    otherBook = await p.book();
    ({ customerId } = await issuingBook(p, bookId));
    mine = await seedMove(prisma, p.w.T1, p.w.user.owner, { id: await p.book(), taxpayerId: '123456789' });
    const foreign = await createErpBook(await other(), { code: 'X1', entityLabel: 'Other company', taxpayerId: '987654321', openingPeriod: '2026-05' });
    await openErpFiscalPeriod(await other(), foreign.id, { periodCode: '2026-05' });
    theirs = await seedMove(prisma, p.w.T2, p.w.user.owner2, { id: foreign.id, taxpayerId: '987654321' });
});

afterAll(async () => {
    await eraseWorkspaceRows(prisma, p.w.tenants);
    await p.tearDown();
    await prisma.$disconnect();
});

describe('ERP alone, both modules, and each one taken away', () => {
    let crm: Awaited<ReturnType<typeof crmBesideErp>>;
    let entry: CrmInvoiceIntentView;
    afterAll(() => crm?.restoreEnv());

    /** One invoice of the book, issued and posted. */
    async function invoice(sourceRef: string, fromCrm = false): Promise<number | null> {
        const c = await clerk();
        const source = await sourceOf(c, bookId, sourceRef, '2026-06-02', fromCrm);
        const doc = await issueErpSalesInvoice(c, saleOf(source.id, customerId, fromCrm ? { crmAccountId: crm.crmAccountId } : {}));
        await postErpSalesDocument(c, doc.id, { ...SALES_ACCOUNTS, expectedVersion: 1 });
        return doc.number;
    }

    it('ERP alone changes over and issues with no CRM beside it', async () => {
        await p.prove(bookId);
        cutoverId = (await p.signed({}, bookId)).id;
        await activateErpArea(await owner(), cutoverId, { area: 'SALES', expectedVersion: await p.version(cutoverId) }, CUTOVER_NOW);
        expect(await invoice('order-1')).toBe(121);
        const o = await owner();
        expect(o.heldModules).toEqual(['ERP']);
        expect(Object.values(o.appPermissions?.crm ?? {}).some(Boolean)).toBe(false);
        expect((await p.view(cutoverId)).items.filter((i) => i.itemCode.startsWith('CRM_'))).toEqual([]);
        expect(await Promise.all(CUTOVER_PATHS.map((path) => pathOf(p.w.T1, path)))).toEqual(CUTOVER_PATHS.map(() => 'resolved'));
        expect(await pathOf(p.w.T1, '/t/[slug]/crm')).toBe('MODULE_NOT_GRANTED');
        expect(await reasonOf(getCrmInvoiceIntent(o, 'any'))).toBe('MODULE_NOT_GRANTED');
        expect(await run('crm-deal-stage-changed', T())).toMatchObject({ success: true, itemsActioned: 0, pausedFor: { module: 'CRM' } });
    });

    it('with ERP taken away nothing of P27 is there, its jobs and events stop, and it all comes back as it was', async () => {
        crm = await crmBesideErp(prisma, p, customerId);
        entry = await crm.queuedEntry();
        expect(await invoice(entry.id, true)).toBe(122);
        // Both together: sales never move without asking about CRM, whatever the plan said, and whether or not whoever plans works in CRM.
        await p.prove(otherBook);
        const unaware = { ...await p.w.ctxOf(p.w.T1, 'clerk'), heldModules: ['ERP' as const] };
        const both = await planErpCutover(unaware, otherBook, { cutoverDay: CUTOVER_DAY, areas: ['SALES'], formerSystemLabel: 'Former books', withCrm: false, commandId: cutoverCommand() }, CUTOVER_NOW);
        expect(both.cutover.withCrm).toBe(true);
        expect((await p.view(both.cutover.id)).items.map((i) => i.itemCode)).toEqual(expect.arrayContaining(['CRM_HANDOFF', 'CRM_DISCONNECT']));

        // A filing nobody knows the answer of, and an area that changed: two events accepted, not yet published.
        const [filingId] = await rawRows(prisma, [['ErpFilingObligation', { ...T(), bookId, service: 'CIT_ANNUAL_RETURN', periodLabel: '2025', deadline: new Date('2030-06-30'), status: 'HANDED_OFF', authorityId: 'x', handedOffAt: new Date(), handedOffByUserId: p.w.user.clerk }]]);
        const [attemptId] = await rawRows(prisma, [['ErpFilingAttempt', {
            ...T(), bookId, filingId, filingService: 'CIT_ANNUAL_RETURN', attemptStatus: 'UNKNOWN', adapterCode: 'A', attemptChannel: 'PORTAL_HANDOFF', packetHash: 'a'.repeat(64), contentHash: 'a'.repeat(64),
            ownerUserId: p.w.user.clerk, dispatchedAt: new Date(), dispatchedByUserId: p.w.user.clerk,
        }]]);
        await prisma.moduleOutboxEvent.deleteMany({ where: T() });
        const o = await owner();
        const area = await prisma.erpCutoverDomain.findFirstOrThrow({ where: { cutoverId }, select: { id: true } });
        await runInTenantContext(o, async (db) => {
            await appendErpEffectUnconfirmedInTx(db, o, { kind: 'FILING_ATTEMPT', id: attemptId });
            await appendErpAuthorityChangedInTx(db, o, { areaId: area.id });
        });
        const seenBefore = [await answers(Object.entries(MOVE_LISTS), o, { ...mine, book: bookId, cutover: cutoverId }), await p.view(cutoverId, o)];
        const before = await workspaceContent(prisma, p.w.T1, [...TRAIL, 'ModuleOutboxEvent']);

        await grant('ERP', false);
        const without = await owner();
        expect(without.heldModules).toEqual(['CRM']);
        expect(Object.entries(without.appPermissions ?? {}).filter(([k, v]) => k.startsWith('erp') && Object.values(v as object).some(Boolean))).toEqual([]);
        // The people, the ids and the records are the right ones: only the module is missing.
        expect(await answers(everyAsk(), without, mine)).toEqual(all(everyAsk(), 'MODULE_NOT_GRANTED'));
        // Nor does a session opened before it was taken away reach anything, on any path.
        expect(await Promise.all(CUTOVER_PATHS.map((path) => pathOf(p.w.T1, path)))).toEqual(CUTOVER_PATHS.map(() => 'MODULE_NOT_GRANTED'));
        for (const job of ['erp-unconfirmed-effect-watch', 'erp-authority-check']) {
            expect(await run(job, T())).toMatchObject({ success: true, itemsActioned: 0, pausedFor: { module: 'ERP', reason: 'MODULE_NOT_HELD' } });
        }
        expect(await dispatched()).toEqual([]);
        expect(await heldBack()).toEqual(['erp-authority-check MODULE_NOT_HELD', 'erp-unconfirmed-effect-watch MODULE_NOT_HELD']);
        // CRM goes on alone, and says of the entry what it said before.
        expect(await pathOf(p.w.T1, '/t/[slug]/crm')).toBe('resolved');
        expect((await getCrmInvoiceIntent(without, entry.id)).intent.status).toBe('QUEUED');
        expect(await workspaceContent(prisma, p.w.T1, [...TRAIL, 'ModuleOutboxEvent'])).toEqual(before);

        await grant('ERP', true);
        const again = await owner();
        expect(await workspaceContent(prisma, p.w.T1, [...TRAIL, 'ModuleOutboxEvent'])).toEqual(before);
        expect([await answers(Object.entries(MOVE_LISTS), again, { ...mine, book: bookId, cutover: cutoverId }), await p.view(cutoverId, again)]).toEqual(seenBefore);
        // The held-back event is not sent late. The daily look finds the filing itself, and tells somebody once.
        expect(await dispatched()).toEqual([]);
        const watch = async () => (await run('erp-unconfirmed-effect-watch', T())).success;
        const told = () => prisma.taskLink.count({ where: { ...T(), entityType: 'CUTOVER_ITEM', entityId: attemptId } });
        expect(await told()).toBe(0);
        expect(await watch()).toBe(true);
        expect(await told()).toBe(1);
        expect(await watch()).toBe(true);
        expect(await told()).toBe(1);
        expect(await invoice('order-2')).toBe(123);
    });

    it('with CRM taken away ERP goes on as the issuer, and CRM comes back with its entry as it was', async () => {
        const crmTables = async () => Object.fromEntries(Object.entries(await workspaceContent(prisma, p.w.T1)).filter(([table]) => table.startsWith('Crm')));
        const before = await crmTables();
        expect(Object.keys(before)).toContain('CrmInvoiceIntent');

        await grant('CRM', false);
        const without = await owner();
        expect(without.heldModules).toEqual(['ERP']);
        expect(await reasonOf(getCrmInvoiceIntent(without, entry.id))).toBe('MODULE_NOT_GRANTED');
        expect(await pathOf(p.w.T1, '/t/[slug]/crm/finance')).toBe('MODULE_NOT_GRANTED');
        expect(await run('crm-deal-stage-changed', T())).toMatchObject({ pausedFor: { module: 'CRM' } });
        // The authority is ERP's as before, read without CRM.
        expect(await answers(Object.entries(MOVE_LISTS), without, { ...mine, book: bookId })).toEqual(all(Object.entries(MOVE_LISTS), 'resolved'));
        expect(await invoice('order-3')).toBe(124);
        // A request CRM made is not invoiced a second time because nobody can see CRM now.
        const c = await clerk();
        const source = await sourceOf(c, bookId, entry.id, '2026-06-02', true).catch(() => null);
        if (source) expect(await reasonOf(issueErpSalesInvoice(c, saleOf(source.id, customerId)))).not.toBe('resolved');

        await grant('CRM', true);
        expect(await crmTables()).toEqual(before);
        expect((await crm.handOffAndName(await owner(), entry.id, '0000000122')).outcome).toBe('LINKED');
        const numbers = (await prisma.erpSalesDocument.findMany({ where: T(), select: { number: true }, orderBy: { number: 'asc' } })).map((d) => d.number);
        expect(numbers).toEqual([121, 122, 123, 124]);
    });
});

describe('Who reaches the records of a move', () => {
    beforeAll(async () => {
        for (const tenantId of [p.w.T1, p.w.T2]) await hold(tenantId);
    });
    afterAll(() => prisma.moduleDispatchHold.deleteMany({ where: { tenantId: { in: [p.w.T1, p.w.T2] } } }));

    it('names every command P27 has', () => {
        const dir = 'src/app-layer/usecases/erp/cutover';
        const files = [...readdirSync(dir).filter((f) => f.endsWith('.ts')).map((f) => `${dir}/${f}`), 'src/app-layer/usecases/erp/restore-checks.ts', 'src/app-layer/usecases/erp/restore-hold.ts'];
        const declared = files.flatMap((f) => [...readFileSync(f, 'utf8').matchAll(/^export (?:async function|const) (\w+)(?: = async )?\(\s*ctx: RequestContext/gm)].map((m) => m[1]));
        // Two checks other commands ask, not commands.
        const commands = declared.filter((name) => !name.startsWith('assert')).sort();
        expect(commands.length).toBeGreaterThan(40);
        expect(everyAsk().map(([name]) => name).sort()).toEqual(commands);
    });

    it('finds nothing of another workspace by its ids, in any command, and writes nothing', async () => {
        const o = await owner();
        const before = await contents();
        const named = [...Object.entries(MOVE_ACTS), ...Object.entries(MOVE_READS)];
        expect(await answers(named, o, theirs)).toEqual(all(named, 'status-404'));
        for (const [name, ask] of Object.entries(MOVE_LISTS)) {
            const shown = JSON.stringify(await ask(o, theirs).catch((err: { status?: number }) => ({ refused: err.status })));
            for (const id of Object.values(theirs)) if (id !== theirs.taxpayerId) expect([name, shown.includes(id)]).toEqual([name, false]);
        }
        expect(await contents()).toEqual(before);
        // The ids are real: the people they belong to are not told that nothing is there.
        const own = await answers(named, await other(), theirs);
        expect(own.filter((a) => a.endsWith('status-404') || a.endsWith('status-none'))).toEqual([]);
    });

    it('takes no record of another book, cutover or workspace inside a command about its own', async () => {
        const o = await owner();
        const line = await p.item(cutoverId, 'BACKUP_RUNNING');
        const [pack] = await rawRows(prisma, [['ErpMigrationPack', { ...T(), bookId, packNo: 902, contract: 'inflect-erp-migration/1', sourceCurrency: 'EUR', packStatus: 'STAGING' }]]);
        const [strangersCustomer] = await rawRows(prisma, [['ErpCustomer', { tenantId: p.w.T2, legalName: 'Stranger', countryCode: 'BG' }]]);
        const [strangersAttempt] = await rawRows(prisma, [['ErpFilingAttempt', {
            tenantId: p.w.T2, bookId: theirs.book, filingId: 'f', filingService: 'CIT_ANNUAL_RETURN', attemptStatus: 'UNKNOWN', adapterCode: 'A', attemptChannel: 'PORTAL_HANDOFF', packetHash: 'a'.repeat(64),
            contentHash: 'a'.repeat(64), ownerUserId: p.w.user.owner2, dispatchedAt: new Date(), dispatchedByUserId: p.w.user.owner2,
        }]]);
        const ownAttempt = (await prisma.erpFilingAttempt.findFirstOrThrow({ where: { ...T(), bookId }, select: { id: true } })).id;
        const drill = (over: object) => recordErpDrill(o, {
            bookId: mine.book, drillKind: 'NAP_OUTAGE', outcome: 'PASSED', startedAt: '2026-06-01T08:00:00.000Z', finishedAt: '2026-06-01T09:00:00.000Z', measures: { ROWS: 1 }, evidenceReference: 'D-2', commandId: cutoverCommand(), ...over,
        } as Parameters<typeof recordErpDrill>[1]);
        const before = await contents();
        const done = { answer: 'DONE' as const, evidenceReference: 'A-1' };
        expect({
            lineOfAnotherCutover: await reasonOf(answerErpCutoverItem(o, mine.cutover, line.id, { ...done, expectedVersion: line.version })),
            rowOfAnotherPack: await reasonOf(setAsideErpMigrationRow(o, pack, mine.row, { code: 'NOT_NEEDED' })),
            attemptOfAnotherBook: await reasonOf(drill({ attemptId: ownAttempt })),
            attemptOfAnotherWorkspace: await reasonOf(drill({ attemptId: strangersAttempt })),
        }).toEqual({
            lineOfAnotherCutover: 'status-404', rowOfAnotherPack: 'status-404', attemptOfAnotherBook: 'status-404', attemptOfAnotherWorkspace: 'status-404',
        });
        expect(await reasonOf(setAsideErpMigrationRow(o, mine.pack, mine.row, { code: 'ENTERED_BY_HAND', targetId: strangersCustomer }))).not.toBe('resolved');
        expect(await contents()).toEqual(before);
    });

    it.each([['an API key', { apiKeyId: 'key-1' }], ['an agent', { agentId: 'agent-1' }], ['a job', { actorType: 'JOB' }]] as const)('%s does no act of a person\'s, on records it may read', async (_who, as) => {
        const machine = { ...(await owner()), ...as } as RequestContext;
        const before = await contents();
        expect(await answers(everyAct(), machine, mine)).toEqual(all(everyAct(), 'ERP_PERSON_REQUIRED'));
        expect(await contents()).toEqual(before);
        const denied = await prisma.auditLog.count({ where: { ...T(), action: 'AUTHZ_DENIED' } });
        expect(denied).toBeGreaterThanOrEqual(everyAct().length);
    });
});

describe('Releasing ERP after a restore', () => {
    const release = async (person: 'owner' | 'controller', expectedVersion: number) => releaseErpRestoreHold(await p.w.ctxOf(p.w.T1, person), { expectedVersion, ...RESTORE_SIGN_OFF }, { republish });
    const placed = async () => {
        await hold(p.w.T1);
        return (await readErpRestoreStanding(await owner())).hold?.version as number;
    };
    beforeAll(async () => {
        // The rows made by hand above explain nothing, so the checks are not about them.
        await prisma.$transaction(async (tx) => {
            await tx.$executeRaw`SET LOCAL session_replication_role = replica`;
            await tx.$executeRawUnsafe('DELETE FROM "ErpLostEffect" WHERE "tenantId" = $1', p.w.T1);
            await tx.$executeRawUnsafe('DELETE FROM "ErpFilingAttempt" WHERE "tenantId" = $1', p.w.T1);
            await tx.$executeRawUnsafe('DELETE FROM "ErpFilingObligation" WHERE "tenantId" = $1', p.w.T1);
        });
    });

    it('a release that dies half way releases nothing, and the next one does', async () => {
        const version = await placed();
        died.on = 'ERP_RESTORE_HOLD_RELEASED';
        try {
            await expect(release('owner', version)).rejects.toThrow('The process died here.');
        } finally {
            died.on = null;
        }
        const standing = await readErpRestoreStanding(await owner());
        expect(standing.held).toBe(true);
        expect((await release('owner', standing.hold?.version as number)).held).toBe(false);
    });

    it('two owners at once release it once', async () => {
        const version = await placed();
        const both = await Promise.all([reasonOf(release('owner', version)), reasonOf(release('controller', version))]);
        expect(both.filter((r) => r === 'resolved')).toHaveLength(1);
        expect(['ERP_STALE_VERSION', 'ERP_RESTORE_NOT_HELD']).toContain(both.find((r) => r !== 'resolved'));
        expect(await prisma.moduleDispatchHold.count({ where: { ...T(), releasedAt: null } })).toBe(0);
    });
});

describe('A GRC and Audit workspace', () => {
    it('holds no row, key or page of P27 and finds nothing by anybody\'s ids', async () => {
        const o = await p.w.ctxOf(p.w.T3, 'owner3');
        expect(o.heldModules).toEqual([]);
        expect(Object.entries(o.appPermissions ?? {}).filter(([k, v]) => /^(erp|crm)/.test(k) && Object.values(v as object).some(Boolean))).toEqual([]);
        for (const ids of [mine, theirs]) expect(await answers(everyAsk(), o, ids)).toEqual(all(everyAsk(), 'MODULE_NOT_GRANTED'));
        expect(await Promise.all(CUTOVER_PATHS.map((path) => pathOf(p.w.T3, path)))).toEqual(CUTOVER_PATHS.map(() => 'MODULE_NOT_GRANTED'));
        expect(await workspaceCounts(prisma, p.w.T3, P27_TABLES)).toEqual({});
        // The same question finds them where they are.
        expect(Object.keys(await workspaceCounts(prisma, p.w.T1, P27_TABLES))).toContain('ErpCutover');
    });

    it('reads the same before and after, as do the GRC and Audit people of the workspace that moved', async () => {
        expect(await legacyNow()).toEqual(legacyBefore);
    });
});
