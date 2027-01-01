/**
 * P22.H review — DOES A SALARY, AN IDENTIFIER, AN IBAN OR A MEDICAL FACT LEAVE
 * THE HR SURFACE? (Inflect Business P22.) Against the real database with
 * row-level security live; every value is made up.
 *
 * One value of each kind is planted, then looked for everywhere a person, a
 * log, a stream or an export could show it: `REACH` below is the whole answer,
 * by reader. After that come the side channels: what a reader without the key
 * could still work out from what is missing, counted or refused.
 */
const session = { userId: '', tenantId: '' };
jest.mock('@/lib/auth', () => ({
    __esModule: true,
    ...jest.requireActual('@/lib/auth'),
    getSessionOrThrow: async () => ({ userId: session.userId, tenantId: session.tenantId, email: '', role: 'READER' }),
}));

import { randomUUID } from 'crypto';
import pino from 'pino';
import { NextRequest } from 'next/server';
import { Role, type PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { asDate, openHrWorkspace, todayPlus, type HrWorkspace } from '../helpers/erp-hr-fixtures';
import type { RequestContext } from '@/app-layer/types';
import type { EmploymentEventView, SubmissionStepInput } from '@/lib/erp/hr/wire';
import { isValidEgn } from '@/lib/erp/hr/identifiers';
import { pinoInstance } from '@/lib/observability/logger';
import {
    __resetAuditStreamForTests, __setStreamPost, __setTenantStreamConfigResolver, flushAllAuditStreams,
} from '@/app-layer/events/audit-stream';
import { absenceStanding, absenceView, type AbsenceRow, type HrCaller } from '@/app-layer/usecases/erp/hr/absence-views';
import { readEmploymentInTx } from '@/app-layer/usecases/erp/hr/employment-views';
import { runInTenantContext } from '@/lib/db-context';
import { cancelAbsence, decideAbsence, listAbsences, readMedical, recordAbsence, saveMedical } from '@/app-layer/usecases/erp/hr/absences';
import { readTeamAvailability } from '@/app-layer/usecases/erp/hr/availability';
import { readLeaveBalance, readMyLeave, requestMyLeave } from '@/app-layer/usecases/erp/hr/leave';
import { changeContract, readPay } from '@/app-layer/usecases/erp/hr/contracts';
import { readStatutory, saveStatutory } from '@/app-layer/usecases/erp/hr/statutory';
import {
    createEmployment, getEmployment, linkEmploymentAccount, listEmployments, restrictEmployment,
} from '@/app-layer/usecases/erp/hr/employments';
import { listEmploymentEvents } from '@/app-layer/usecases/erp/hr/events';
import { listHrSteps } from '@/app-layer/usecases/erp/hr/steps';
import { approveSubmission, prepareSubmission, readSubmissionPayload, stepSubmission } from '@/app-layer/usecases/erp/hr/submissions';
import { approveTimeMonth, getTimeMonth, listTimeMonths, readApprovedTimeForPayroll } from '@/app-layer/usecases/erp/hr/months';
import { listShifts } from '@/app-layer/usecases/erp/hr/shifts';
import { readHrEmployers } from '@/app-layer/usecases/erp/hr/employers';
import { searchHrPeople } from '@/app-layer/usecases/erp/hr/people';
import { getUnifiedSearch } from '@/app-layer/usecases/search';
import { searchCrm } from '@/app-layer/usecases/crm/search';
import { getComplianceCalendarEvents } from '@/app-layer/usecases/compliance-calendar';
import { generatePushableEvents } from '@/app-layer/usecases/calendar-push-generate';
import { getTaskActivity, getTaskMetrics, listTaskComments, listTasks } from '@/app-layer/usecases/task';
import { listMyNotifications } from '@/app-layer/usecases/notification';
import { getDashboardData, getDashboardRecentActivity, getExecutiveDashboard } from '@/app-layer/usecases/dashboard';
import { listAuditLogPage } from '@/app-layer/usecases/auditLog';
import { exportModuleRecordsPage } from '@/app-layer/usecases/module-owner-export';
import { ERP_EXPORT_KINDS } from '@/lib/modules/erp/exports';
import { exportTenantData } from '@/app-layer/services/export-service';
import { ERP_AGENT_TOOLS } from '@/lib/modules/erp/agent-tools';
import { READ_TOOLS } from '@/lib/mcp/tools/registry';
import * as employmentsRoute from '@/app/api/t/[tenantSlug]/erp/hr/employments/route';
import * as medicalRoute from '@/app/api/t/[tenantSlug]/erp/hr/absences/[absenceId]/medical/route';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(270_000);

const NOW = new Date('2026-03-02T09:00:00.000Z');
const START = '2026-01-05';

/** A made-up ЕГН with a right check digit. */
function egnOf(serial: number): string {
    const base = `840229${String(serial).padStart(3, '0')}`;
    for (let c = 0; c < 10; c += 1) if (isValidEgn(`${base}${c}`)) return `${base}${c}`;
    return '';
}

const CANARY = {
    salary: '7391.46',
    identifier: egnOf(317),
    iban: 'BG80BNBG96611020345678',
    statutoryName: 'Канарена Синтетична Личност',
    medicalNote: 'canary-note-hypothyroidism',
    certificate: 'E20267777331',
    registerRefusalText: 'canary-refusal-wrong-identifier',
} as const;
type Canary = keyof typeof CANARY;
/** The same value as another writer would spell it. */
const SPELLINGS: Record<Canary, string[]> = {
    salary: [CANARY.salary, '739146', '7391,46'],
    identifier: [CANARY.identifier],
    iban: [CANARY.iban, CANARY.iban.slice(-8)],
    statutoryName: [CANARY.statutoryName, 'Канарена'],
    medicalNote: [CANARY.medicalNote, 'hypothyroid'],
    certificate: [CANARY.certificate],
    registerRefusalText: [CANARY.registerRefusalText],
};
/** Digits alone count only as a number of their own: a log line's clock, 1798257391460, holds 739146. */
const carries = (text: string, s: string): boolean => (/^\d+$/.test(s) ? new RegExp(`(?<!\\d)${s}(?!\\d)`).test(text) : text.includes(s) || text.includes(JSON.stringify(s).slice(1, -1)));
const found = (text: string): Canary[] => (Object.keys(SPELLINGS) as Canary[]).filter((k) => SPELLINGS[k].some((s) => carries(text, s)));

it('finds a planted number wherever it stands alone, and not inside a clock', () => {
    expect(found('{"time":1798257391460,"msg":"quiet"}')).toEqual([]);
    for (const text of ['{"amount":739146}', 'paid 7391.4600', '["739146","EUR"]', '7391,46']) expect(found(text)).toEqual(['salary']);
});

const command = () => `cmd-${randomUUID()}`;
async function answerOf(act: () => Promise<unknown>): Promise<{ ok: boolean; reason: string; text: string }> {
    try {
        return { ok: true, reason: 'answered', text: JSON.stringify(await act(), (_k, v) => (typeof v === 'bigint' ? String(v) : v)) ?? '' };
    } catch (err) {
        const e = err as { status?: number; message?: string; stack?: string; details?: { reason?: string } };
        return { ok: false, reason: `${e.status ?? 0} ${e.details?.reason ?? ''}`.trim(), text: `${e.message} ${e.stack} ${JSON.stringify(e.details ?? {})}` };
    }
}
const reasonOf = async (act: () => Promise<unknown>) => (await answerOf(act)).reason;

// ─── What the process wrote while all of this ran ─────────────────────────

const logged: string[] = [];
const streamed: string[] = [];
const streamSym = pino.symbols.streamSym as unknown as symbol;
const holder = pinoInstance as unknown as Record<symbol, unknown>;
const formerStream = holder[streamSym];
const formerLevel = pinoInstance.level;

const formerCrmPreview = process.env.MODULE_PREVIEW_CRM_TENANTS;
let ws: HrWorkspace;
interface Person { ctx: RequestContext; userId: string; employeeId: string; employmentId: string; number: string }
const readers = {} as Record<'owner' | 'hr' | 'medic' | 'payroll' | 'bank' | 'manager1' | 'manager2' | 'employee' | 'reader' | 'auditor', RequestContext>;
/** Holds every restricted key; plants the values and is no reader under test. */
let keeper: RequestContext;
let second: RequestContext;
let manager1: Person;
let manager2: Person;
let subject: Person;
/** An employment whose register record was refused, with the reason. */
let refused: { id: string; submissionId: string; taskIds: string[] };

/** The fixture numbers its own employments, so the one the product numbered is stepped over once. */
async function employ(input: Parameters<HrWorkspace['employ']>[0]): ReturnType<HrWorkspace['employ']> {
    return ws.employ(input).catch((err: { code?: string }) => {
        if (err.code !== 'P2002') throw err;
        return ws.employ(input);
    });
}
async function person(label: string, managerEmployeeId: string | null = null): Promise<Person> {
    const userId = await ws.addMember(label, Role.EDITOR);
    const employeeId = await ws.addEmployee(`Synthetic ${label}`, managerEmployeeId);
    const e = await employ({ employeeId, startOn: START, accountUserId: userId });
    return { ctx: await ws.ctxOf(userId), userId, employeeId, employmentId: e.id, number: e.employmentNumber };
}
const record = (ctx: RequestContext, who: Person, kind: 'PAID_LEAVE' | 'UNPAID_LEAVE' | 'SICKNESS', startsOn: string, endsOn: string) =>
    recordAbsence(ctx, {
        employmentId: who.employmentId, absenceKind: kind, startsOn, endsOn, commandId: command(),
        ...(kind === 'SICKNESS' ? { medicalCertificateRef: CANARY.certificate, medicalNote: CANARY.medicalNote } : {}),
    }, NOW);
const ask = (who: Person, kind: 'PAID_LEAVE' | 'UNPAID_LEAVE', startsOn: string, endsOn: string) =>
    requestMyLeave(who.ctx, { absenceKind: kind, startsOn, endsOn, commandId: command() }, NOW);

const terms = (over: Record<string, unknown> = {}) => ({
    signedOn: todayPlus(0), effectiveFrom: todayPlus(5), positionTitle: 'Warehouse clerk', occupationCode: '24112001',
    contractBasis: 'INDEFINITE' as const, workDays: [1, 2, 3, 4, 5], dailyMinutes: 480, startMinute: 540, breakMinutes: 60, annualLeaveDays: 20,
    ...over,
});
const last = (e: EmploymentEventView) => e.submissions[e.submissions.length - 1];

/** The register record of a new hire, filed and refused by the register. */
async function plantRefusedRecord(): Promise<typeof refused> {
    const made = await createEmployment(keeper, {
        bookId: ws.bookId, employeeId: await ws.addEmployee('Synthetic refused'), profile: 'PRIVATE_SECTOR_LABOUR_CONTRACT', createKey: command(),
        contract: terms({ baseSalary: CANARY.salary, salaryCurrency: 'EUR' }),
        statutory: { statutoryName: CANARY.statutoryName, identifierKind: 'EGN', personalIdentifier: egnOf(318), bankIban: CANARY.iban },
    });
    let e = await prepareSubmission(keeper, made.events[0].id);
    const step = async (input: Record<string, unknown>) => {
        e = await stepSubmission(keeper, last(e).id, { ...input, expectedVersion: last(e).version } as unknown as SubmissionStepInput);
    };
    const authorityId = (await prisma.erpNapAuthority.findFirstOrThrow({ where: { tenantId: ws.tenantId }, select: { id: true } })).id;
    await step({ step: 'VALIDATE' });
    e = await approveSubmission(second, last(e).id, { expectedVersion: last(e).version });
    await step({ step: 'HAND_OFF', authorityId });
    await step({ step: 'RECEIPT', portalReference: 'IN-CANARY-1', receivedOn: todayPlus(0) });
    await step({
        step: 'REJECTED', protocolReference: 'PR-CANARY-1', protocolOn: todayPlus(0), protocolSha256: 'f'.repeat(64),
        outcomeCode: 'IDENTIFIER_MISMATCH', registerRefusalText: CANARY.registerRefusalText,
    });
    const tasks = await prisma.task.findMany({ where: { tenantId: ws.tenantId, sourceModule: 'ERP' }, select: { id: true } });
    return { id: made.id, submissionId: last(e).id, taskIds: tasks.map((t) => t.id) };
}

beforeAll(async () => {
    pinoInstance.level = 'trace';
    holder[streamSym] = { write: (line: string) => void logged.push(line) };
    for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
        jest.spyOn(console, level).mockImplementation((...args: unknown[]) => void logged.push(args.map(String).join(' ')));
    }
    ws = await openHrWorkspace(prisma, 'privacy');
    // CRM beside ERP, so its own search has something to answer.
    const { organizationId } = await prisma.tenant.findUniqueOrThrow({ where: { id: ws.tenantId }, select: { organizationId: true } });
    await prisma.organizationModuleGrant.create({ data: { organizationId: organizationId as string, module: 'CRM' } });
    process.env.MODULE_PREVIEW_CRM_TENANTS = ws.tenantId;
    __setTenantStreamConfigResolver(async (id) => (id === ws.tenantId ? { url: 'https://siem.example.test', secret: 'synthetic' } : null));
    __setStreamPost(async (_url, body) => {
        streamed.push(body);
        return { ok: true, status: 200 };
    });
    keeper = await ws.ctxOf(await ws.addMember('keeper', Role.OWNER, ['erp.payroll_view', 'erp.bank_view', 'erp.medical_view']));
    second = await ws.ctxOf(await ws.addMember('second', Role.OWNER, ['erp.payroll_view']));
    manager1 = await person('manager-one');
    manager2 = await person('manager-two');
    subject = await person('subject', manager1.employeeId);
    readers.owner = await ws.ctxOf(await ws.addMember('owner', Role.OWNER));
    readers.hr = await ws.ctxOf(await ws.addMember('hr', Role.ADMIN));
    readers.medic = await ws.ctxOf(await ws.addMember('medic', Role.ADMIN, ['erp.medical_view']));
    readers.payroll = await ws.ctxOf(await ws.addMember('payroll', Role.ADMIN, ['erp.payroll_view']));
    readers.bank = await ws.ctxOf(await ws.addMember('bank', Role.ADMIN, ['erp.bank_view']));
    readers.manager1 = manager1.ctx;
    readers.manager2 = manager2.ctx;
    readers.employee = subject.ctx;
    readers.reader = await ws.ctxOf(await ws.addMember('reader', Role.READER));
    readers.auditor = await ws.ctxOf(await ws.addMember('auditor', Role.AUDITOR));

    await saveStatutory(keeper, subject.employmentId, {
        statutoryName: CANARY.statutoryName, identifierKind: 'EGN', personalIdentifier: CANARY.identifier, bankIban: CANARY.iban, expectedVersion: null,
    });
    const now = await getEmployment(keeper, subject.employmentId);
    await changeContract(keeper, subject.employmentId, {
        changeKind: 'AMENDMENT', expectedVersion: now.version, commandId: command(), terms: terms({ baseSalary: CANARY.salary, salaryCurrency: 'EUR' }),
    });
    refused = await plantRefusedRecord();
});

