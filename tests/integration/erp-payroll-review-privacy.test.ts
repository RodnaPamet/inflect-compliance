/**
 * P23.H review — DOES A WAGE LEAVE PAYROLL, AND DOES PAYROLL OUTLAST WHAT
 * HAPPENS AROUND IT? (Inflect Business P23.) Against the real database, through
 * the real route handlers; every value is made up.
 *
 * One person's pay, name, personal number, bank account and the notes about
 * them are planted, a month is taken all the way to its salary instructions, and then
 * they are looked for everywhere else: the trail, the logs, the stream, the
 * bell, the outboxes, search, exports, tools, refusals and every table as
 * Postgres holds it. Then: what an erasure, a purge and both key rotations do
 * to payroll, what payroll calls outside itself, and what it says was sent.
 */
import http from 'http';
import https from 'https';
import { randomUUID } from 'crypto';
import { readFileSync } from 'fs';
import path from 'path';
import pino from 'pino';
import ts from 'typescript';
import { Prisma, Role, type PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { elapseDekHold } from '../helpers/dek-rotation';
import { asDate } from '../helpers/erp-hr-fixtures';
import { session } from '../helpers/erp-hr-routes';
import { IBAN, amountsIn, openPayrollShop, reasonOf, type PaidPerson } from '../helpers/erp-payroll-fixtures';
import { PayrollTeam, ask, askHr, done, loadReviewHandlers, said, type PayslipRead, type RunReceipt } from '../helpers/erp-payroll-review';
import { REPO_ROOT, repoRelativeFiles } from '../helpers/repo-files';
import type { RequestContext } from '@/app-layer/types';
import { __resetAuditStreamForTests, __setStreamPost, __setTenantStreamConfigResolver, flushAllAuditStreams } from '@/app-layer/events/audit-stream';
import { eraseUser, ErasureBlockedError } from '@/app-layer/jobs/dsar-erasure';
import { runKeyRotation } from '@/app-layer/jobs/key-rotation';
import { runTenantDekRotation } from '@/app-layer/jobs/tenant-dek-rotation';
import { exportTenantData } from '@/app-layer/services/export-service';
import { listAuditLogPage } from '@/app-layer/usecases/auditLog';
import { generatePushableEvents } from '@/app-layer/usecases/calendar-push-generate';
import { getComplianceCalendarEvents } from '@/app-layer/usecases/compliance-calendar';
import { searchCrm } from '@/app-layer/usecases/crm/search';
import { getDashboardData, getDashboardRecentActivity, getExecutiveDashboard } from '@/app-layer/usecases/dashboard';
import { readStatutory, saveStatutory } from '@/app-layer/usecases/erp/hr/statutory';
import { exportModuleRecordsPage } from '@/app-layer/usecases/module-owner-export';
import { ERP_EXPORT_KINDS } from '@/lib/modules/erp/exports';
import { listMyNotifications } from '@/app-layer/usecases/notification';
import { getUnifiedSearch } from '@/app-layer/usecases/search';
import { getTaskMetrics, listTasks } from '@/app-layer/usecases/task';
import { purgeSoftDeletedTenants } from '@/app-layer/usecases/tenant-purge';
import { isValidEgn } from '@/lib/erp/hr/identifiers';
import { READ_TOOLS } from '@/lib/mcp/tools/registry';
import { ERP_AGENT_TOOLS } from '@/lib/modules/erp/agent-tools';
import { pinoInstance } from '@/lib/observability/logger';
import { ENCRYPTED_FIELDS } from '@/lib/security/encrypted-fields';
import { _resetKeyCache, decryptField, decryptWithKey, encryptField, encryptWithKey } from '@/lib/security/encryption';
import { _resetTenantDekCache, ensureTenantDek, getTenantDek, rotateTenantDek } from '@/lib/security/tenant-key-manager';

jest.mock('@/lib/auth', () => ({
    __esModule: true,
    ...jest.requireActual('@/lib/auth'),
    getSessionOrThrow: async () => ({ ...session, email: '', role: 'READER' }),
}));
const mockEnqueue = jest.fn(async (..._args: unknown[]) => ({ id: 'job' }));
jest.mock('@/app-layer/jobs/queue', () => ({
    ...jest.requireActual('@/app-layer/jobs/queue'),
    enqueue: (...args: unknown[]) => mockEnqueue(...args),
}));

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);

const JULY = '2026-07';
const AUGUST = '2026-08';
/** The nine tables of payroll the retention policy keeps. */
const KEPT = [
    'ErpPayComponent', 'ErpPayRun', 'ErpPayTerms', 'ErpPayrollEmployerProfile', 'ErpPayrollObligation', 'ErpPayrollPostingMap', 'ErpPayrollRuleReview',
    'ErpPayslip', 'ErpSalaryInstruction',
] as const;

/** A made-up personal number with a right check digit. */
function egnOf(serial: number): string {
    const base = `840229${String(serial).padStart(3, '0')}`;
    for (let c = 0; c < 10; c += 1) if (isValidEgn(`${base}${c}`)) return `${base}${c}`;
    return '';
}
const WORDS = {
    directoryName: 'Quorine Canary', statutoryName: 'Канарена Синтетична', identifier: egnOf(417), iban: IBAN, componentLabel: 'canary-label-relocation',
    runNote: 'canary-run-note', discardNote: 'canary-discard-note',
} as const;
type Word = keyof typeof WORDS;
/** Which planted words a text holds, spelled as they are or escaped as JSON. */
const wordsIn = (text: string): Word[] =>
    (Object.keys(WORDS) as Word[]).filter((k) => text.includes(WORDS[k]) || text.includes(JSON.stringify(WORDS[k]).slice(1, -1)));

