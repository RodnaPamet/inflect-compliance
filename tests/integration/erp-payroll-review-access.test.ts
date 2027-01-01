/**
 * P23.H review — WHO REACHES PAYROLL, AND WHEN IT STOPS (Inflect Business
 * P23). Every payroll route handler and page, asked by real sessions:
 *
 *   - ERP never granted, withdrawn, switched off by the workspace, not
 *     released, unpaid, read only and bought by the seat: the next request of
 *     the same session is judged by what is true then, and writes nothing.
 *   - Each key taken away on its own, and each taken away between two
 *     requests of one session. An API key, an agent, a job and another
 *     workspace are refused.
 *   - A person reads their own approved payslips and nobody else's.
 *   - An organization that holds ERP alone takes a month from the set-up to
 *     the declarations' figures over HTTP.
 */
import { randomUUID } from 'crypto';
import type { ReactElement } from 'react';
import { NextRequest } from 'next/server';
import { Role, type PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { asDate, openHrWorkspace, type HrWorkspace } from '../helpers/erp-hr-fixtures';
import { session } from '../helpers/erp-hr-routes';
import { PAYROLL_CODES, amountsIn, monthDays, openPayrollShop, reasonOf, type PaidPerson } from '../helpers/erp-payroll-fixtures';
import { PAYROLL_ROUTES, loadPayrollHandlers, payrollRouteName, type PayrollRoute, type PayrollRouteKey } from '../helpers/erp-payroll-routes';
import { PayrollTeam, ask, askHr, done, loadReviewHandlers, said, type Asked, type RunReceipt } from '../helpers/erp-payroll-review';
import type { OrgContext, RequestContext } from '@/app-layer/types';
import { getErpPayRun } from '@/app-layer/usecases/erp/hr/payroll/run-views';
import { getMyPayslip, listMyPayslips } from '@/app-layer/usecases/erp/hr/payroll/payslips';
import { recordModuleBillingEvent } from '@/app-layer/usecases/module-subscriptions';
import { assignModuleSeat, releaseModuleSeat } from '@/app-layer/usecases/module-seats';
import { setOrganizationModuleGrantAsPlatform } from '@/app-layer/usecases/org-module-grants';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { generateApiKey } from '@/lib/auth/api-key-auth';
import { PAYROLL_POSTING_ROLES } from '@/lib/erp/payroll/posting';
import { modulePageRefusalTarget } from '@/lib/modules/module-page';
import { getOrgPermissions, getPermissionsForRole } from '@/lib/permissions';
import * as controlsRoute from '@/app/api/t/[tenantSlug]/controls/route';
import * as risksRoute from '@/app/api/t/[tenantSlug]/risks/route';
import * as auditsRoute from '@/app/api/t/[tenantSlug]/audits/route';
import * as crmRoute from '@/app/api/t/[tenantSlug]/crm/accounts/route';
import * as pmRoute from '@/app/api/t/[tenantSlug]/pm/projects/route';
import PayrollPage from '@/app/t/[tenantSlug]/(app)/erp/hr/payroll/page';
import PayRunPage from '@/app/t/[tenantSlug]/(app)/erp/hr/payroll/[runId]/page';
import OwnPayslipsPage from '@/app/t/[tenantSlug]/(app)/erp/hr/payroll/own/page';

jest.mock('@/lib/auth', () => ({
    __esModule: true,
    ...jest.requireActual('@/lib/auth'),
    getSessionOrThrow: async () => ({ ...session, email: '', role: 'READER' }),
}));
jest.mock('next-intl/server', () => ({ getTranslations: async () => (key: string) => key, getLocale: async () => 'en' }));
let mockBillingMode: 'SAAS' | 'SELFHOSTED' = 'SELFHOSTED';
jest.mock('@/lib/billing/billing-mode', () => ({ getBillingMode: () => mockBillingMode }));

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);

const JULY = '2026-07';
const AUGUST = '2026-08';
const EVERY = ['erp.payroll_view', 'erp.bank_view', 'erp.medical_view', 'erp.treasury_view'] as const;
/** What a handler asks beside payroll's own keys: the ledger's accounts, and amounts to pay, are accounting's too. */
const ALSO_ASKS: Readonly<Record<string, string>> = {
    'PUT posting-map': 'erp_accounting.accounting_manage',
    'GET runs/[runId]/payments': 'erp_accounting.view',
    'POST runs/[runId]/payments': 'erp_accounting.accounting_manage',
};
const OWN = ['GET own-payslips', 'GET own-payslips/[payslipId]'];
/** What nobody refused may be told: the names, and a month's pay of each. */
const NAMES = ['Quilla Gate', 'Bruno Gate', 'Celia Gate'];
const PAY = [1435_56, 1988_11, 1850_00, 2500_00];
/** Which of them an answer tells. A refusal carries its request's id, whose hex digits may hold an amount's by chance. */
const told = (text: string) => [...NAMES.filter((name) => text.includes(name)), ...amountsIn(text, PAY)];