afterAll(async () => {
    if (formerCrmPreview === undefined) delete process.env.MODULE_PREVIEW_CRM_TENANTS;
    else process.env.MODULE_PREVIEW_CRM_TENANTS = formerCrmPreview;
    holder[streamSym] = formerStream;
    pinoInstance.level = formerLevel;
    jest.restoreAllMocks();
    __setTenantStreamConfigResolver(null);
    __setStreamPost(null);
    __resetAuditStreamForTests();
    await ws?.cleanup();
    await prisma.$disconnect();
});

const REFUSED_SURFACES = {
    keeper: [],
    manager1: ['recentActivity 403', 'moduleExport 403 MODULE_EXPORT_NEEDS_OWNER'],
};

/** Every shared surface a manager could look at besides their own ERP pages. */
async function sharedSurfaces(ctx: RequestContext, words: string[]): Promise<Record<string, { ok: boolean; reason: string; text: string }>> {
    const range = { from: asDate('2026-01-01'), to: asDate('2027-03-31') };
    const out: Record<string, { ok: boolean; reason: string; text: string }> = {
        calendar: await answerOf(() => getComplianceCalendarEvents(ctx, range)),
        calendarPush: await answerOf(() => generatePushableEvents({ tenantId: ctx.tenantId, userId: ctx.userId as string })),
        tasks: await answerOf(() => listTasks(ctx, {})),
        taskMetrics: await answerOf(() => getTaskMetrics(ctx)),
        bell: await answerOf(() => listMyNotifications(ctx)),
        dashboard: await answerOf(() => getDashboardData(ctx)),
        recentActivity: await answerOf(() => getDashboardRecentActivity(ctx)),
        executive: await answerOf(() => getExecutiveDashboard(ctx)),
        moduleExport: await answerOf(async () => {
            const pages = [];
            for (const kind of ERP_EXPORT_KINDS) pages.push(await exportModuleRecordsPage(ctx, 'ERP', kind, null));
            return pages;
        }),
    };
    // The hits alone: a search repeats the reader's own words back.
    for (const [i, w] of words.entries()) {
        out[`search:${i}`] = await answerOf(async () => (await getUnifiedSearch(ctx, w)).hits);
        out[`crmSearch:${i}`] = await answerOf(async () => ({ ...(await searchCrm(ctx, w)), query: '' }));
    }
    return out;
}