const asText = (value: unknown) => JSON.stringify(value, (_k, v: unknown) => (typeof v === 'bigint' ? String(v) : v)) ?? '';
async function answerOf(act: () => Promise<unknown>): Promise<string> {
    try {
        return asText(await act());
    } catch (err) {
        const e = err as { message?: string; stack?: string; details?: unknown };
        return `${e.message} ${e.stack} ${asText(e.details ?? {})}`;
    }
}

// ─── What the process wrote and called while all of this ran ──────────────

const logged: string[] = [];
const streamed: string[] = [];
const dialled: string[] = [];
const streamSym = pino.symbols.streamSym as unknown as symbol;
const holder = pinoInstance as unknown as Record<symbol, unknown>;
const [formerStream, formerLevel] = [holder[streamSym], pinoInstance.level];

const shops: PayrollTeam[] = [];
async function openTeam(label: string, before: (tenantId: string) => Promise<unknown> = async () => undefined): Promise<PayrollTeam> {
    const team = new PayrollTeam(prisma, await openPayrollShop(prisma, label));
    shops.push(team);
    await before(team.slug);
    return team;
}
const bankKeeper = async (t: PayrollTeam) => t.shop.ws.addMember('treasurer', Role.ADMIN, ['erp.payroll_view', 'erp.bank_view']);

/** A person whose name, number and account were typed through the product, not written past it. */
async function onRecord(t: PayrollTeam, name: string, statutoryName: string, serial: number, accountUserId?: string): Promise<PaidPerson> {
    const person = await t.shop.person(name, { iban: null, accountUserId });
    const keeper = await t.shop.ws.ctxOf(await t.shop.ws.addMember(`records-${serial}`, Role.OWNER, ['erp.payroll_view', 'erp.bank_view']));
    const { version } = await prisma.erpEmployeeStatutoryRecord.findFirstOrThrow({ where: { employeeId: person.employeeId } });
    await saveStatutory(keeper, person.id, { statutoryName, identifierKind: 'EGN', personalIdentifier: egnOf(serial), bankIban: IBAN, expectedVersion: version });
    return person;
}
const component = (label: string, amount: string, period: string) => ({
    componentKind: 'BONUS', label, amount, fromPeriod: period, toPeriod: period, sourceReference: 'SYN-DECISION', commandId: randomUUID(),
});

/**
 * July paid with its instructions, August put aside with a note, prepared
 * again, paid, and corrected: every payroll column holds something.
 */
async function everything(t: PayrollTeam, people: readonly PaidPerson[]) {
    const [first] = people;
    for (const [label, amount, period] of [[WORDS.componentLabel, '613.57', JULY], ['Spare', '1.23', '2026-10']]) {
        await done(ask(t.preparer, t.slug, 'POST employments/[employmentId]/components', { ids: { employmentId: first.id }, body: component(label, amount, period) }));
    }
    for (const period of [JULY, AUGUST]) {
        await t.shop.work(people, period);
        await t.approveMonth(period);
    }
    const run = await done<RunReceipt>(ask(t.preparer, t.slug, 'POST runs', {
        body: { bookId: t.bookId, periodCode: JULY, paymentOn: '2026-07-31', withholdingOn: '2026-07-31', note: WORDS.runNote, commandId: `cmd-${randomUUID()}` },
    }));
    const july = await t.approve(run);
    await done(t.post(july.id));
    const aside = await done<RunReceipt>(t.prepare(AUGUST));
    await done(ask(t.approver, t.slug, 'POST runs/[runId]/discard', { ids: { runId: aside.id }, body: { expectedVersion: aside.version, discardCode: 'OTHER', note: WORDS.discardNote } }));
    const august = await t.pay(AUGUST);
    // Two unpaid days of July come out late.
    await t.reopenMonth(JULY);
    const days = ['2026-07-06', '2026-07-07'].map(asDate);
    const worked = await prisma.erpShift.findMany({ where: { employmentId: first.id, shiftKind: 'WORKED', workedOn: { in: days } } });
    for (const shift of worked) await done(askHr(t.hr, t.slug, 'POST shifts/[shiftId]/void', { shiftId: shift.id }, { body: { expectedVersion: shift.version } }));
    await t.away(first, 'UNPAID_LEAVE', '2026-07-06', '2026-07-07');
    await t.approveMonth(JULY);
    const correction = await t.approve(await done<RunReceipt>(t.prepare(JULY, { correction: true, on: '2026-08-31' })));
    await done(t.post(correction.id));
    return { july: july.id, august: august.runId, correction: correction.id };
}
type Runs = Awaited<ReturnType<typeof everything>>;