let team: PayrollTeam;
let off: HrWorkspace;
let solo: HrWorkspace;
let foreign: HrWorkspace;
/** Holds every key, and is paid here too. */
let boss = '';
let offBoss = '';
let foreignBoss = '';
let worker = '';
let quilla: PaidPerson;
let bruno: PaidPerson;
let celia: PaidPerson;
let ids: Record<string, string>;
let augustRun: RunReceipt;
let brunoSlip = '';

const nameOf = payrollRouteName;
const queryOf = (r: PayrollRoute, bookId: string) => (r.query ? { ...(r.query.pageSize ? {} : r.query), bookId } : undefined);
/** One route as somebody, about the real records. */
const at = (as: string, slug: string, r: PayrollRoute, headers?: Record<string, string>): Promise<Asked> =>
    ask(as, slug, nameOf(r), { ids, query: queryOf(r, team.bookId), headers });

/** Every payroll row of a workspace, counted by table and by the latest change in it. */
async function rowsOf(tenantId: string): Promise<string> {
    const mine = { where: { tenantId } };
    const counted = await Promise.all([
        prisma.erpPayRun.findMany({ ...mine, select: { id: true, version: true, runStatus: true }, orderBy: { id: 'asc' } }),
        prisma.erpSalaryInstruction.findMany({ ...mine, select: { id: true, version: true, instructionStatus: true }, orderBy: { id: 'asc' } }),
        prisma.erpPayComponent.findMany({ ...mine, select: { id: true, version: true, toPeriod: true }, orderBy: { id: 'asc' } }),
        prisma.erpPayrollEmployerProfile.findMany({ ...mine, select: { id: true, version: true }, orderBy: { id: 'asc' } }),
        prisma.erpPayslip.count(mine), prisma.erpPayTerms.count(mine), prisma.erpPayrollObligation.count(mine),
        prisma.erpPayrollPostingMap.count(mine), prisma.erpPayrollRuleReview.count(mine), prisma.erpJournal.count(mine),
    ]);
    return JSON.stringify(counted);
}

const page = (component: unknown, params: Record<string, string>) =>
    (component as (p: unknown) => Promise<ReactElement>)({ params: Promise.resolve(params), searchParams: Promise.resolve({}) });
/** What the three pages do for somebody: `open`, `forbidden`, or the status thrown. */
async function pagesFor(as: string, slug: string): Promise<string[]> {
    Object.assign(session, { userId: as, tenantId: slug });
    return Promise.all([PayrollPage, PayRunPage, OwnPayslipsPage].map((p) =>
        page(p, { tenantSlug: slug, runId: ids.runId }).then(
            (el) => (el.type === ForbiddenPage ? 'forbidden' : 'open'),
            (e: { status?: number; message: string }) => `${e.status ?? e.message}`,
        )));
}

/** Each handler's answer. A refusal names nobody and no amount, and nothing in the workspace changes. */
async function sweep(as: string, slug = team.slug, headers?: Record<string, string>): Promise<Record<string, string>> {
    const before = await rowsOf(slug);
    const got: Record<string, string> = {};
    for (const r of PAYROLL_ROUTES) {
        const a = await at(as, slug, r, headers);
        got[nameOf(r)] = said(a);
        if (a.status >= 400) expect([nameOf(r), told(a.text)]).toEqual([nameOf(r), []]);
    }
    expect(await rowsOf(slug)).toBe(before);
    return got;
}
const all = (answer: string, but: Readonly<Record<string, string>> = {}) =>
    Object.fromEntries(PAYROLL_ROUTES.map((r) => [nameOf(r), but[nameOf(r)] ?? answer]));
const reads = PAYROLL_ROUTES.filter((r) => r.method === 'GET');
const writes = PAYROLL_ROUTES.filter((r) => r.method !== 'GET');

async function expectShut(slug: string, as: string) {
    expect(await sweep(as, slug)).toEqual(all('404 MODULE_NOT_GRANTED'));
    expect(await pagesFor(as, slug)).toEqual(['404', '404', '404']);
    expect(await modulePageRefusalTarget('ERP', slug, as)).not.toBeNull();
}
/** Every read answers. Writing is judged by the ledgers' own suites; here one harmless write gets past the gate. */
async function expectOpen(as = boss) {
    for (const r of reads) expect([nameOf(r), said(await at(as, team.slug, r))]).toEqual([nameOf(r), '200']);
    expect(said(await ask(as, team.slug, 'POST runs/[runId]/submit', { ids, body: { expectedVersion: 999 } }))).toMatch(/^409 /);
    expect(await pagesFor(as, team.slug)).toEqual(['open', 'open', 'open']);
    expect(await modulePageRefusalTarget('ERP', team.slug, as)).toBeNull();
}