describe('a manager sees medical details (P22.H)', () => {
    it('two managers around a handover read dates, and no more of one kind than of another', async () => {
        const e = await person('handover', manager1.employeeId);
        const paid = await ask(e, 'PAID_LEAVE', '2026-02-02', '2026-02-06');
        await decideAbsence(manager1.ctx, paid.id, { approve: true, expectedVersion: 1 }, NOW);
        await decideAbsence(manager1.ctx, paid.id, { approve: true, expectedVersion: 1 }, NOW); // retried
        const ill = await record(readers.medic, e, 'SICKNESS', '2026-02-16', '2026-02-20');
        const waiting = await ask(e, 'UNPAID_LEAVE', '2026-04-06', '2026-04-08');

        const of = async (m: Person) => {
            const read = await readTeamAvailability(m.ctx, { from: '2026-02-01', to: '2026-04-30' }, NOW);
            const mine = read.members.find((x) => x.employmentId === e.employmentId);
            return {
                away: mine ? mine.away : null,
                waiting: read.requests.filter((r) => r.employmentId === e.employmentId).map((r) => `${r.absenceKind} ${r.startsOn}..${r.endsOn}`),
                list: await reasonOf(() => listAbsences(m.ctx, {}, NOW)),
                medical: await reasonOf(() => readMedical(m.ctx, ill.id)),
                decideSickness: await reasonOf(() => decideAbsence(m.ctx, ill.id, { approve: true, expectedVersion: 1 }, NOW)),
                decideNothing: await reasonOf(() => decideAbsence(m.ctx, 'cmnothing000000000000000', { approve: true, expectedVersion: 1 }, NOW)),
                balance: await reasonOf(() => readLeaveBalance(m.ctx, e.employmentId, NOW)),
                shifts: await reasonOf(() => listShifts(m.ctx, {})),
                month: await reasonOf(() => getTimeMonth(m.ctx, '2026-02')),
                people: await reasonOf(() => searchHrPeople(m.ctx, 'handover')),
                myLeaveNamesTheirs: (await answerOf(() => readMyLeave(m.ctx, NOW))).text.includes(e.employmentId),
            };
        };
        const taken = async () => (await prisma.erpLeaveEntry.aggregate({ where: { employmentId: e.employmentId }, _sum: { days: true } }))._sum.days;
        const evidence: Record<string, unknown> = {};
        evidence.before = { m1: await of(manager1), m2: await of(manager2), taken: await taken() };
        await prisma.employee.update({ where: { id: e.employeeId }, data: { managerEmployeeId: manager2.employeeId } });
        evidence.after = { m1: await of(manager1), m2: await of(manager2), taken: await taken() };
        evidence.retry = { m1: await of(manager1), m2: await of(manager2), taken: await taken() };
        // Recovery: both absences withdrawn and recorded again on the same days.
        await cancelAbsence(readers.hr, paid.id, { expectedVersion: 2 }, NOW);
        await cancelAbsence(readers.medic, ill.id, { expectedVersion: 1 }, NOW);
        const again = await ask(e, 'PAID_LEAVE', '2026-02-02', '2026-02-06');
        await decideAbsence(manager2.ctx, again.id, { approve: true, expectedVersion: 1 }, NOW);
        await record(readers.medic, e, 'SICKNESS', '2026-02-16', '2026-02-20');
        evidence.recovered = { m1: await of(manager1), m2: await of(manager2), taken: await taken() };

        const closed = {
            list: '403 ERP_HR_VIEW_REQUIRED', medical: '403 ERP_HR_VIEW_REQUIRED', decideSickness: '404 ERP_HR_NOT_FOUND', decideNothing: '404 ERP_HR_NOT_FOUND',
            balance: '403 ERP_HR_VIEW_REQUIRED', shifts: '403 ERP_HR_VIEW_REQUIRED', month: '403 ERP_HR_VIEW_REQUIRED', people: '403 ERP_HR_MANAGE_REQUIRED',
            myLeaveNamesTheirs: false,
        };
        // The leave and the sickness are two spans of one shape, and nothing else.
        const sees = {
            away: [{ startsOn: '2026-02-02', endsOn: '2026-02-06' }, { startsOn: '2026-02-16', endsOn: '2026-02-20' }],
            waiting: ['UNPAID_LEAVE 2026-04-06..2026-04-08'], ...closed,
        };
        const seesNothing = { away: null, waiting: [], ...closed };
        expect(evidence).toEqual({
            before: { m1: sees, m2: seesNothing, taken: -5 },
            after: { m1: seesNothing, m2: sees, taken: -5 },
            retry: { m1: seesNothing, m2: sees, taken: -5 },
            recovered: { m1: seesNothing, m2: sees, taken: -5 },
        });
        expect(waiting.version).toBe(1);

        // Nothing about this person or their absences on any shared surface.
        const ids = (await prisma.erpAbsence.findMany({ where: { employmentId: e.employmentId }, select: { id: true } })).map((a) => a.id);
        for (const m of [manager1, manager2]) {
            for (const [surface, a] of Object.entries(await sharedSurfaces(m.ctx, ['handover', e.number, 'sick', 'leave', 'absence']))) {
                for (const tell of [...ids, e.employmentId, e.number, 'SICKNESS', 'PAID_LEAVE', 'RESTRICTED', CANARY.medicalNote, CANARY.certificate]) {
                    expect({ surface, tell, told: a.text.includes(tell) }).toEqual({ surface, tell, told: false });
                }
            }
        }
        expect(await prisma.notification.count({ where: { tenantId: ws.tenantId } })).toBe(0);
        // ERP's agent tools read the bank (P20). None is about people or takes a
        // key of the people domain, so an agent reaches no employment record.
        expect(ERP_AGENT_TOOLS.filter((t) => !t.authorize.keys || t.authorize.keys.some((k) => k.startsWith('erp_hr'))).map((t) => t.name)).toEqual([]);
        expect([...READ_TOOLS, ...ERP_AGENT_TOOLS].filter((t) => /hr|absence|employ|leave|payroll|statutory/i.test(t.name)).map((t) => t.name)).toEqual([]);
    });
});