/** Everything encrypted, as somebody holding every key reads it through the routes. */
async function readAll(t: PayrollTeam, treasurer: string, people: readonly PaidPerson[], runs: Runs): Promise<string> {
    const out: string[] = [];
    const get = async (name: string, ids: Record<string, string>) => {
        const a = await ask(treasurer, t.slug, name, { ids });
        expect([name, said(a)]).toEqual([name, '200']);
        out.push(`${name} ${a.text}`);
    };
    for (const runId of [runs.july, runs.august, runs.correction]) {
        for (const name of ['GET runs/[runId]', 'GET runs/[runId]/instructions', 'GET runs/[runId]/declaration-source', 'GET runs/[runId]/verification']) await get(name, { runId });
        for (const p of runId === runs.correction ? people.slice(0, 1) : people) await get('GET runs/[runId]/payslips/[employmentId]', { runId, employmentId: p.id });
    }
    await get('GET employments/[employmentId]/components', { employmentId: people[0].id });
    expect(out.filter((o) => o.includes('"outcome":"REPRODUCED"'))).toHaveLength(3);
    return out.join('\n');
}

/** The same reading without who did it: people's display names are the Platform's, erased and re-keyed by its own jobs. */
const stable = (text: string) => text.replace(/"(\w*ByName|preparedBy|submittedBy|decidedBy)":(null|"[^"]*"|\{[^}]*\})/g, '"$1":-').replace(/"can":\{[^}]*\}/g, '');

const rowsOf = async (tenantId: string) => Object.fromEntries(await Promise.all(KEPT.map(async (t) => [
    t, (await prisma.$queryRawUnsafe<Array<{ row: string }>>(`SELECT to_jsonb(x)::text AS row FROM "${t}" x WHERE "tenantId" = $1 ORDER BY "id"`, tenantId)).map((r) => r.row),
] as const)));

let team: PayrollTeam;
let canary: PaidPerson;
let everybody: PaidPerson[];
let runs: Runs;
let treasurer = '';
let worker = '';
/** What the planted person was paid, in cents, and what nobody else is. */
let theirs: number[] = [];

beforeAll(async () => {
    await loadReviewHandlers();
    pinoInstance.level = 'trace';
    holder[streamSym] = { write: (line: string) => void logged.push(line) };
    for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
        jest.spyOn(console, level).mockImplementation((...args: unknown[]) => void logged.push(args.map(String).join(' ')));
    }
    const refuse = (how: string) => (...args: unknown[]): never => {
        dialled.push(`${how} ${String(args[0])}`);
        throw new Error('No network here');
    };
    jest.spyOn(globalThis, 'fetch').mockImplementation(refuse('fetch') as never);
    for (const [name, lib] of [['http', http], ['https', https]] as const) {
        jest.spyOn(lib, 'request').mockImplementation(refuse(`${name}.request`) as never);
        jest.spyOn(lib, 'get').mockImplementation(refuse(`${name}.get`) as never);
    }
    __setStreamPost(async (_url, body) => {
        streamed.push(body);
        return { ok: true, status: 200 };
    });
    team = await openTeam('payprivacy', async (tenantId) =>
        __setTenantStreamConfigResolver(async (id) => (id === tenantId ? { url: 'https://siem.example.test', secret: 'synthetic' } : null)));
    treasurer = await bankKeeper(team);
    worker = await team.shop.ws.addMember('worker', Role.READER);
    canary = await onRecord(team, WORDS.directoryName, WORDS.statutoryName, 417, worker);
    await team.salary(canary, '7391.46');
    everybody = [canary, await team.shop.person('Second Person'), await team.shop.person('Third Person')];
    mockEnqueue.mockClear();
    runs = await everything(team, everybody);
    const slips = await Promise.all([runs.july, runs.august].map((id) => team.payslip(id, canary)));
    const amounts = (s: PayslipRead) => {
        const t = s.totals!;
        return [t.cashGrossMinor, t.employeeContributionsMinor, t.employerContributionsMinor, t.taxBaseMinor, t.incomeTaxMinor, t.netPayMinor, t.employerCostMinor];
    };
    theirs = [...new Set([739_146, 61_357, ...slips.flatMap(amounts)])];
});

afterAll(async () => {
    holder[streamSym] = formerStream;
    pinoInstance.level = formerLevel;
    jest.restoreAllMocks();
    __setTenantStreamConfigResolver(null);
    __setStreamPost(null);
    __resetAuditStreamForTests();
    for (const t of shops.reverse()) await t.shop.close();
    await prisma.$disconnect();
});