let loaded: string[] = [];
beforeAll(async () => {
    await loadReviewHandlers();
    loaded = await loadPayrollHandlers();
    team = new PayrollTeam(prisma, await openPayrollShop(prisma, 'payaccess'));
    off = await openHrWorkspace(prisma, 'payaccess-off', { erpOff: true });
    solo = await openHrWorkspace(prisma, 'payaccess-solo');
    foreign = await openHrWorkspace(prisma, 'payaccess-other');
    boss = await team.shop.ws.addMember('boss', Role.OWNER, [...EVERY]);
    offBoss = await off.addMember('boss', Role.OWNER, [...EVERY]);
    foreignBoss = await foreign.addMember('boss', Role.OWNER, [...EVERY]);
    worker = await team.shop.ws.addMember('worker', Role.READER);
    quilla = await team.shop.person('Quilla Gate', { accountUserId: boss });
    bruno = await team.shop.person('Bruno Gate', { accountUserId: worker });
    celia = await team.shop.person('Celia Gate');
    await team.salary(celia, '2500.00');
    const component = await done<{ id: string }>(ask(team.preparer, team.slug, 'POST employments/[employmentId]/components', {
        ids: { employmentId: celia.id },
        body: { componentKind: 'BONUS', label: 'Synthetic', amount: '10.00', fromPeriod: '2026-09', toPeriod: '2026-09', sourceReference: 'SYN', commandId: randomUUID() },
    }));
    for (const period of [JULY, AUGUST]) {
        await team.shop.work([quilla, bruno, celia], period);
        await team.approveMonth(period);
    }
    const july = await team.pay(JULY);
    // August is worked out and waits for nobody to have approved it.
    augustRun = await done<RunReceipt>(team.prepare(AUGUST));
    const mine = { where: { tenantId: team.slug } };
    ids = {
        profileId: (await prisma.erpPayrollEmployerProfile.findFirstOrThrow(mine)).id, employmentId: bruno.id, componentId: component.id, runId: july.runId,
        payslipId: (await prisma.erpPayslip.findFirstOrThrow({ where: { runId: july.runId, employmentId: quilla.id } })).id,
        instructionId: (await prisma.erpSalaryInstruction.findFirstOrThrow({ where: { runId: july.runId, employmentId: bruno.id } })).id,
    };
    brunoSlip = (await prisma.erpPayslip.findFirstOrThrow({ where: { runId: july.runId, employmentId: bruno.id } })).id;
});

afterAll(async () => {
    const slugs = [team.slug, off.tenantId, solo.tenantId, foreign.tenantId];
    const orgs = (await prisma.organization.findMany({ where: { slug: { in: slugs } }, select: { id: true } })).map((o) => o.id);
    await deleteOrgAuditRowsForOrganizations(prisma, orgs);
    for (const tenantId of [team.slug, solo.tenantId]) {
        const mine = { where: { tenantId } };
        await prisma.tenantApiKey.deleteMany(mine);
        await prisma.registeredAgent.deleteMany(mine);
        await prisma.aiSystem.deleteMany(mine);
        await prisma.tenantMembership.updateMany({ ...mine, data: { customRoleId: null } });
        await prisma.tenantCustomRole.deleteMany(mine);
        await prisma.taskReminder.deleteMany(mine);
    }
    await team.shop.close();
    const mine = { where: { tenantId: solo.tenantId } };
    await prisma.erpPayRun.deleteMany(mine);
    await prisma.erpSourceEvent.deleteMany(mine);
    await prisma.erpJournalLine.deleteMany(mine);
    await prisma.erpJournal.deleteMany(mine);
    await prisma.erpPayrollPostingMap.deleteMany(mine);
    await prisma.erpAccount.deleteMany(mine);
    for (const w of [off, solo, foreign]) await w.cleanup();
    await prisma.$disconnect();
});

it('asks every handler git lists, and every page', () => {
    expect(PAYROLL_ROUTES.map(nameOf).sort()).toEqual(loaded);
    expect(loaded.length).toBeGreaterThanOrEqual(31);
});