describe('the planted values', () => {
    it('reach only the readers holding their key, through every HR read', async () => {
        const ill = await record(readers.medic, subject, 'SICKNESS', '2026-03-16', '2026-03-17');
        const reads = (ctx: RequestContext): Record<string, () => Promise<unknown>> => ({
            employments: () => listEmployments(ctx, {}),
            employmentsByIdentifier: () => listEmployments(ctx, { q: CANARY.identifier }),
            employment: () => getEmployment(ctx, subject.employmentId),
            refusedEmployment: () => getEmployment(ctx, refused.id),
            pay: () => readPay(ctx, subject.employmentId),
            statutory: () => readStatutory(ctx, subject.employmentId),
            events: () => listEmploymentEvents(ctx, {}),
            payload: () => readSubmissionPayload(ctx, refused.submissionId),
            steps: () => listHrSteps(ctx, refused.id),
            people: () => searchHrPeople(ctx, 'Synthetic'),
            peopleByIdentifier: () => searchHrPeople(ctx, CANARY.identifier),
            employers: () => readHrEmployers(ctx),
            shifts: () => listShifts(ctx, {}),
            months: () => listTimeMonths(ctx, {}),
            month: () => getTimeMonth(ctx, '2026-03'),
            absences: () => listAbsences(ctx, {}, NOW),
            medical: () => readMedical(ctx, ill.id),
            balance: () => readLeaveBalance(ctx, subject.employmentId, NOW),
            myLeave: () => readMyLeave(ctx, NOW),
            team: () => readTeamAvailability(ctx, { from: '2026-02-01', to: '2026-04-30' }, NOW),
        });
        const reach: Record<string, Record<string, Canary[]>> = {};
        for (const [name, ctx] of Object.entries(readers)) {
            reach[name] = {};
            for (const [read, act] of Object.entries(reads(ctx))) {
                const a = await answerOf(act);
                const saw = found(a.text);
                if (saw.length > 0) reach[name][read] = saw;
                // A refusal never carries one, not even in its stack.
                if (!a.ok) expect({ name, read, saw }).toEqual({ name, read, saw: [] });
            }
        }
        const none = {};
        expect(reach).toEqual({
            owner: none, hr: none, bank: none, manager1: none, manager2: none, employee: none, reader: none, auditor: none,
            medic: { medical: ['medicalNote', 'certificate'] },
            payroll: {
                refusedEmployment: ['registerRefusalText'], events: ['registerRefusalText'], pay: ['salary'],
                statutory: ['identifier', 'statutoryName'], payload: ['salary', 'statutoryName'],
            },
        });
        // The account number without the bank key: masked, the last four at most.
        const masked = await readStatutory(readers.payroll, subject.employmentId);
        expect(masked.bankIbanMasked).toBe(true);
        expect((masked.bankIban ?? '').replace(/[^A-Z0-9]/g, '').length).toBeLessThanOrEqual(8);
    });

    it('are in no error, whatever a caller sends', async () => {
        session.tenantId = ws.tenantId;
        session.userId = keeper.userId as string;
        const ill = await prisma.erpAbsence.findFirstOrThrow({ where: { employmentId: subject.employmentId, absenceKind: 'SICKNESS' }, select: { id: true } });
        const send = async (handler: unknown, method: string, body: unknown, params: Record<string, string> = {}) => {
            const req = new NextRequest(`http://localhost/api/t/${ws.tenantId}/x`, {
                method, body: JSON.stringify(body), headers: { 'content-type': 'application/json' },
            });
            const res = (await (handler as (r: NextRequest, c: unknown) => Promise<Response>)(req, {
                params: Promise.resolve({ tenantSlug: ws.tenantId, ...params }),
            })) as Response;
            return { status: res.status, text: await res.text() };
        };
        const body = (over: Record<string, unknown>) => ({
            bookId: ws.bookId, employeeId: subject.employeeId, profile: 'PRIVATE_SECTOR_LABOUR_CONTRACT', createKey: command(),
            contract: terms({ baseSalary: CANARY.salary, salaryCurrency: 'EUR' }),
            statutory: { statutoryName: CANARY.statutoryName, identifierKind: 'EGN', personalIdentifier: CANARY.identifier, bankIban: CANARY.iban },
            ...over,
        });
        const answers = {
            duplicateEmployment: await send(employmentsRoute.POST, 'POST', body({})),
            takenIdentifier: await send(employmentsRoute.POST, 'POST', body({ employeeId: await ws.addEmployee('Synthetic duplicate') })),
            wrongTypes: await send(employmentsRoute.POST, 'POST', body({ contract: { ...terms(), baseSalary: { v: CANARY.salary } }, statutory: [CANARY.identifier, CANARY.iban] })),
            wrongKind: await send(employmentsRoute.POST, 'POST', body({ statutory: { statutoryName: CANARY.statutoryName, identifierKind: CANARY.identifier, personalIdentifier: CANARY.identifier } })),
            wrongAccount: await send(employmentsRoute.POST, 'POST', body({
                employeeId: await ws.addEmployee('Synthetic account'),
                statutory: { statutoryName: CANARY.statutoryName, identifierKind: 'EGN', personalIdentifier: egnOf(319), bankIban: `${CANARY.iban.slice(0, 2)}81${CANARY.iban.slice(4)}` },
            })),
            medicalWrongType: await send(medicalRoute.PUT, 'PUT', { medicalNote: [CANARY.medicalNote], expectedVersion: 1 }, { absenceId: ill.id }),
            medicalStale: await send(medicalRoute.PUT, 'PUT', { medicalNote: 'replaced', expectedVersion: 99 }, { absenceId: ill.id }),
        };
        // The database's own refusal of a row that carries them.
        const refusal = await answerOf(() => runInTenantContext(readers.medic, (db) => db.erpAbsence.create({
            data: {
                tenantId: ws.tenantId, employmentId: subject.employmentId, absenceKind: 'SICKNESS', absenceStatus: 'REQUESTED',
                startsOn: asDate('2026-05-04'), endsOn: asDate('2026-05-05'), workingDays: 2, requestedByUserId: readers.medic.userId as string,
                commandId: command(), medicalNote: CANARY.medicalNote, medicalCertificateRef: CANARY.certificate,
            },
        })));
        expect([refusal.ok, found(refusal.text), refusal.text.includes('SICKNESS')]).toEqual([false, [], false]);
        const told = Object.fromEntries(Object.entries(answers).map(([k, a]) => [k, { status: a.status, found: found(a.text) }]));
        expect(told).toEqual({
            duplicateEmployment: { status: 409, found: [] }, takenIdentifier: { status: 409, found: [] }, wrongTypes: { status: 400, found: [] },
            wrongKind: { status: 400, found: [] }, wrongAccount: { status: 400, found: [] }, medicalWrongType: { status: 400, found: [] },
            // Shown to somebody who holds the medical key, so the page can lay the two side by side.
            medicalStale: { status: 409, found: ['medicalNote', 'certificate'] },
        });
    });

    it('are on no shared surface, in no log line, no stream, no export and no plain column', async () => {
        await saveMedical(readers.medic, (await prisma.erpAbsence.findFirstOrThrow({
            where: { employmentId: subject.employmentId, absenceKind: 'SICKNESS' }, select: { id: true },
        })).id, { medicalNote: CANARY.medicalNote, expectedVersion: 1 });

        for (const [name, ctx] of Object.entries({ ...readers, keeper })) {
            const surfaces = await sharedSurfaces(ctx, Object.values(CANARY));
            // A surface that refused proves nothing, so which ones answered is part of the claim.
            if (name === 'keeper' || name === 'manager1') {
                const refusedBy = Object.entries(surfaces).filter(([, a]) => !a.ok).map(([k, a]) => `${k} ${a.reason}`);
                expect({ name, refusedBy }).toEqual({ name, refusedBy: REFUSED_SURFACES[name] });
            }
            for (const [surface, a] of Object.entries(surfaces)) {
                expect({ name, surface, saw: found(a.text) }).toEqual({ name, surface, saw: [] });
            }
            expect({ name, saw: found((await answerOf(() => listAuditLogPage(ctx))).text) }).toEqual({ name, saw: [] });
        }
        expect(await reasonOf(() => exportModuleRecordsPage(keeper, 'ERP', 'employments', null))).toBe('400 MODULE_EXPORT_UNKNOWN_KIND');
        const bundle = JSON.stringify(await exportTenantData({ tenantId: ws.tenantId }));
        expect(found(bundle)).toEqual([]);
        for (const id of refused.taskIds) {
            expect(found((await answerOf(() => listTaskComments(keeper, id))).text)).toEqual([]);
            expect(found((await answerOf(() => getTaskActivity(keeper, id))).text)).toEqual([]);
        }
        const titles = (await prisma.task.findMany({ where: { tenantId: ws.tenantId }, select: { title: true, description: true } })).map((t) => t.title.replace(/E-\d+/, 'E-n'));
        expect(new Set(titles)).toEqual(new Set(['Employment register record for E-n', 'Employee copy for E-n']));

        await flushAllAuditStreams();
        expect(streamed.length).toBeGreaterThan(0);
        expect(streamed.join('')).toContain('ERP_HR_ABSENCE_RECORDED');
        expect(found(streamed.join('\n'))).toEqual([]);
        expect(logged.length).toBeGreaterThan(0);
        expect(found(logged.join('\n'))).toEqual([]);
        expect(logged.filter((l) => l.includes('SICKNESS'))).toEqual([]);

        // Every table that names this workspace, as Postgres holds it.
        const tables = await prisma.$queryRawUnsafe<Array<{ t: string }>>(
            `SELECT table_name AS t FROM information_schema.columns WHERE table_schema = 'public' AND column_name = 'tenantId'`,
        );
        const holds: string[] = [];
        let scanned = 0;
        for (const { t } of tables) {
            const rows = await prisma.$queryRawUnsafe<Array<{ r: string }>>(`SELECT row_to_json(x)::text AS r FROM "${t}" x WHERE "tenantId" = $1`, ws.tenantId);
            scanned += rows.length;
            if (found(rows.map((r) => r.r).join('\n')).length > 0) holds.push(t);
        }
        expect(scanned).toBeGreaterThan(50);
        expect(holds).toEqual([]);
        const raw = async (sql: string) => (await prisma.$queryRawUnsafe<Array<Record<string, string | null>>>(sql, ws.tenantId)).flatMap((r) => Object.values(r));
        // Less the fixtures' own rows, which are written past the encrypting client.
        const cipher = [
            ...(await raw(`SELECT "statutoryName", "personalIdentifier", "bankIban" FROM "ErpEmployeeStatutoryRecord" WHERE "tenantId" = $1`)),
            ...(await raw(`SELECT "baseSalary" FROM "ErpEmploymentContractVersion" WHERE "tenantId" = $1 AND "contentHash" <> repeat('c', 64)`)),
            ...(await raw(`SELECT "registerPayload" FROM "ErpEmploymentSubmission" WHERE "tenantId" = $1 AND "payloadHash" <> repeat('d', 64)`)),
            ...(await raw(`SELECT "registerRefusalText" FROM "ErpEmploymentSubmission" WHERE "tenantId" = $1 AND "registerRefusalText" IS NOT NULL`)),
            ...(await raw(`SELECT "medicalCertificateRef", "medicalNote" FROM "ErpAbsence" WHERE "tenantId" = $1 AND "absenceKind" = 'SICKNESS'`)),
        ];
        expect(cipher.length).toBeGreaterThanOrEqual(12);
        expect(cipher.filter((c) => !/^v[12]:/.test(String(c)))).toEqual([]);
    });
});