describe('one person\'s pay', () => {
    it('was planted: payroll shows it to somebody who holds the keys', async () => {
        const slip = (await ask(treasurer, team.slug, 'GET runs/[runId]/payslips/[employmentId]', { ids: { runId: runs.july, employmentId: canary.id } })).text;
        expect(amountsIn(slip, [739_146, 61_357]).length).toBeGreaterThan(0);
        expect(wordsIn(slip)).toContain('componentLabel');
        const orders = (await ask(treasurer, team.slug, 'GET runs/[runId]/instructions', { ids: { runId: runs.july } })).text;
        expect(wordsIn(orders)).toEqual(expect.arrayContaining(['statutoryName', 'iban']));
        expect(theirs.length).toBeGreaterThanOrEqual(10);
    });

    it('is in no refusal, whatever is sent', async () => {
        const { version } = await prisma.erpPayRun.findUniqueOrThrow({ where: { id: runs.july } });
        const at = { ids: { runId: runs.july } };
        const own = { ids: { employmentId: canary.id } };
        const add = 'POST employments/[employmentId]/components';
        const spare = await prisma.erpPayComponent.findFirstOrThrow({ where: { tenantId: team.slug, fromPeriod: '2026-10' } });
        const ask2 = (name: string, over: Parameters<typeof ask>[3]) => ask(team.preparer, team.slug, name, over);
        const reused = { ...component('First', '20.00', '2026-10') };
        await done(ask2(add, { ...own, body: reused }));
        const answers = {
            stale: await ask2('POST runs/[runId]/submit', { ...at, body: { expectedVersion: version + 7 } }),
            wrongStep: await ask2('POST runs/[runId]/submit', { ...at, body: { expectedVersion: version } }),
            approveOwn: await ask2('POST runs/[runId]/approve', { ...at, body: { expectedVersion: version, resultsHash: 'a'.repeat(64) } }),
            again: await team.prepare(JULY),
            noteTooWrong: await ask2('POST runs', { body: { bookId: team.bookId, periodCode: '2026-09', paymentOn: '2026-09-30', withholdingOn: '2026-09-30', note: { text: WORDS.runNote }, commandId: 'cmd-00000001' } }),
            wrongAmount: await ask2(add, { ...own, body: component(WORDS.componentLabel, '613,57 лв', JULY) }),
            wrongTypes: await ask2(add, { ...own, body: { ...component(WORDS.componentLabel, '1.00', JULY), amount: { v: '7391.46' } } }),
            unknownKind: await ask2(add, { ...own, body: { ...component(WORDS.componentLabel, '613.57', JULY), componentKind: WORDS.statutoryName } }),
            reusedCommand: await ask2(add, { ...own, body: { ...reused, label: WORDS.componentLabel, amount: '613.57' } }),
            endStale: await ask2('POST components/[componentId]/end', { ids: { componentId: spare.id }, body: { employmentId: canary.id, expectedVersion: 99, toPeriod: '2026-11' } }),
            noBankKey: await ask2('GET runs/[runId]/instructions', at),
            noPayKey: await ask(team.hr, team.slug, 'GET runs/[runId]', at),
            colleague: await ask(worker, team.slug, 'GET runs/[runId]/payslips/[employmentId]', { ids: { runId: runs.july, employmentId: everybody[1].id } }),
        };
        const told = Object.fromEntries(Object.entries(answers).map(([k, a]) => [k, [a.status >= 400, amountsIn(a.text, theirs), wordsIn(a.text)]]));
        expect(told).toEqual(Object.fromEntries(Object.keys(answers).map((k) => [k, [true, [], []]])));

        // And the database's own refusals of a row that carries them.
        const slip = await prisma.erpPayslip.findFirstOrThrow({ where: { runId: runs.july, employmentId: canary.id } });
        for (const act of [
            () => prisma.erpPayslip.create({ data: { ...slip, id: `dup-${randomUUID()}`, payslipFigures: '7391.46', frozenInput: WORDS.statutoryName } }),
            () => prisma.$executeRaw`UPDATE "ErpPayslip" SET "payslipFigures" = '7391.46' WHERE "id" = ${slip.id}`,
        ]) {
            const text = await answerOf(act);
            expect(text).toContain('Error');
            // The stack a developer sees repeats what the test itself passed, so what is judged is the part Postgres wrote.
            const said = text.split('\n').filter((l) => /ERP_PAYROLL|ERP_PAY|constraint|violates/i.test(l)).join('\n');
            expect([amountsIn(said, theirs), wordsIn(said)]).toEqual([[], []]);
        }
    });

    it('is on no shared surface, for the reader with every key or without any', async () => {
        const reader = async (as: string) => team.shop.ws.ctxOf(as);
        const owner = await team.shop.ws.addMember('owner', Role.OWNER);
        const range = { from: asDate('2026-06-01'), to: asDate('2027-03-31') };
        const surfaces: Record<string, (ctx: RequestContext) => Promise<unknown>> = {
            calendar: (ctx) => getComplianceCalendarEvents(ctx, range),
            calendarPush: (ctx) => generatePushableEvents({ tenantId: ctx.tenantId, userId: ctx.userId as string }),
            tasks: (ctx) => listTasks(ctx, {}),
            taskMetrics: (ctx) => getTaskMetrics(ctx),
            bell: (ctx) => listMyNotifications(ctx),
            dashboard: (ctx) => getDashboardData(ctx),
            activity: (ctx) => getDashboardRecentActivity(ctx),
            executive: (ctx) => getExecutiveDashboard(ctx),
            trail: (ctx) => listAuditLogPage(ctx),
        };
        // The hits alone: a search repeats the reader's own words back.
        for (const q of [WORDS.directoryName, WORDS.statutoryName, WORDS.identifier, '7391.46', 'PAY_RUN', 'payslip', 'payroll', canary.id, runs.july]) {
            surfaces[`search ${q}`] = async (ctx) => (await getUnifiedSearch(ctx, q)).hits;
            surfaces[`crm search ${q}`] = async (ctx) => ({ ...(await searchCrm(ctx, q)), query: '' });
        }
        const answered = new Set<string>();
        for (const as of [treasurer, owner, team.preparer, worker]) {
            const ctx = await reader(as);
            for (const [surface, act] of Object.entries(surfaces)) {
                const text = await answerOf(act.bind(null, ctx));
                if (!/^\S.* Error:|^\w*Error/.test(text) && !text.includes('\n    at ')) answered.add(surface);
                expect([surface, amountsIn(text, theirs), wordsIn(text)]).toEqual([surface, [], []]);
                // Nor that there is a payslip or a pay run of theirs; the trail names both by id, to those who may read the trail.
                if (as === worker || !['trail', 'activity', 'dashboard'].includes(surface)) expect([surface, text.includes(runs.july), text.includes(canary.id)]).toEqual([surface, false, false]);
            }
        }
        // A surface that refused everybody would prove nothing.
        expect(['calendar', 'calendarPush', 'tasks', 'bell', 'dashboard', 'trail', 'search payroll'].filter((s) => !answered.has(s))).toEqual([]);

        // The owner's export has no kind for a payslip, and no kind that tells a wage.
        expect(await reasonOf(exportModuleRecordsPage(await reader(team.preparer), 'ERP', 'payslips', null))).toBe('MODULE_EXPORT_UNKNOWN_KIND');
        for (const kind of ERP_EXPORT_KINDS) {
            const page = asText(await exportModuleRecordsPage(await reader(owner), 'ERP', kind, null));
            expect([kind, amountsIn(page, theirs), wordsIn(page), page.includes('PAY_RUN')]).toEqual([kind, [], [], false]);
        }
        const bundle = asText(await exportTenantData({ tenantId: team.slug }));
        expect([bundle.length > 2, amountsIn(bundle, theirs), wordsIn(bundle)]).toEqual([true, [], []]);
        expect([...ERP_AGENT_TOOLS, ...READ_TOOLS].map((t) => t.name).filter((n) => /pay|wage|salar|employ/i.test(n))).toEqual([]);
    });

    it('is in no log line, no streamed event, no audit row and no notice', async () => {
        await flushAllAuditStreams();
        expect(streamed.join('')).toContain('ERP_PAY_RUN_APPROVED');
        expect(logged.length).toBeGreaterThan(20);
        const trail = await prisma.auditLog.findMany({ where: { tenantId: team.slug } });
        for (const action of ['ERP_PAY_RUN_PREPARED', 'ERP_PAY_RUN_SUBMITTED', 'ERP_PAY_RUN_APPROVED', 'ERP_PAY_RUN_POSTED', 'ERP_PAY_RUN_DISCARDED', 'ERP_PAY_COMPONENT_ADDED', 'ERP_PAY_READ']) {
            expect([action, trail.some((r) => r.action === action)]).toEqual([action, true]);
        }
        for (const [where, text] of [['log', logged.join('\n')], ['stream', streamed.join('\n')], ['trail', asText(trail)]]) {
            expect([where, amountsIn(text, theirs), wordsIn(text)]).toEqual([where, [], []]);
        }
        // The keyed digests of what somebody earns are not told either: two equal ones would say two equal wages.
        const digests = (await prisma.erpPayslip.findMany({ where: { tenantId: team.slug } })).flatMap((s) => [s.inputHash, s.figuresHash]).filter((h): h is string => h !== null);
        expect(digests.length).toBeGreaterThan(10);
        const everywhere = `${asText(trail)}${streamed.join('')}${logged.join('')}`;
        expect(digests.filter((d) => everywhere.includes(d))).toEqual([]);
        const mine = { where: { tenantId: team.slug } };
        expect(await Promise.all([prisma.notification.count(mine), prisma.notificationOutbox.count(mine), prisma.moduleOutboxEvent.count(mine)])).toEqual([0, 0, 0]);
    });

    it('is in no table in the clear', async () => {
        const tables = await prisma.$queryRawUnsafe<Array<{ s: string; t: string }>>(
            `SELECT table_schema AS s, table_name AS t FROM information_schema.columns WHERE table_schema IN ('public', 'pm') AND column_name = 'tenantId'`,
        );
        const holds: Array<[string, string[], string[]]> = [];
        let scanned = 0;
        for (const { s, t } of tables) {
            const rows = await prisma.$queryRawUnsafe<Array<{ r: string }>>(`SELECT row_to_json(stored_row)::text AS r FROM "${s}"."${t}" stored_row WHERE "tenantId" = $1`, team.slug);
            scanned += rows.length;
            const text = rows.map((r) => r.r).join('\n');
            const [amounts, words] = [amountsIn(text, theirs), wordsIn(text)];
            if (amounts.length + words.length > 0) holds.push([t, amounts, words]);
        }
        expect(scanned).toBeGreaterThan(100);
        // The HR directory names its people; the fixtures write two other people's account number past the encryption.
        expect(holds.sort()).toEqual([['Employee', [], ['directoryName']], ['ErpEmployeeStatutoryRecord', [], ['iban']]]);
        const mine = await prisma.erpEmployeeStatutoryRecord.findFirstOrThrow({ where: { employeeId: canary.employeeId } });
        expect(wordsIn(asText(mine))).toEqual([]);
        for (const { at, value } of await ciphertexts(team.slug)) expect([at, /^v[12]:/.test(value)]).toEqual([at, true]);
    });

    it('is not in the shared totals of a run that paid fewer than three people', async () => {
        const { version, resultsHash } = await prisma.erpPayRun.findUniqueOrThrow({ where: { id: runs.correction } });
        expect(version).toBeGreaterThan(1);
        const totals = await ask(worker, team.slug, 'GET totals', { query: { bookId: team.bookId, periodCode: JULY } });
        const shared = JSON.parse(totals.text) as { runs: { runId: string; withheld: string | null; liabilities: unknown }[] };
        const [small] = shared.runs.filter((r) => r.runId === runs.correction);
        expect(small.withheld).toBe('TOO_FEW_PEOPLE');
        expect(totals.text).not.toContain(resultsHash);
        const slip = await team.payslip(runs.correction, canary);
        expect(amountsIn(totals.text, [slip.netChangeMinor, -slip.netChangeMinor])).toEqual([]);
    });
});