describe('the workspace gains and loses ERP', () => {
    it('never granted: refused, even to an owner holding every restricted key', async () => {
        await expectShut(off.tenantId, offBoss);
    });

    it('granted, withdrawn and granted again', async () => {
        await expectOpen();
        await setOrganizationModuleGrantAsPlatform({ organizationSlug: team.slug, module: 'ERP', granted: false });
        await expectShut(team.slug, boss);
        // The person whose payslip it is has lost it as well.
        expect(said(await ask(worker, team.slug, 'GET own-payslips/[payslipId]', { ids: { payslipId: brunoSlip } }))).toBe('404 MODULE_NOT_GRANTED');
        await setOrganizationModuleGrantAsPlatform({ organizationSlug: team.slug, module: 'ERP', granted: true });
        await expectOpen();
    });

    it('switched off by the workspace, and released to nobody', async () => {
        await prisma.tenantModuleOptOut.create({ data: { tenantId: team.slug, module: 'ERP' } });
        await expectShut(team.slug, boss);
        await prisma.tenantModuleOptOut.deleteMany({ where: { tenantId: team.slug } });
        const was = process.env.MODULE_PREVIEW_ERP_TENANTS;
        process.env.MODULE_PREVIEW_ERP_TENANTS = solo.tenantId;
        await expectShut(team.slug, boss);
        process.env.MODULE_PREVIEW_ERP_TENANTS = was;
        await expectOpen();
    });

    it('unpaid, paid, lapsed to reading only, and by the seat', async () => {
        mockBillingMode = 'SAAS';
        const org = await prisma.organization.findUniqueOrThrow({ where: { slug: team.slug } });
        const ctx: OrgContext = {
            requestId: randomUUID(), userId: boss, organizationId: org.id, orgSlug: org.slug, orgRole: 'ORG_OWNER', permissions: getOrgPermissions('ORG_OWNER'),
        };
        let minute = 0;
        const bill = async (kind: 'ACTIVATED' | 'SUSPENDED', seats?: number | null) => {
            const event = await recordModuleBillingEvent({
                organizationSlug: team.slug, provider: 'SANDBOX', providerEventId: `evt-${randomUUID()}`, offer: 'ERP', kind,
                occurredAt: new Date(Date.now() - 3_600_000 + (minute += 1) * 60_000), ...(seats === undefined ? {} : { seats }),
            });
            expect(event.outcome).toBe('APPLIED');
        };
        try {
            await expectShut(team.slug, boss);
            await bill('ACTIVATED', null);
            await expectOpen();

            await bill('SUSPENDED');
            expect(await sweep(boss)).toEqual({
                ...Object.fromEntries(reads.map((r) => [nameOf(r), '200'])), ...Object.fromEntries(writes.map((r) => [nameOf(r), '403 MODULE_READ_ONLY'])),
            });
            expect(await pagesFor(boss, team.slug)).toEqual(['open', 'open', 'open']);

            await bill('ACTIVATED', 1);
            expect(await sweep(boss)).toEqual(all('403 MODULE_SEAT_REQUIRED'));
            expect((await pagesFor(boss, team.slug)).filter((x) => x === 'open')).toEqual([]);
            await assignModuleSeat(ctx, { module: 'ERP', userId: boss });
            await expectOpen();
            // The seat is one person's: the approver has none.
            expect(await sweep(team.approver)).toEqual(all('403 MODULE_SEAT_REQUIRED'));
            const seat = await prisma.organizationModuleSeat.findFirstOrThrow({ where: { organizationId: org.id, userId: boss, state: 'CLAIMED' } });
            await releaseModuleSeat(ctx, { seatId: seat.id });
            expect(await sweep(boss)).toEqual(all('403 MODULE_SEAT_REQUIRED'));
        } finally {
            mockBillingMode = 'SELFHOSTED';
            const mine = { where: { organizationId: org.id } };
            await prisma.organizationModuleSeat.deleteMany(mine);
            await prisma.moduleBillingEvent.deleteMany(mine);
            await prisma.organizationModuleSubscription.deleteMany(mine);
        }
        await expectOpen();
    });
});