interface TrailRow { action: string; entity: string; entityId: string; detailsJson: unknown; diffJson: unknown; metadataJson: unknown; userId: string | null }
const trailOf = (where: { entityId?: string; action?: string | { startsWith: string }; userId?: string | null; createdAt?: { gt: Date } } = {}) =>
    prisma.auditLog.findMany({ where: { tenantId: ws.tenantId, ...where }, orderBy: { createdAt: 'asc' } }) as unknown as Promise<TrailRow[]>;

describe('what the audit log lets a reader without the medical key work out', () => {
    it('never whose absence was sickness', async () => {
        const a = await person('trail-leave');
        const b = await person('trail-sick');
        const leave = await record(readers.medic, a, 'UNPAID_LEAVE', '2026-02-02', '2026-02-06');
        await decideAbsence(readers.hr, leave.id, { approve: true, expectedVersion: 1 }, NOW);
        const ill = await record(readers.medic, b, 'SICKNESS', '2026-02-02', '2026-02-06');
        expect(await reasonOf(() => cancelAbsence(readers.hr, ill.id, { expectedVersion: 1 }, NOW))).toBe('403 ERP_HR_ABSENCE_RESTRICTED');
        expect(await reasonOf(() => readMedical(readers.hr, ill.id))).toBe('403 ERP_MEDICAL_VIEW_REQUIRED');
        await cancelAbsence(readers.medic, leave.id, { expectedVersion: 2 }, NOW);
        await cancelAbsence(readers.medic, ill.id, { expectedVersion: 1 }, NOW);
        // Rows about an absence: a sickness has no decision, and that cannot be hidden.
        const about = async (id: string) => (await trailOf({ entityId: id })).filter((r) => r.action.startsWith('ERP_')).map((r) => r.action);
        expect(await about(leave.id)).toEqual(['ERP_HR_ABSENCE_RECORDED', 'ERP_HR_ABSENCE_DECIDED', 'ERP_HR_ABSENCE_CANCELLED']);
        expect(await about(ill.id)).toEqual(['ERP_HR_ABSENCE_RECORDED', 'ERP_HR_ABSENCE_CANCELLED']);
        // So no row may say whose absence it is, or when.
        const mentioning = (await trailOf()).filter((r) => [ill.id, leave.id].some((id) => JSON.stringify(r).includes(id)));
        expect(mentioning.length).toBeGreaterThan(5);
        for (const row of mentioning) {
            const text = JSON.stringify(row);
            const told = [a.employmentId, a.number, a.employeeId, a.userId, b.employmentId, b.number, b.employeeId, b.userId, '2026-02-02', '2026-02-06']
                .filter((x) => text.includes(x));
            expect({ action: row.action, told }).toEqual({ action: row.action, told: [] });
        }
    });

    it('that the medical details were read, but not of which absence', async () => {
        const e = await person('read-note');
        const ill = await record(readers.medic, e, 'SICKNESS', '2026-02-09', '2026-02-10');
        const since = new Date();
        await readMedical(readers.medic, ill.id);
        const rows = await trailOf({ createdAt: { gt: since }, userId: readers.medic.userId });
        expect(rows.map((r) => [r.action, r.entity, r.entityId])).toEqual([['ERP_HR_RESTRICTED_NOTE_READ', 'ErpAbsence', 'restricted']]);
        const text = JSON.stringify(rows);
        for (const tell of [ill.id, e.employmentId, e.number, e.employeeId, '2026-02-09']) expect(text).not.toContain(tell);
        expect(text).not.toMatch(/sick|medic|certif/i);
    });
});