describe('what payroll reaches outside itself', () => {
    const FILES = repoRelativeFiles().filter((f) => /^src\/(app-layer\/usecases\/erp\/hr\/payroll|lib\/erp\/payroll|app\/api\/t\/\[tenantSlug\]\/erp\/hr\/payroll)\/.*\.ts$/.test(f));
    const parsed = FILES.map((f) => ts.createSourceFile(f, readFileSync(path.join(REPO_ROOT, f), 'utf8'), ts.ScriptTarget.Latest, true));
    const walk = (node: ts.Node, visit: (n: ts.Node) => void) => {
        visit(node);
        node.forEachChild((c) => walk(c, visit));
    };

    it('no address: nothing was dialled, queued or left to be sent', async () => {
        expect(dialled).toEqual([]);
        expect(mockEnqueue.mock.calls).toEqual([]);
        // An instruction is a list for the bank a person takes away: none is called sent or paid.
        const states = await prisma.erpSalaryInstruction.groupBy({ by: ['instructionStatus'], where: { tenantId: team.slug } });
        expect(states.map((s) => s.instructionStatus)).toEqual(['PREPARED']);
        // And nothing was filed: the register holds the hires the fixture filed, and no filing of the books was opened.
        expect(await prisma.erpEmploymentSubmission.count({ where: { tenantId: team.slug, event: { eventKind: { not: 'HIRE' } } } })).toBe(0);
        expect(await prisma.erpFilingObligation.count({ where: { tenantId: team.slug } })).toBe(0);
    });

    it('no table of another module, and nobody else\'s usecase', () => {
        expect(FILES.length).toBeGreaterThan(50);
        const models = new Set(Object.values(Prisma.ModelName).map((m) => m.charAt(0).toLowerCase() + m.slice(1)));
        const read = new Set<string>();
        const imports = new Set<string>();
        const raw: string[] = [];
        for (const file of parsed) {
            walk(file, (n) => {
                if (ts.isPropertyAccessExpression(n) && ts.isIdentifier(n.expression) && ['db', 'tx', 'prisma'].includes(n.expression.text)) {
                    if (models.has(n.name.text)) read.add(n.name.text);
                    if (n.name.text.includes('Raw')) raw.push(n.parent.getText());
                }
                if ((ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) && n.moduleSpecifier && ts.isStringLiteral(n.moduleSpecifier)) imports.add(n.moduleSpecifier.text);
            });
        }
        expect(read.size).toBeGreaterThan(12);
        // The directory's names, and the display name of who prepared and decided, are the Platform's.
        expect([...read].filter((m) => !m.startsWith('erp')).sort()).toEqual([]);
        expect(raw.length).toBeGreaterThan(0);
        for (const sql of raw) expect((sql.match(/"[A-Z]\w+"/g) ?? []).filter((t) => !t.startsWith('"Erp'))).toEqual([]);
        const foreign = [...imports].filter((i) => /^@\/app-layer\/(usecases|repositories|jobs|services)\//.test(i) && !i.startsWith('@/app-layer/usecases/erp/'));
        expect(foreign).toEqual([]);
        expect([...imports].filter((i) => /^(node:)?(https?|net|tls|dgram)$|fetch|axios|undici|nodemailer|mailer|\/crm|\/pm\//.test(i))).toEqual([]);
    });
});

describe('somebody paid asks to be erased', () => {
    const erase = (userId: string) => eraseUser(userId, { db: prisma as never, afterCommit: async () => undefined });

    it('their payslips, instructions and runs stay as they were, are read by payroll, and the next month is still paid', async () => {
        const t = await openTeam('payerase');
        const keeper = await bankKeeper(t);
        const subject = await t.shop.ws.addMember('subject', Role.READER);
        const people = [await onRecord(t, 'Erased Person', 'Заличена Синтетична', 501, subject), await t.shop.person('Stays One'), await t.shop.person('Stays Two')];
        const done1 = await everything(t, people);
        expect((JSON.parse((await ask(subject, t.slug, 'GET own-payslips')).text) as unknown[]).length).toBe(3);
        const [before, rows] = [await readAll(t, keeper, people, done1), await rowsOf(t.slug)];
        for (const [table, held] of Object.entries(rows)) expect([table, held.length > 0]).toEqual([table, true]);

        await expect(erase(subject)).rejects.toBeInstanceOf(ErasureBlockedError);
        await prisma.tenantMembership.deleteMany({ where: { userId: subject } });
        expect(await erase(subject)).toMatchObject({ employmentRecordsRestricted: 1, userDeleted: true });
        expect(await prisma.erpEmployment.findUniqueOrThrow({ where: { id: people[0].id } })).toMatchObject({ accountUserId: null, restrictionBasis: 'DSAR_ERASURE' });
        expect(await rowsOf(t.slug)).toEqual(rows);
        expect(await readAll(t, keeper, people, done1)).toBe(before);

        await t.shop.work(people, '2026-09');
        await t.approveMonth('2026-09');
        const next = await t.pay('2026-09');
        expect((await t.payslip(next.runId, people[0])).totals?.netPayMinor).toBeGreaterThan(0);
    });

    it('and whoever prepared and approved can be erased too, their work left as it was', async () => {
        const t = await openTeam('payactors');
        const keeper = await bankKeeper(t);
        const people = [await onRecord(t, 'One', 'Първа', 511), await t.shop.person('Two'), await t.shop.person('Three')];
        const made = await everything(t, people);
        const rows = await rowsOf(t.slug);
        const before = stable(await readAll(t, keeper, people, made));
        await prisma.tenantMembership.deleteMany({ where: { userId: { in: [t.preparer, t.approver] } } });
        for (const userId of [t.preparer, t.approver]) {
            const blocked = await erase(userId).then(() => [], (err: unknown) => (err as ErasureBlockedError).blockers.map((b) => `${b.table}.${b.column}`));
            // Nothing of payroll holds an erasure back.
            expect(blocked.filter((b) => KEPT.some((k) => b.startsWith(k)))).toEqual([]);
        }
        expect(await rowsOf(t.slug)).toEqual(rows);
        expect(stable(await readAll(t, keeper, people, made))).toBe(before);
    });
});

// ─── Keys, and the end of the workspace ────────────────────────────────────

const PAYROLL_FIELDS = Object.entries(ENCRYPTED_FIELDS).filter(([m]) => (KEPT as readonly string[]).includes(m)).flatMap(([model, fields]) => fields.map((field) => ({ model, field })));
async function ciphertexts(tenantId: string) {
    const all: Array<{ at: string; id: string; value: string }> = [];
    for (const { model, field } of PAYROLL_FIELDS) {
        const rows = await prisma.$queryRawUnsafe<Array<{ id: string; value: string }>>(`SELECT "id", "${field}" AS value FROM "${model}" WHERE "tenantId" = $1 AND "${field}" IS NOT NULL ORDER BY "id"`, tenantId);
        all.push(...rows.map((r) => ({ at: `${model}.${field}`, ...r })));
    }
    return all;
}

describe('the workspace\'s keys are changed', () => {
    const NAMES = ['DATA_ENCRYPTION_KEY', 'DATA_ENCRYPTION_KEY_PREVIOUS', 'LOOKUP_HASH_KEY', 'DERIVED_SUBKEY_KEY'] as const;
    const saved = Object.fromEntries(NAMES.map((n) => [n, process.env[n]]));
    const put = (name: string, value: string | undefined) => {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
    };
    const useKeys = (primary: string | undefined, previous?: string) => {
        put('DATA_ENCRYPTION_KEY', primary);
        put('DATA_ENCRYPTION_KEY_PREVIOUS', previous);
        _resetKeyCache();
        _resetTenantDekCache();
    };
    afterEach(() => {
        for (const n of NAMES) put(n, saved[n]);
        _resetKeyCache();
        _resetTenantDekCache();
    });

    /** Seal every value again, past the guards: where a rotation starts from. */
    async function sealAll(tenantId: string, under: 'v1' | 'v2') {
        const dek = await getTenantDek(tenantId);
        for (const { at, id, value } of await ciphertexts(tenantId)) {
            const [model, field] = at.split('.');
            const text = value.startsWith('v2:') ? decryptWithKey(dek, value) : decryptField(value);
            await prisma.$transaction([
                prisma.$executeRawUnsafe(`ALTER TABLE "${model}" DISABLE TRIGGER USER`),
                prisma.$executeRawUnsafe(`UPDATE "${model}" SET "${field}" = $1 WHERE "id" = $2`, under === 'v2' ? encryptWithKey(dek, text) : encryptField(text), id),
                prisma.$executeRawUnsafe(`ALTER TABLE "${model}" ENABLE TRIGGER USER`),
            ]);
        }
    }
    async function settled(label: string) {
        const t = await openTeam(label, ensureTenantDek);
        const keeper = await bankKeeper(t);
        const people = [await onRecord(t, 'Rotated Person', 'Завъртяна Синтетична', 521), await t.shop.person('Second'), await t.shop.person('Third')];
        const made = await everything(t, people);
        return { t, keeper, read: () => readAll(t, keeper, people, made) };
    }
    /** The rows without what is encrypted in them: nothing else may move. */
    const plainOf = async (tenantId: string) => {
        const rows = await rowsOf(tenantId);
        return Object.fromEntries(Object.entries(rows).map(([table, held]) => [table, held.map((row) => {
            const r = JSON.parse(row) as Record<string, unknown>;
            for (const f of PAYROLL_FIELDS) if (f.model === table) delete r[f.field];
            return r;
        })]));
    };

    it('the workspace\'s own key: every column of every settled row moves, and says the same', async () => {
        const { t, keeper, read } = await settled('paydek');
        await sealAll(t.slug, 'v2');
        const [before, said1, plain] = [await ciphertexts(t.slug), await read(), await plainOf(t.slug)];
        expect([...new Set(before.map((c) => c.at))].sort()).toEqual(PAYROLL_FIELDS.map((f) => `${f.model}.${f.field}`).sort());
        expect(before.filter((c) => !c.value.startsWith('v2:'))).toEqual([]);
        await rotateTenantDek({ tenantId: t.slug, initiatedByUserId: keeper });
        await elapseDekHold(prisma, t.slug);
        expect(await runTenantDekRotation({ tenantId: t.slug, initiatedByUserId: keeper })).toMatchObject({ totalErrors: 0, previousEncryptedDekCleared: true });
        const after = await ciphertexts(t.slug);
        expect(after.map((c) => [c.at, c.id])).toEqual(before.map((c) => [c.at, c.id]));
        expect(after.filter((c, i) => c.value === before[i].value).map((c) => c.at)).toEqual([]);
        expect(await plainOf(t.slug)).toEqual(plain);
        _resetTenantDekCache();
        expect(await read()).toBe(said1);
    });

    it('the master key: values still under it move, and read once the old one is gone', async () => {
        const oldKey = saved.DATA_ENCRYPTION_KEY ?? `${randomUUID()}${randomUUID()}`;
        // The runbook's first step: the lookup hashes and the derived keys stay where they are.
        put('LOOKUP_HASH_KEY', saved.LOOKUP_HASH_KEY ?? oldKey);
        put('DERIVED_SUBKEY_KEY', saved.DERIVED_SUBKEY_KEY ?? oldKey);
        useKeys(oldKey);
        const { t, keeper, read } = await settled('paykek');
        const said1 = stable(await read());
        await sealAll(t.slug, 'v1');
        const [before, plain] = [await ciphertexts(t.slug), await plainOf(t.slug)];
        expect(before.filter((c) => !c.value.startsWith('v1:'))).toEqual([]);
        const newKey = `${randomUUID()}${randomUUID()}`;
        useKeys(newKey, oldKey);
        const run = await runKeyRotation({ tenantId: t.slug, initiatedByUserId: keeper });
        expect(run.perField.filter((f) => f.errors > 0)).toEqual([]);
        const after = await ciphertexts(t.slug);
        expect(after.filter((c, i) => c.value === before[i].value).map((c) => c.at)).toEqual([]);
        expect(await plainOf(t.slug)).toEqual(plain);
        useKeys(newKey);
        expect(stable(await read())).toBe(said1);
    });

    it('and nothing rides along with a re-wrap, whichever table it is', async () => {
        const allowed: string[] = [];
        for (const { model, field } of PAYROLL_FIELDS) {
            const [row] = await prisma.$queryRawUnsafe<Array<{ id: string }>>(`SELECT "id" FROM "${model}" WHERE "tenantId" = $1 AND "${field}" IS NOT NULL LIMIT 1`, team.slug);
            for (const change of [`"${field}" = '99.00'`, `"${field}" = NULL`, `"${field}" = 'v2:next', "tenantId" = 'elsewhere'`]) {
                const answer = await answerOf(() => prisma.$executeRawUnsafe(`UPDATE "${model}" SET ${change} WHERE "id" = $1`, row.id));
                if (!answer.includes('ERP_PAYROLL_')) allowed.push(`${model}.${field} took ${change}: ${answer.slice(0, 200)}`);
            }
        }
        expect(allowed).toEqual([]);
    });
});

describe('the workspace is deleted and purged', () => {
    it('every payroll row, and the journals it posted, stay and can still be opened with the workspace\'s key', async () => {
        const t = await openTeam('paypurge', ensureTenantDek);
        await everything(t, [await onRecord(t, 'Purged Person', 'Изчистена Синтетична', 531), await t.shop.person('Second'), await t.shop.person('Third')]);
        const [rows, journals] = [await rowsOf(t.slug), await prisma.erpJournal.count({ where: { tenantId: t.slug } })];
        await prisma.tenant.update({ where: { id: t.slug }, data: { deletedAt: new Date(Date.now() - 100 * 86_400_000) } });
        const [purged] = await purgeSoftDeletedTenants({ tenantId: t.slug });
        expect(purged.totalRows).toBeGreaterThan(0);
        expect(Object.keys(purged.deleted).filter((k) => k.startsWith('Erp'))).toEqual([]);
        expect(await rowsOf(t.slug)).toEqual(rows);
        expect(await prisma.erpJournal.count({ where: { tenantId: t.slug } })).toBe(journals);
        expect(journals).toBeGreaterThanOrEqual(3);
        _resetTenantDekCache();
        const dek = await getTenantDek(t.slug);
        for (const c of await ciphertexts(t.slug)) expect([c.at, (c.value.startsWith('v2:') ? decryptWithKey(dek, c.value) : decryptField(c.value)).length > 0]).toEqual([c.at, true]);
        const [again] = await purgeSoftDeletedTenants({ tenantId: t.slug });
        expect(again?.totalRows ?? 0).toBe(0);
        expect(await rowsOf(t.slug)).toEqual(rows);
    });
});

it('the bank account is masked for somebody who reads pay but not banks', async () => {
    const reader = await team.shop.ws.ctxOf(team.preparer);
    expect(asText(await readStatutory(reader, canary.id))).not.toContain(IBAN);
});