describe('each key by itself', () => {
    const KEYS: readonly PayrollRouteKey[] = ['erp_hr.view', 'erp_hr.payroll_prepare', 'erp_hr.payroll_approve', 'erp_hr.team_view', 'erp_accounting.view', 'erp_accounting.accounting_manage'];
    const denials = () => prisma.auditLog.count({ where: { tenantId: team.slug, action: 'AUTHZ_DENIED' } });

    it.each(KEYS)('without %s, every handler that asks it is refused and recorded, and the others are not', async (missing) => {
        const full = getPermissionsForRole('READER');
        const own = getPermissionsForRole('OWNER');
        const held: Record<string, Record<string, boolean>> = { erp_hr: { ...own.erp_hr }, erp_accounting: { ...own.erp_accounting } };
        const [domain, action] = missing.split('.');
        held[domain][action] = false;
        const person = await team.shop.ws.addMember(`no-${action}`, Role.READER, [...EVERY]);
        const role = await prisma.tenantCustomRole.create({ data: { tenantId: team.slug, name: `Without ${missing}`, baseRole: Role.READER, permissionsJson: { ...full, ...held } } });
        await prisma.tenantMembership.updateMany({ where: { tenantId: team.slug, userId: person }, data: { customRoleId: role.id } });

        const wrong: string[] = [];
        for (const r of PAYROLL_ROUTES) {
            const before = await denials();
            // Made-up record ids, so whoever is let in finds nothing and changes nothing.
            const a = await ask(person, team.slug, nameOf(r));
            const recorded = (await denials()) - before;
            const refused = r.keys.every((k) => k === missing) || ALSO_ASKS[nameOf(r)] === missing;
            // Looking at a payroll person's own record takes the account link, and nobody here has one.
            if (refused ? a.status !== 403 || recorded !== 1 : a.status === 403 || recorded !== 0) wrong.push(`${nameOf(r)}: ${said(a)} (${recorded} recorded)`);
        }
        expect(wrong).toEqual([]);
        const [payroll, run, mine] = await pagesFor(person, team.slug);
        expect([payroll, run, mine]).toEqual([
            missing === 'erp_hr.view' ? 'forbidden' : 'open', missing === 'erp_hr.view' ? 'forbidden' : 'open', missing === 'erp_hr.team_view' ? 'forbidden' : 'open',
        ]);
    });

    it('withdrawn between two requests of one session: bank, payroll, the role, the membership', async () => {
        const held = { where: { tenantId: team.slug, userId: boss } };
        const get = async (name: string) => said(await at(boss, team.slug, PAYROLL_ROUTES.filter((r) => nameOf(r) === name)[0]));
        try {
            expect(await get('GET runs/[runId]/instructions')).toBe('200');
            await prisma.tenantMembership.updateMany({ ...held, data: { restrictedAccess: ['erp.payroll_view'] } });
            expect([await get('GET runs/[runId]/instructions'), await get('GET runs/[runId]')]).toEqual(['403 ERP_BANK_VIEW_REQUIRED', '200']);
            await prisma.tenantMembership.updateMany({ ...held, data: { restrictedAccess: ['erp.bank_view'] } });
            expect(await sweep(boss)).toEqual(all('403 ERP_PAYROLL_VIEW_REQUIRED', { 'GET own-payslips': '200', 'GET own-payslips/[payslipId]': '200', 'GET totals': '200' }));
            expect(await pagesFor(boss, team.slug)).toEqual(['forbidden', 'forbidden', 'open']);
            // The pay key without the role's own: the restricted key opens nothing alone.
            await prisma.tenantMembership.updateMany({ ...held, data: { role: Role.READER, restrictedAccess: [...EVERY] } });
            expect(await sweep(boss)).toEqual(all('403', { 'GET own-payslips': '200', 'GET own-payslips/[payslipId]': '200', 'GET totals': '200' }));
            await prisma.tenantMembership.updateMany({ ...held, data: { status: 'DEACTIVATED' } });
            expect(await sweep(boss)).toEqual(all('403'));
            expect((await pagesFor(boss, team.slug)).filter((x) => x === 'open' || x === 'forbidden')).toEqual([]);
        } finally {
            await prisma.tenantMembership.updateMany({ ...held, data: { role: Role.OWNER, status: 'ACTIVE', restrictedAccess: [...EVERY] } });
        }
        await expectOpen();
    });

    it('nobody without the pay key is refused with more than the refusal, whatever their role', async () => {
        for (const role of [Role.OWNER, Role.ADMIN, Role.EDITOR, Role.READER, Role.AUDITOR, Role.AI_ADMIN]) {
            const got = await sweep(await team.shop.ws.addMember(`plain-${role}`, role));
            const open = Object.entries(got).filter(([, a]) => !a.startsWith('403')).map(([n]) => n);
            expect([role, open.filter((n) => !OWN.includes(n) && n !== 'GET totals')]).toEqual([role, []]);
        }
    });
});