describe('what HR without the medical key can work out', () => {
    it('that an absence is restricted, and nothing further', async () => {
        const e = await person('restricted-list');
        const ill = await record(readers.medic, e, 'SICKNESS', '2026-02-09', '2026-02-10');
        const paid = await ask(e, 'PAID_LEAVE', '2026-02-16', '2026-02-17');
        await decideAbsence(readers.hr, paid.id, { approve: true, expectedVersion: 1 }, NOW);
        const { items } = await listAbsences(readers.hr, { employmentId: e.employmentId }, NOW);
        // RESTRICTED is by contract the word for "not leave"; no field explains it.
        expect(items.map((i) => [i.id, i.absenceKind, i.absenceStatus, i.can])).toEqual([
            [paid.id, 'PAID_LEAVE', 'APPROVED', { decide: false, cancel: true, readMedical: false, changeRecord: true }],
            [ill.id, 'RESTRICTED', 'APPROVED', { decide: false, cancel: false, readMedical: false, changeRecord: true }],
        ]);
        expect(await reasonOf(() => readMedical(readers.hr, ill.id))).toBe(await reasonOf(() => readMedical(readers.hr, paid.id)));
        // One line of absence, whatever it is made of.
        const month = await getTimeMonth(readers.hr, '2026-02');
        const lines = month.lines.filter((l) => l.employmentId === e.employmentId);
        expect(lines.map((l) => [l.payCode, l.days])).toEqual([['ABSENCE', 4]]);
        expect(JSON.stringify(month)).not.toMatch(/SICKNESS|PAID_LEAVE|medic/i);
        // The view asked directly, as a page would build it.
        const row = (await runInTenantContext(readers.hr, (db) => db.erpAbsence.findFirstOrThrow({ where: { id: ill.id }, include: { employment: true } }))) as unknown as AbsenceRow;
        const caller = { userId: readers.hr.userId, employeeIds: new Set<string>(), selfIds: new Set<string>(), managerEmployeeId: null } as unknown as HrCaller;
        expect(absenceStanding(readers.hr, row, caller, undefined).restricted).toBe(true);
        expect(absenceView(readers.hr, row, caller, undefined).absenceKind).toBe('RESTRICTED');
    });
});

