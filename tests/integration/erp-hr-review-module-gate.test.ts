/**
 * The employment records (Inflect Business P22) while a workspace gains and
 * loses ERP, asked of every route handler and page by one session.
 *
 *   - ERP never granted, granted and withdrawn, switched off by the
 *     workspace, not paid for, read only, and bought by the seat: the next
 *     request of the same session is judged by what is true then, and so is
 *     a job of the module.
 *   - A role, a restricted key or the membership withdrawn between two
 *     requests of one session.
 *   - An organization that holds ERP alone (no CRM, no compliance product,
 *     no audit workspace) carries one person from the contract to the last
 *     day over HTTP, steps as tasks included.
 */
import { randomUUID } from 'crypto';
import type { ReactElement } from 'react';
import { NextRequest } from 'next/server';
import { PrismaClient, Role } from '@prisma/client';

import { prismaTestClient } from '../helpers/db';
import { deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { openHrWorkspace, todayPlus, type HrWorkspace } from '../helpers/erp-hr-fixtures';
import { E, ROUTES, call, command, egnOf, loadHandlers, nameOf, route, session, terms, world, type Ids, type Route } from '../helpers/erp-hr-routes';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { modulePageRefusalTarget } from '@/lib/modules/module-page';
import { readModuleJobAdmission } from '@/lib/server/module-grants.server';
import { getOrgPermissions } from '@/lib/permissions';
import type { OrgContext } from '@/app-layer/types';
import { recordModuleBillingEvent } from '@/app-layer/usecases/module-subscriptions';
import { assignModuleSeat, releaseModuleSeat } from '@/app-layer/usecases/module-seats';
import { setOrganizationModuleGrantAsPlatform } from '@/app-layer/usecases/org-module-grants';
import * as tasksRoute from '@/app/api/t/[tenantSlug]/tasks/route';
import * as controlsRoute from '@/app/api/t/[tenantSlug]/controls/route';
import * as crmRoute from '@/app/api/t/[tenantSlug]/crm/accounts/route';
import HrPage from '@/app/t/[tenantSlug]/(app)/erp/hr/page';
import EmploymentPage from '@/app/t/[tenantSlug]/(app)/erp/hr/[employmentId]/page';
import AttendancePage from '@/app/t/[tenantSlug]/(app)/erp/hr/attendance/page';
import TeamPage from '@/app/t/[tenantSlug]/(app)/erp/hr/team/page';

jest.mock('@/lib/auth', () => ({
    __esModule: true,
    ...jest.requireActual('@/lib/auth'),
    getSessionOrThrow: async () => ({ ...session, email: '', role: 'READER' }),
}));
jest.mock('next-intl/server', () => ({ getTranslations: async () => (key: string) => key, getLocale: async () => 'en' }));
let mockBillingMode: 'SAAS' | 'SELFHOSTED' = 'SELFHOSTED';
jest.mock('@/lib/billing/billing-mode', () => ({ getBillingMode: () => mockBillingMode }));

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(270_000);

let w: HrWorkspace;
let off: HrWorkspace;
let solo: HrWorkspace;
let ids: Ids;
let owner = '';
let manager = '';
let offOwner = '';
const ALL = ['erp.payroll_view', 'erp.bank_view', 'erp.medical_view'] as const;
const NAME = 'Quilla Gate';

beforeAll(async () => {
    await loadHandlers();
    w = await openHrWorkspace(prisma, 'gate');
    off = await openHrWorkspace(prisma, 'gateoff', { erpOff: true });
    solo = await openHrWorkspace(prisma, 'gatesolo');
    owner = await w.addMember('owner', Role.OWNER, [...ALL]);
    manager = await w.addMember('manager', Role.ADMIN, [...ALL]);
    offOwner = await off.addMember('owner', Role.OWNER, [...ALL]);
    ids = await world(prisma, w, owner, NAME, 21);
});

afterAll(async () => {
    const orgs = (await prisma.organization.findMany({ where: { slug: { in: [w, off, solo].map((x) => x.tenantId) } }, select: { id: true } })).map((o) => o.id);
    await deleteOrgAuditRowsForOrganizations(prisma, orgs);
    await prisma.taskReminder.deleteMany({ where: { tenantId: { in: [w.tenantId, solo.tenantId] } } });
    for (const x of [w, off, solo]) await x.cleanup();
    await prisma.$disconnect();
});

const page = (component: unknown, params: Record<string, string>) =>
    (component as (p: unknown) => Promise<ReactElement>)({ params: Promise.resolve(params), searchParams: Promise.resolve({}) });

/** What the four pages do for this person: `open`, `forbidden`, or the refusal thrown. */
async function pagesFor(as: string, at: HrWorkspace): Promise<string[]> {
    Object.assign(session, { userId: as, tenantId: at.tenantId });
    const params = { tenantSlug: at.tenantId, employmentId: ids.employmentId };
    return Promise.all(
        [HrPage, EmploymentPage, AttendancePage, TeamPage].map((p) =>
            page(p, params).then(
                (el) => (el.type === ForbiddenPage ? 'forbidden' : 'open'),
                (e: { status?: number; message: string }) => `${e.status ?? e.message}`,
            ),
        ),
    );
}

/** Every handler, for one person, as the set of answers its reads and its writes gave. */
async function sweep(as: string, at: HrWorkspace): Promise<{ reads: string[]; writes: string[] }> {
    const reads = new Set<string>();
    const writes = new Set<string>();
    for (const r of ROUTES) {
        const a = await call(as, at, r, ids);
        // A stale-version answer shows the record to somebody who may read it.
        if (a.status >= 400 && a.reason !== 'ERP_STALE_VERSION') expect(a.text).not.toContain(NAME);
        (r.method === 'GET' ? reads : writes).add(`${a.status} ${a.reason ?? ''}`.trim());
    }
    return { reads: [...reads].sort(), writes: [...writes].sort() };
}
const layoutTarget = (at: HrWorkspace, as: string) => modulePageRefusalTarget('ERP', at.tenantId, as);
const job = (at: HrWorkspace) => readModuleJobAdmission('ERP', { tenantId: at.tenantId });

/** Refused at every door, and the same words at each. */
async function expectShut(at: HrWorkspace, as: string) {
    const shut = await sweep(as, at);
    expect(shut).toEqual({ reads: ['404 MODULE_NOT_GRANTED'], writes: ['404 MODULE_NOT_GRANTED'] });
    expect(await pagesFor(as, at)).toEqual(['404', '404', '404', '404']);
    expect(await layoutTarget(at, as)).not.toBeNull();
    expect(await job(at)).toEqual({ admitted: false, reason: 'MODULE_NOT_HELD' });
}
async function expectOpen(as: string) {
    const got = await sweep(as, w);
    expect(got.reads).toEqual(['200']);
    expect(got.writes.filter((x) => /MODULE|ERP_HR_\w+_REQUIRED/.test(x))).toEqual([]);
    expect(await pagesFor(as, w)).toEqual(['open', 'open', 'open', 'open']);
    expect(await layoutTarget(w, as)).toBeNull();
    expect(await job(w)).toMatchObject({ admitted: true });
}

const orgOf = async (at: HrWorkspace): Promise<OrgContext> => {
    const org = await prisma.organization.findUniqueOrThrow({ where: { slug: at.tenantId } });
    return { requestId: randomUUID(), userId: owner, organizationId: org.id, orgSlug: org.slug, orgRole: 'ORG_OWNER', permissions: getOrgPermissions('ORG_OWNER') };
};

describe('the module gate, asked by one session at every handler and page', () => {
    it('never granted: refused, even to an owner holding every restricted key', async () => {
        await expectShut(off, offOwner);
    });

    it('granted, withdrawn and granted again', async () => {
        await expectOpen(owner);
        await setOrganizationModuleGrantAsPlatform({ organizationSlug: w.tenantId, module: 'ERP', granted: false });
        await expectShut(w, owner);
        await setOrganizationModuleGrantAsPlatform({ organizationSlug: w.tenantId, module: 'ERP', granted: true });
        await expectOpen(owner);
    });

    it('switched off by the workspace', async () => {
        await prisma.tenantModuleOptOut.create({ data: { tenantId: w.tenantId, module: 'ERP' } });
        await expectShut(w, owner);
        await prisma.tenantModuleOptOut.deleteMany({ where: { tenantId: w.tenantId } });
        expect((await call(owner, w, route('GET employments'), ids)).status).toBe(200);
    });

    it('released to nobody: the grant alone opens nothing', async () => {
        const was = process.env.MODULE_PREVIEW_ERP_TENANTS;
        process.env.MODULE_PREVIEW_ERP_TENANTS = solo.tenantId;
        await expectShut(w, owner);
        process.env.MODULE_PREVIEW_ERP_TENANTS = was;
    });

    it('unpaid, paid, suspended to reading only, and by the seat', async () => {
        mockBillingMode = 'SAAS';
        let minute = 0;
        const bill = (kind: 'ACTIVATED' | 'SUSPENDED' | 'SEATS_CHANGED', more: { seats?: number | null } = {}) =>
            recordModuleBillingEvent({
                organizationSlug: w.tenantId, provider: 'SANDBOX', providerEventId: `evt-${randomUUID()}`, offer: 'ERP', kind,
                occurredAt: new Date(Date.now() - 3_600_000 + (minute += 1) * 60_000), ...more,
            });
        try {
            await expectShut(w, owner);
            expect((await bill('ACTIVATED', { seats: null })).outcome).toBe('APPLIED');
            await expectOpen(owner);

            expect((await bill('SUSPENDED')).outcome).toBe('APPLIED');
            for (const r of ROUTES) {
                const a = await call(owner, w, r, ids);
                const want = r.method !== 'GET' ? '403 MODULE_READ_ONLY' : r.key === 'manage' ? '403 undefined' : '200 undefined';
                expect(`${nameOf(r)} ${a.status} ${a.reason}`).toBe(`${nameOf(r)} ${want}`);
            }
            expect(await pagesFor(owner, w)).toEqual(['open', 'open', 'open', 'open']);
            expect(await job(w)).toEqual({ admitted: false, reason: 'MODULE_READ_ONLY' });

            expect((await bill('ACTIVATED', { seats: 1 })).outcome).toBe('APPLIED');
            const org = await orgOf(w);
            const none = await sweep(owner, w);
            expect(none).toEqual({ reads: ['403 MODULE_SEAT_REQUIRED'], writes: ['403 MODULE_SEAT_REQUIRED'] });
            expect((await pagesFor(owner, w)).filter((x) => x === 'open')).toEqual([]);
            expect(await layoutTarget(w, owner)).not.toBeNull();
            await assignModuleSeat(org, { module: 'ERP', userId: owner });
            expect((await sweep(owner, w)).reads).toEqual(['200']);
            // The seat is one person's: the other administrator still has none.
            expect((await sweep(manager, w)).reads).toEqual(['403 MODULE_SEAT_REQUIRED']);
            const seat = await prisma.organizationModuleSeat.findFirstOrThrow({ where: { organizationId: org.organizationId, userId: owner, state: 'CLAIMED' } });
            await releaseModuleSeat(org, { seatId: seat.id });
            expect((await call(owner, w, route('GET employments'), ids)).reason).toBe('MODULE_SEAT_REQUIRED');
        } finally {
            mockBillingMode = 'SELFHOSTED';
            const { organizationId } = await orgOf(w);
            await prisma.organizationModuleSeat.deleteMany({ where: { organizationId } });
            await prisma.moduleBillingEvent.deleteMany({ where: { organizationId } });
            await prisma.organizationModuleSubscription.deleteMany({ where: { organizationId } });
        }
    });
});

describe('a grant withdrawn from a person between two requests of one session', () => {
    const mine = () => ({ where: { tenantId: w.tenantId, userId: manager } });
    const ask = async (name: string) => {
        const a = await call(manager, w, route(name), ids);
        return `${a.status} ${a.reason ?? ''}`.trim();
    };

    it('payroll, medical, the role and the membership each stop at the next request', async () => {
        const pay = `GET ${E}/pay`;
        const medical = 'GET absences/[absenceId]/medical';
        expect([await ask(pay), await ask(medical), await ask('GET shifts')]).toEqual(['200', '200', '200']);
        await prisma.tenantMembership.updateMany({ ...mine(), data: { restrictedAccess: ['erp.medical_view'] } });
        expect([await ask(pay), await ask(medical), await ask('GET shifts')]).toEqual(['403 ERP_PAYROLL_VIEW_REQUIRED', '200', '200']);
        await prisma.tenantMembership.updateMany({ ...mine(), data: { restrictedAccess: [] } });
        expect(await ask(medical)).toBe('403 ERP_MEDICAL_VIEW_REQUIRED');
        await prisma.tenantMembership.updateMany({ ...mine(), data: { role: Role.READER } });
        expect([await ask('GET shifts'), await ask('GET employers'), await ask('GET availability')]).toEqual(['403', '403', '200']);
        expect(await pagesFor(manager, w)).toEqual(['forbidden', 'forbidden', 'forbidden', 'open']);
        await prisma.tenantMembership.updateMany({ ...mine(), data: { status: 'DEACTIVATED' } });
        expect((await sweep(manager, w)).reads).toEqual(['403']);
        expect((await pagesFor(manager, w)).filter((x) => x === 'open' || x === 'forbidden')).toEqual([]);
    });
});

describe('an organization that holds ERP alone', () => {
    type Handler = (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;
    const outside = async (as: string, handler: unknown, tail: string) => {
        Object.assign(session, { userId: as, tenantId: solo.tenantId });
        const res = await (handler as Handler)(new NextRequest(`http://localhost/api/t/${solo.tenantId}/${tail}`), { params: Promise.resolve({ tenantSlug: solo.tenantId }) });
        return { status: res.status, text: await res.text() };
    };

    it('takes a person from the contract to the last day over HTTP', async () => {
        await prisma.organization.update({ where: { slug: solo.tenantId }, data: { modulePolicy: 'EXPLICIT' } });
        const boss = await solo.addMember('boss', Role.OWNER, [...ALL]);
        const second = await solo.addMember('second', Role.ADMIN);
        const worker = await solo.addMember('worker', Role.READER);
        const authorityId = await solo.addAuthority();
        const employeeId = await solo.addEmployee('Solo Worker');
        for (const [handler, tail] of [[controlsRoute.GET, 'controls'], [crmRoute.GET, 'crm/accounts']] as const) {
            expect((await outside(boss, handler, tail)).status).toBe(404);
        }

        const at: Ids = { ...ids, bookId: solo.bookId, employeeId };
        const send = async (as: string, name: string, body?: unknown, want = [200, 201]) => {
            const r: Route = route(name);
            const a = await call(as, solo, r, at, { body, query: '' });
            if (!want.includes(a.status)) throw new Error(`${name}: ${a.status} ${a.text}`);
            return JSON.parse(a.text) as Record<string, unknown>;
        };
        const startOn = todayPlus(0);
        const made = await send(boss, 'POST employments', {
            bookId: solo.bookId, employeeId, accountUserId: worker, profile: 'PRIVATE_SECTOR_LABOUR_CONTRACT', createKey: command(),
            contract: terms({ signedOn: todayPlus(-1), effectiveFrom: startOn, baseSalary: '1500.00', salaryCurrency: 'EUR' }),
            statutory: { statutoryName: 'Соло Работник', identifierKind: 'EGN', personalIdentifier: egnOf(31) },
        });
        at.employmentId = made.id as string;
        at.eventId = (await prisma.erpEmploymentEvent.findFirstOrThrow({ where: { employmentId: at.employmentId } })).id;

        // The steps are tasks of the shared engine, read by those who manage employment.
        const tasks = await outside(boss, tasksRoute.GET, 'tasks');
        expect([tasks.status, tasks.text.includes('Employment register record for')]).toEqual([200, true]);
        expect(tasks.text).not.toContain('Solo Worker');
        expect((await outside(second, tasksRoute.GET, 'tasks')).text).toContain('Employment register record for');
        expect((await outside(worker, tasksRoute.GET, 'tasks')).text).not.toContain('Employment register record for');

        await send(boss, 'POST events/[eventId]/submissions', {});
        const record = () => prisma.erpEmploymentSubmission.findFirstOrThrow({ where: { eventId: at.eventId }, orderBy: { attempt: 'desc' } });
        at.submissionId = (await record()).id;
        const step = async (body: Record<string, unknown>) =>
            send(boss, 'POST submissions/[submissionId]/steps', { ...body, expectedVersion: (await record()).version });
        const register = async () => {
            at.submissionId = (await record()).id;
            await step({ step: 'VALIDATE' });
            await send(boss, 'POST submissions/[submissionId]/approval', { expectedVersion: (await record()).version }, [403]);
            await send(second, 'POST submissions/[submissionId]/approval', { expectedVersion: (await record()).version });
            await step({ step: 'HAND_OFF', authorityId });
            await step({ step: 'RECEIPT', portalReference: `IN-${randomUUID().slice(0, 8)}`, receivedOn: todayPlus(0) });
        };
        await register();
        await step({ step: 'ACCEPTED', protocolReference: 'PR-1', protocolOn: todayPlus(0), protocolSha256: 'e'.repeat(64), registeredStartOn: startOn });
        await step({ step: 'EMPLOYEE_COPY', employeeCopyOn: todayPlus(0) });
        const version = async () => (await prisma.erpEmployment.findUniqueOrThrow({ where: { id: at.employmentId } })).version;
        await send(boss, `POST ${E}/start`, { actualStartOn: startOn, expectedVersion: await version() });
        await send(worker, 'GET my/leave');

        await send(boss, `POST ${E}/termination`, { occurredOn: todayPlus(0), effectiveOn: todayPlus(0), terminationGround: 'MUTUAL_AGREEMENT', expectedVersion: await version() });
        const steps = (await call(boss, solo, route(`GET ${E}/steps`), at)).text;
        const last = await prisma.task.findFirstOrThrow({ where: { tenantId: solo.tenantId, createKey: { endsWith: ':ACCESS_REVIEW' } } });
        expect(steps).toContain(last.id);
        at.taskId = last.id;
        await send(boss, `POST ${E}/steps/[taskId]/complete`);
        expect((await prisma.task.findUniqueOrThrow({ where: { id: last.id } })).status).toBe('CLOSED');
        // The last day has come, whatever the authority has answered so far.
        await send(boss, `POST ${E}/end`, { expectedVersion: await version() });
        at.eventId = (await prisma.erpEmploymentEvent.findFirstOrThrow({ where: { employmentId: at.employmentId, eventKind: 'TERMINATION' } })).id;
        await send(boss, 'POST events/[eventId]/submissions', {});
        await register();
        await step({ step: 'ACCEPTED', protocolReference: 'PR-2', protocolOn: todayPlus(0), protocolSha256: 'f'.repeat(64) });
        expect((await prisma.erpEmploymentEvent.findUniqueOrThrow({ where: { id: at.eventId } })).status).toBe('REGISTERED');
        expect((await prisma.erpEmployment.findUniqueOrThrow({ where: { id: at.employmentId } })).status).toBe('ENDED');
        // Ending it here changes neither the account nor the directory.
        expect(await prisma.tenantMembership.count({ where: { tenantId: solo.tenantId, userId: worker, status: 'ACTIVE' } })).toBe(1);
        expect((await prisma.employee.findUniqueOrThrow({ where: { id: employeeId } })).status).toBe('ACTIVE');
    });
});