describe('callers that are not a person of this workspace', () => {
    const mint = async (agentId: string | null) => {
        const k = generateApiKey();
        await prisma.tenantApiKey.create({
            data: { tenantId: team.slug, name: `k-${randomUUID().slice(0, 6)}`, keyPrefix: k.keyPrefix, keyHash: k.keyHash, scopes: ['*'], createdById: boss, agentId },
        });
        return { authorization: `Bearer ${k.plaintext}` };
    };
    // Three people are paid in July, so its totals name nobody and are the books' to read.
    const KEY_ANSWER = all('403 ERP_PERSON_REQUIRED', { 'GET totals': '200' });

    it('an API key made by somebody who holds everything', async () => {
        const got = await sweep('', team.slug, await mint(null));
        expect(got).toEqual(KEY_ANSWER);
    });

    it('an API key bound to a live agent, and to a suspended one', async () => {
        for (const [status, answer] of [['ACTIVE', KEY_ANSWER], ['SUSPENDED', all('403')]] as const) {
            const system = await prisma.aiSystem.create({ data: { tenantId: team.slug, name: `Payroll ${status}`, riskTier: 'MINIMAL', createdByUserId: boss } });
            const agent = await prisma.registeredAgent.create({
                data: {
                    tenantId: team.slug, aiSystemId: system.id, name: `Payroll ${status}`, autonomyLevel: 1, dataAccessScope: 'READ_TENANT_DATA',
                    reversibility: 'REVERSIBLE', provenance: 'FIRST_PARTY', status, ownerUserId: boss,
                },
            });
            const got = await sweep('', team.slug, await mint(agent.id));
            expect([status, Object.fromEntries(Object.entries(got).map(([n, a]) => [n, status === 'ACTIVE' ? a : a.slice(0, 3)]))]).toEqual([status, answer]);
        }
    });

    it('a run of an agent and a job, in the name of somebody who holds everything', async () => {
        const ctx = await team.shop.ws.ctxOf(boss);
        const agent = { ...ctx, agentId: 'agent-synthetic' } as RequestContext;
        const job = { ...ctx, actorType: 'JOB' } as RequestContext;
        for (const as of [agent, job]) {
            expect(await reasonOf(getErpPayRun(as, ids.runId))).toBe('ERP_PERSON_REQUIRED');
            expect(await reasonOf(listMyPayslips(as))).toBe('ERP_PERSON_REQUIRED');
            expect(await reasonOf(getMyPayslip(as, ids.payslipId))).toBe('ERP_PERSON_REQUIRED');
        }
    });

    it('an owner of another workspace: not here, and nothing of this one there', async () => {
        expect(await sweep(foreignBoss)).toEqual(all('403'));
        const before = await rowsOf(team.slug);
        // The rules ship with the product, so their hash is told before the employer is looked for: send the true one.
        const rules = await done<{ rulesets: { rules: { code: string }; rulesetHash: string }[] }>(ask(boss, team.slug, 'GET rules', { query: { bookId: team.bookId } }));
        const [shipped] = rules.rulesets;
        const review = { bookId: team.bookId, rulesetCode: shipped.rules.code, rulesetHash: shipped.rulesetHash, verdict: 'APPROVED', evidenceReference: 'SYN' };
        for (const r of PAYROLL_ROUTES) {
            const a = nameOf(r) === 'POST rules'
                ? await ask(foreignBoss, foreign.tenantId, nameOf(r), { body: review })
                : await at(foreignBoss, foreign.tenantId, r);
            const emptyList = ['GET books', 'GET runs'].includes(nameOf(r)) && a.status === 200;
            if (!emptyList) expect([nameOf(r), a.status]).toEqual([nameOf(r), 404]);
            expect([nameOf(r), told(a.text), a.text.includes(team.bookId), a.text.includes(ids.runId)]).toEqual([nameOf(r), [], false, false]);
        }
        expect(await rowsOf(team.slug)).toBe(before);
    });
});

describe('one\'s own payslips', () => {
    const list = async (as: string) => {
        const a = await ask(as, team.slug, 'GET own-payslips');
        return a.status === 200 ? (JSON.parse(a.text) as { id: string; periodCode: string }[]).map((s) => s.periodCode) : said(a);
    };
    const open = async (as: string, payslipId: string) => ask(as, team.slug, 'GET own-payslips/[payslipId]', { ids: { payslipId } });
    const augustSlip = async (person: PaidPerson) => (await prisma.erpPayslip.findFirstOrThrow({ where: { runId: augustRun.id, employmentId: person.id } })).id;

    it('are the approved ones: July, and August only once somebody approved it', async () => {
        expect(await list(worker)).toEqual([JULY]);
        const waiting = await augustSlip(bruno);
        expect(said(await open(worker, waiting))).toBe('404 ERP_PAYSLIP_NOT_FOUND');
        const submitted = await done<RunReceipt>(ask(team.preparer, team.slug, 'POST runs/[runId]/submit', { ids: { runId: augustRun.id }, body: { expectedVersion: augustRun.version } }));
        expect([await list(worker), said(await open(worker, waiting))]).toEqual([[JULY], '404 ERP_PAYSLIP_NOT_FOUND']);
        await done(ask(team.approver, team.slug, 'POST runs/[runId]/approve', {
            ids: { runId: augustRun.id }, body: { expectedVersion: submitted.version, resultsHash: submitted.resultsHash, acknowledgeSmallGroup: false, acknowledgeIsolated: false },
        }));
        expect((await list(worker) as string[]).slice().sort()).toEqual([JULY, AUGUST]);
        expect((await open(worker, waiting)).text).toContain('143556');
    });

    it('and never another person\'s, by id, for a reader or for an owner who holds everything', async () => {
        const celias = (await prisma.erpPayslip.findFirstOrThrow({ where: { runId: ids.runId, employmentId: celia.id } })).id;
        for (const [as, other] of [[worker, ids.payslipId], [worker, celias], [boss, brunoSlip], [boss, celias]]) {
            const a = await open(as, other);
            expect(said(a)).toBe('404 ERP_PAYSLIP_NOT_FOUND');
            expect(told(a.text)).toEqual([]);
        }
        // An own payslip carries no account number, and nothing of how the run was approved.
        const own = (await open(worker, brunoSlip)).text;
        for (const word of ['BG80', 'iban', 'resultsHash', 'approvedBy', 'personalIdentifier', 'Celia', 'Quilla']) expect([word, own.includes(word)]).toEqual([word, false]);
    });

    it('stop when the account is no longer the person\'s, and do not follow it to somebody else\'s', async () => {
        const next = await team.shop.ws.addMember('next', Role.READER);
        const move = async (accountUserId: string | null) => {
            const { version } = await prisma.erpEmployment.findUniqueOrThrow({ where: { id: bruno.id } });
            await prisma.erpEmployment.update({ where: { id: bruno.id }, data: { accountUserId, version: version + 1 } });
        };
        await move(null);
        expect([await list(worker), said(await open(worker, brunoSlip))]).toEqual(['404 ERP_HR_NO_LINKED_EMPLOYMENT', '404 ERP_HR_NO_LINKED_EMPLOYMENT']);
        await move(worker);
        expect(await list(worker)).toHaveLength(2);
        expect(await list(next)).toBe('404 ERP_HR_NO_LINKED_EMPLOYMENT');
    });

    it('nobody changes what they are paid themselves', async () => {
        const a = await ask(boss, team.slug, 'POST employments/[employmentId]/components', {
            ids: { employmentId: quilla.id },
            body: { componentKind: 'BONUS', label: 'For me', amount: '500.00', fromPeriod: '2026-09', toPeriod: '2026-09', sourceReference: 'SYN', commandId: randomUUID() },
        });
        const t = await ask(boss, team.slug, 'POST employments/[employmentId]/terms', {
            ids: { employmentId: quilla.id },
            body: { effectiveFrom: '2026-09', workerKind: 'STANDARD', labourCategory: 'III', pensionCohort: 'BORN_BEFORE_1960', sourceReference: 'SYN', expectedNumber: 1 },
        });
        expect([a.status, t.status]).toEqual([403, 403]);
        expect(await prisma.erpPayComponent.count({ where: { employmentId: quilla.id } })).toBe(0);
    });
});