describe('what somebody without the payroll key can work out', () => {
    it('of the pay: nothing from the employment, its versions, its audit rows or a refusal', async () => {
        const detail = JSON.stringify(await getEmployment(readers.hr, subject.employmentId));
        expect(detail).not.toMatch(/salary|baseSalary|contentHash/i);
        const denied = [
            await reasonOf(() => readPay(readers.hr, subject.employmentId)),
            await reasonOf(() => readStatutory(readers.hr, subject.employmentId)),
            await reasonOf(() => readSubmissionPayload(readers.hr, refused.submissionId)),
            await reasonOf(() => readApprovedTimeForPayroll(readers.hr, { bookId: ws.bookId, periodCode: '2026-02' })),
        ];
        expect(new Set(denied)).toEqual(new Set(['403 ERP_PAYROLL_VIEW_REQUIRED']));
        // The keyed digest of the terms and the pay is in no audit row.
        const hashes = await prisma.erpEmploymentContractVersion.findMany({ where: { tenantId: ws.tenantId, employmentId: { in: [subject.employmentId, refused.id] }, contentHash: { not: 'c'.repeat(64) } }, select: { contentHash: true } });
        expect(hashes).toHaveLength(2);
        const added = await trailOf({ action: 'ERP_CONTRACT_VERSION_ADDED' });
        expect(added.length).toBeGreaterThan(0);
        for (const h of hashes) expect(JSON.stringify(await trailOf())).not.toContain(h.contentHash);
    });

    it('of a restricted employment: that somebody holds up the month, and no more', async () => {
        const e = await person('hidden');
        const leave = await ask(e, 'PAID_LEAVE', '2026-02-23', '2026-02-24');
        const before = await getEmployment(readers.payroll, e.employmentId);
        await restrictEmployment(readers.payroll, e.employmentId, { expectedVersion: before.version });

        const hidden = {
            detail: await reasonOf(() => getEmployment(readers.hr, e.employmentId)),
            unknown: await reasonOf(() => getEmployment(readers.hr, 'cmnothing000000000000000')),
            balance: await reasonOf(() => readLeaveBalance(readers.hr, e.employmentId, NOW)),
            steps: await reasonOf(() => listHrSteps(readers.hr, e.employmentId)),
            decide: await reasonOf(() => decideAbsence(readers.hr, leave.id, { approve: true, expectedVersion: 1 }, NOW)),
            inTx: await reasonOf(() => runInTenantContext(readers.hr, (db) => readEmploymentInTx(db, readers.hr, e.employmentId))),
        };
        expect(new Set(Object.values(hidden))).toEqual(new Set(['404 ERP_HR_NOT_FOUND']));
        const lists = JSON.stringify([
            await listEmployments(readers.hr, {}), await listEmployments(readers.hr, { q: e.number }), await listEmploymentEvents(readers.hr, {}),
            await listAbsences(readers.hr, {}, NOW), await listShifts(readers.hr, {}),
        ]);
        for (const tell of [e.employmentId, e.number]) expect(lists).not.toContain(tell);
        const month = await getTimeMonth(readers.hr, '2026-02');
        expect(JSON.stringify(month)).not.toContain(e.employmentId);
        // By contract: the month says something waits, naming nobody.
        expect(month.blockers.filter((b) => b.employmentId === null).length).toBeGreaterThan(0);
        expect(await reasonOf(() => approveTimeMonth(readers.hr, '2026-02', { expectedRevision: 0, contentHash: 'a'.repeat(64) }))).toBe('409 ERP_HR_MONTH_BLOCKED');

        // The restriction let the account go, so linking it again answers as for any account nobody holds.
        const free = await employ({ employeeId: await ws.addEmployee('Synthetic free'), startOn: START });
        const v = (await getEmployment(readers.hr, free.id)).version;
        const taken = await answerOf(() => linkEmploymentAccount(readers.hr, free.id, { accountUserId: e.userId, expectedVersion: v }));
        expect(taken.reason).toBe('answered');
        for (const tell of [e.employmentId, e.number]) expect(taken.text).not.toContain(tell);
    });
});