describe('an organization that holds ERP alone', () => {
    type Handler = (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;

    it('takes a month from the set-up to the declarations\' figures over HTTP', async () => {
        const slug = solo.tenantId;
        await prisma.organization.update({ where: { slug }, data: { modulePolicy: 'EXPLICIT' } });
        const one = await solo.addMember('one', Role.OWNER, [...EVERY]);
        const two = await solo.addMember('two', Role.ADMIN, [...EVERY]);
        const paid = await solo.addMember('paid', Role.READER);
        for (const [handler, tail] of [
            [controlsRoute.GET, 'controls'], [risksRoute.GET, 'risks'], [auditsRoute.GET, 'audits'], [crmRoute.GET, 'crm/accounts'], [pmRoute.GET, 'pm/projects'],
        ] as const) {
            Object.assign(session, { userId: one, tenantId: slug });
            const res = await (handler as unknown as Handler)(new NextRequest(`http://localhost/api/t/${slug}/${tail}`), { params: Promise.resolve({ tenantSlug: slug }) });
            expect([tail, res.status]).toEqual([tail, 404]);
        }
        // The chart and the periods are the accounting phases' own; everything of payroll below goes over HTTP.
        const { bookId } = solo;
        const accounts: Record<string, string> = {};
        for (const role of PAYROLL_POSTING_ROLES) {
            const expense = role.endsWith('EXPENSE');
            accounts[role] = (await prisma.erpAccount.create({
                data: {
                    tenantId: slug, bookId, code: PAYROLL_CODES[role], label: role, nature: expense ? 'DEBIT' : 'CREDIT', kind: 'POSTING',
                    controlKind: expense ? 'NONE' : 'PAYROLL', effectiveFrom: asDate('2026-01-01'),
                },
            })).id;
        }
        const days = monthDays(JULY);
        await prisma.erpFiscalPeriod.create({ data: { tenantId: slug, bookId, periodCode: JULY, startsOn: asDate(days[0]), endsOn: asDate(days[30]), currency: 'EUR' } });

        const as = (who: string) => <T = Record<string, unknown>>(name: string, over: Parameters<typeof ask>[3] = {}) => done<T>(ask(who, slug, name, over));
        const [first, second] = [as(one), as(two)];
        await first('PUT posting-map', { body: { bookId, expectedMapNumber: 0, accounts } });
        const rules = await second<{ rulesets: { rules: { code: string }; rulesetHash: string }[] }>('GET rules', { query: { bookId } });
        const julyRules = rules.rulesets.filter((r) => r.rules.code === 'BG-2026-01')[0];
        await second('POST rules', { body: { bookId, rulesetCode: julyRules.rules.code, rulesetHash: julyRules.rulesetHash, verdict: 'APPROVED', evidenceReference: 'SYN-REVIEW' } });
        const profile = await first<{ id: string }>('POST profiles', {
            body: {
                bookId, effectiveFrom: JULY, economicActivityCode: '6920', workAccidentBp: 40, occupationFloors: { '2': '1200.00' }, overtimeBp: 5000, holidayBp: 10000,
                nightPerHourMilli: 100000, sourceReference: 'SYN-PROFILE', commandId: randomUUID(),
            },
        });
        const decide = { ids: { profileId: profile.id }, body: { expectedVersion: 1, decision: 'APPROVED' } };
        expect((await ask(one, slug, 'POST profiles/[profileId]/decision', decide)).status).toBe(403);
        await second('POST profiles/[profileId]/decision', decide);

        const people: string[] = [];
        for (const name of ['Solo One', 'Solo Two', 'Solo Three']) {
            const { id } = await solo.employ({ employeeId: await solo.addEmployee(name), startOn: '2026-07-01', accountUserId: people.length === 0 ? paid : null });
            await first('POST employments/[employmentId]/terms', {
                ids: { employmentId: id },
                body: { effectiveFrom: JULY, workerKind: 'STANDARD', labourCategory: 'III', pensionCohort: 'BORN_FROM_1960', sourceReference: 'SYN-TERMS', expectedNumber: 0 },
            });
            people.push(id);
        }
        const hr = async (who: string, name: string, params: Record<string, string>, over: Parameters<typeof askHr>[4]) => done<Record<string, unknown>>(askHr(who, slug, name, params, over));
        const shifts = async (shiftKind: 'PLANNED' | 'WORKED') =>
            (await prisma.erpShift.findMany({ where: { tenantId: slug, shiftKind, shiftStatus: 'RECORDED' }, select: { id: true } })).map((s) => s.id);
        for (const employmentId of people) await hr(one, 'POST shifts/plan', {}, { body: { employmentId, from: '2026-07-01', to: '2026-07-31', commandId: `cmd-${randomUUID()}` } });
        await hr(one, 'POST shifts/confirmations', {}, { body: { shiftIds: await shifts('PLANNED') } });
        await hr(two, 'POST shifts/approvals', {}, { body: { shiftIds: await shifts('WORKED') } });
        const month = await hr(two, 'GET months/[period]', { period: JULY }, { query: { bookId } });
        await hr(two, 'POST months/[period]/approval', { period: JULY }, { body: { bookId, expectedRevision: month.revision, contentHash: month.contentHash } });

        const run = await first<RunReceipt>('POST runs', { body: { bookId, periodCode: JULY, paymentOn: '2026-07-31', withholdingOn: '2026-07-31', commandId: `cmd-${randomUUID()}` } });
        const here = { ids: { runId: run.id } };
        const submitted = await first<RunReceipt>('POST runs/[runId]/submit', { ...here, body: { expectedVersion: run.version } });
        await second('POST runs/[runId]/approve', { ...here, body: { expectedVersion: submitted.version, resultsHash: submitted.resultsHash } });
        const posted = await first<{ journalId: string }>('POST runs/[runId]/posting', here);
        expect(await prisma.erpJournal.count({ where: { tenantId: slug, id: posted.journalId } })).toBe(1);

        // Three whole months of 1,850.00: 1,435.56 to each, and 7,400.00 less their deductions in all (worked out in erp-payroll-review.test.ts).
        const mine = await done<{ id: string }[]>(ask(paid, slug, 'GET own-payslips'));
        expect((await ask(paid, slug, 'GET own-payslips/[payslipId]', { ids: { payslipId: mine[0].id } })).text).toContain('143556');
        expect(await first('GET runs/[runId]/verification', here)).toMatchObject({ outcome: 'REPRODUCED' });
        const source = await first<{ d1: unknown[]; d6: { liability: string; amountMinor: number }[] }>('GET runs/[runId]/declaration-source', here);
        expect([source.d1.length, source.d6.filter((d) => d.liability === 'INCOME_TAX')[0].amountMinor]).toEqual([3, 3 * 15_951]);
        const totals = await done<{ runs: { withheld: string | null; liabilities: unknown }[] }>(ask(paid, slug, 'GET totals', { query: { bookId, periodCode: JULY } }));
        expect(totals.runs.map((r) => r.withheld)).toEqual([null]);
        // Bank details were never given, so nobody is instructed and each is named as missing.
        expect(await second('GET runs/[runId]/instructions', here)).toMatchObject({ instructions: [], missingBankDetails: expect.arrayContaining(people) });
        for (const p of await Promise.all([PayrollPage, PayRunPage, OwnPayslipsPage].map((c) => { Object.assign(session, { userId: one, tenantId: slug }); return page(c, { tenantSlug: slug, runId: run.id }); }))) {
            expect(p.type).not.toBe(ForbiddenPage);
        }
        // Nothing of another product was made on the way.
        const mineToo = { where: { tenantId: slug } };
        expect(await Promise.all([prisma.control.count(mineToo), prisma.risk.count(mineToo), prisma.audit.count(mineToo), prisma.crmAccount.count(mineToo)])).toEqual([0, 0, 0, 0]);
    });
});
