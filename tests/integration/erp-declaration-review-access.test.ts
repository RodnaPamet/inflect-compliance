/**
 * WHO REACHES THE FILINGS, AND WHEN IT STOPS (Inflect Business P24.H). Every
 * route handler of the declarations, the НОИ papers, their attempts and their
 * payments, asked by real sessions about real records:
 *
 *   - ERP alone, never granted, withdrawn, switched off, unpaid and read only:
 *     the next request is judged by what is true then, and writes nothing.
 *   - Each key taken away on its own, and taken away between two requests.
 *   - An API key with every scope, one bound to an agent, an agent's run, a
 *     job, and an owner of another workspace.
 *   - One's own record, whatever keys one holds.
 */
import { randomUUID } from 'crypto';
import { Role, type PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { payrollBrakes } from '../helpers/erp-declaration-brakes';
import { openHrWorkspace, type HrWorkspace } from '../helpers/erp-hr-fixtures';
import { session } from '../helpers/erp-hr-routes';
import { reasonOf } from '../helpers/erp-payroll-fixtures';
import { askFiling, FILING_ROUTES, filingRoute, filingRouteName, listedHandlers, loadFilingHandlers, type FilingIds, type FilingKey, type FilingRoute } from '../helpers/erp-declaration-routes';
import { openFilingWorld, type FilingWorld } from '../helpers/erp-declaration-world';
import type { RequestContext } from '@/app-layer/types';
import { readBenefitDocument } from '@/app-layer/usecases/erp/hr/benefits/documents';
import { readNoiCertificateContent } from '@/app-layer/usecases/erp/hr/benefits/certificates';
import { handOffAttempts } from '@/app-layer/usecases/erp/hr/declarations/attempts';
import { readProtocol } from '@/app-layer/usecases/erp/hr/declarations/outcomes';
import { readDeclaration } from '@/app-layer/usecases/erp/hr/declarations/views';
import { readSalaryPayments } from '@/app-layer/usecases/erp/hr/payroll/instruction-payments';
import { recordModuleBillingEvent } from '@/app-layer/usecases/module-subscriptions';
import { setOrganizationModuleGrantAsPlatform } from '@/app-layer/usecases/org-module-grants';
import { generateApiKey } from '@/lib/auth/api-key-auth';
import { getPermissionsForRole } from '@/lib/permissions';

jest.mock('@/lib/auth', () => ({
    __esModule: true,
    ...jest.requireActual('@/lib/auth'),
    getSessionOrThrow: async () => ({ ...session, email: '', role: 'READER' }),
}));
jest.mock('next-intl/server', () => ({ getTranslations: async () => (key: string) => key, getLocale: async () => 'en' }));
let mockBillingMode: 'SAAS' | 'SELFHOSTED' = 'SELFHOSTED';
jest.mock('@/lib/billing/billing-mode', () => ({ getBillingMode: () => mockBillingMode }));
jest.mock('@/lib/erp/declarations/brakes', () => require('../helpers/erp-declaration-brakes').mockedBrakes());

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);
const EVERY = ['erp.payroll_view', 'erp.bank_view', 'erp.treasury_view', 'erp.medical_view'] as const;
const RESTRICTED = EVERY as readonly FilingKey[];

let world: FilingWorld;
let off: HrWorkspace;
let foreign: HrWorkspace;
/** Holds every key and is the signer НОИ knows; nobody's record is theirs. */
let boss = '';
let offBoss = '';
let foreignBoss = '';
let loaded: string[] = [];

const nameOf = filingRouteName;
const at = (as: string, slug: string, r: FilingRoute, headers?: Record<string, string>, ids: FilingIds = world.ids) => askFiling(as, slug, r, ids, { headers, ...(as === '' ? { body: r.body?.(ids, boss) } : {}) });

/** Every row the filings keep, with the latest change in each. */
async function rowsOf(tenantId: string): Promise<string> {
    const q = { where: { tenantId }, select: { id: true, version: true }, orderBy: { id: 'asc' as const } };
    const n = { where: { tenantId } };
    return JSON.stringify(await Promise.all([
        prisma.erpDeclaration.findMany(q), prisma.erpDeclarationAttempt.findMany(q), prisma.erpDeclarationDispute.findMany(q), prisma.erpInsuredPersonDetail.findMany(q),
        prisma.erpDeclarationEmployerDetail.findMany(q), prisma.erpSickDocument.findMany(q), prisma.erpNoiCertificate.findMany(q), prisma.erpNoiMandate.findMany(q),
        prisma.erpPaymentObligation.findMany(q), prisma.erpDeclarationProtocol.count(n), prisma.erpDeclarationAttemptEvent.count(n), prisma.erpDeclarationRecord.count(n), prisma.erpJournal.count(n),
        prisma.task.count(n), prisma.notification.count(n),
    ]));
}
/** A stale page is answered with the record as it stands, to somebody who may read it. Every other refusal says nothing that was planted. */
const told = (a: { status: number; said: string; text: string }) =>
    (a.status < 400 || a.said === '409 ERP_STALE_VERSION' ? [] : world.planted.filter((word) => a.text.includes(word)));
/** Each handler's answer. Nothing in the workspace changes. */
async function sweep(as: string, slug = world.slug, headers?: Record<string, string>): Promise<Record<string, string>> {
    const before = await rowsOf(slug);
    const got: Record<string, string> = {};
    const leaks: string[] = [];
    for (const r of FILING_ROUTES) {
        const a = await at(as, slug, r, headers);
        got[nameOf(r)] = a.said;
        leaks.push(...told(a).map((word) => `${nameOf(r)}: ${word}`));
    }
    expect(leaks).toEqual([]);
    expect(await rowsOf(slug)).toBe(before);
    return got;
}
const all = (answer: string) => Object.fromEntries(FILING_ROUTES.map((r) => [nameOf(r), answer]));
const reads = FILING_ROUTES.filter((r) => r.method === 'GET');
/** What an owner holding every key hears: a read answers, and each write is refused for what it says. */
const FILES = { 'GET declarations/[declarationId]/file': '409 ERP_DECLARATION_LAYOUT_NOT_PINNED', 'GET benefits/certificates/[certificateId]/file': '409 ERP_BENEFIT_LAYOUT_NOT_PINNED' };
/** Asking for payments that are already there changes nothing, and nobody confirms a power of attorney they recorded. */
const KNOWN = ['POST declarations/[declarationId]/payments 200', 'POST payroll/runs/[runId]/payments 200', 'POST benefits/mandates/[mandateId]/activation 403 ERP_BENEFIT_SAME_PERSON'];
async function expectOpen() {
    const got = await sweep(boss);
    expect(Object.fromEntries(reads.map((r) => [nameOf(r), got[nameOf(r)]]))).toEqual({ ...Object.fromEntries(reads.map((r) => [nameOf(r), '200'])), ...FILES });
    const shut = Object.entries(got).filter(([n, a]) => !n.startsWith('GET') && !/^40(0|4 ERP_|9)/.test(a) && a !== '404' && !KNOWN.includes(`${n} ${a}`));
    expect(shut).toEqual([]);
}
/** Nothing about the records here depends on whose keys these are. */
const member = async (label: string, role: Role, keys: readonly (typeof EVERY)[number][]) => {
    const id = await world.s.w.shop.ws.addMember(label, role);
    await prisma.tenantMembership.updateMany({ where: { tenantId: world.slug, userId: id }, data: { restrictedAccess: [...keys] } });
    return id;
};

beforeAll(async () => {
    loaded = await loadFilingHandlers();
    world = await openFilingWorld(prisma, 'filingaccess', 311, async (s) => {
        boss = await s.w.shop.ws.addMember('boss', Role.OWNER);
        await prisma.tenantMembership.updateMany({ where: { tenantId: s.w.tenantId, userId: boss }, data: { restrictedAccess: [...EVERY] } });
        return boss;
    });
    off = await openHrWorkspace(prisma, 'filingaccess-off', { erpOff: true });
    foreign = await openHrWorkspace(prisma, 'filingaccess-other');
    offBoss = await off.addMember('boss', Role.OWNER, ['erp.payroll_view', 'erp.medical_view']);
    foreignBoss = await foreign.addMember('boss', Role.OWNER, ['erp.payroll_view', 'erp.medical_view']);
    await prisma.tenantMembership.updateMany({ where: { userId: { in: [offBoss, foreignBoss] } }, data: { restrictedAccess: [...EVERY] } });
});
afterAll(async () => {
    const slugs = [world.slug, off.tenantId, foreign.tenantId];
    const orgs = (await prisma.organization.findMany({ where: { slug: { in: slugs } }, select: { id: true } })).map((o) => o.id);
    await deleteOrgAuditRowsForOrganizations(prisma, orgs);
    const mine = { where: { tenantId: world.slug } };
    await prisma.tenantApiKey.deleteMany(mine);
    await prisma.registeredAgent.deleteMany(mine);
    await prisma.aiSystem.deleteMany(mine);
    await prisma.tenantMembership.updateMany({ ...mine, data: { customRoleId: null } });
    await prisma.tenantCustomRole.deleteMany(mine);
    await prisma.taskReminder.deleteMany(mine);
    await world.close();
    await off.cleanup();
    await foreign.cleanup();
    await prisma.$disconnect();
});
afterEach(() => { Object.assign(payrollBrakes, { dispatch: true, prepare: true, payments: true }); });

it('asks every handler git lists', () => {
    expect(listedHandlers()).toEqual(loaded);
    expect(loaded.length).toBeGreaterThanOrEqual(48);
});

describe('the workspace gains and loses ERP', () => {
    const expectShut = async (as: string, slug: string) => expect(await sweep(as, slug)).toEqual(all('404 MODULE_NOT_GRANTED'));

    it('is not there for an owner holding every key where ERP was never granted', async () => {
        await expectShut(offBoss, off.tenantId);
    });

    it('answers where ERP is the only module, and stops when it is withdrawn or switched off', async () => {
        await prisma.organization.update({ where: { slug: world.slug }, data: { modulePolicy: 'EXPLICIT' } });
        await expectOpen();
        await setOrganizationModuleGrantAsPlatform({ organizationSlug: world.slug, module: 'ERP', granted: false });
        await expectShut(boss, world.slug);
        await setOrganizationModuleGrantAsPlatform({ organizationSlug: world.slug, module: 'ERP', granted: true });
        await prisma.tenantModuleOptOut.create({ data: { tenantId: world.slug, module: 'ERP' } });
        await expectShut(boss, world.slug);
        await prisma.tenantModuleOptOut.deleteMany({ where: { tenantId: world.slug } });
        await expectOpen();
    });

    it('reads and writes nothing once its term lapsed to reading only', async () => {
        const org = await prisma.organization.findUniqueOrThrow({ where: { slug: world.slug } });
        const bill = (kind: 'ACTIVATED' | 'SUSPENDED', minutes: number) => recordModuleBillingEvent({
            organizationSlug: world.slug, provider: 'SANDBOX', providerEventId: `evt-${randomUUID()}`, offer: 'ERP', kind, occurredAt: new Date(Date.now() - minutes * 60_000), seats: null,
        });
        mockBillingMode = 'SAAS';
        try {
            await expectShut(boss, world.slug);
            expect((await bill('ACTIVATED', 50)).outcome).toBe('APPLIED');
            await expectOpen();
            expect((await bill('SUSPENDED', 40)).outcome).toBe('APPLIED');
            const got = await sweep(boss);
            expect(Object.entries(got).filter(([n, a]) => !n.startsWith('GET') && a !== '403 MODULE_READ_ONLY')).toEqual([]);
            // Choosing who files, and reading an attempt's papers, take the key of whoever may file, and a workspace that may not write has none.
            const refused = Object.entries(got).filter(([n, a]) => n.startsWith('GET') && a !== '200' && !(n in FILES)).map(([n, a]) => `${n}: ${a}`);
            expect(refused).toEqual([
                'GET declarations/choices: 403',
                'GET filing-attempts/[attemptId]/protocols/[protocolId]: 403 ERP_HR_PAYROLL_PREPARE_REQUIRED',
                'GET filing-attempts/[attemptId]/protocols/[protocolId] (НОИ): 403 ERP_HR_MANAGE_REQUIRED',
                'GET benefits/certificates/[certificateId]/attempts: 403',
            ]);
        } finally {
            mockBillingMode = 'SELFHOSTED';
            const mine = { where: { organizationId: org.id } };
            await prisma.moduleBillingEvent.deleteMany(mine);
            await prisma.organizationModuleSubscription.deleteMany(mine);
        }
        await expectOpen();
    });
});

describe('each key by itself', () => {
    const KEYS: readonly FilingKey[] = [
        'erp_hr.view', 'erp_hr.manage', 'erp_hr.approve', 'erp_hr.payroll_prepare', 'erp_hr.payroll_approve', 'erp_accounting.view', 'erp_accounting.accounting_manage',
        'erp.payroll_view', 'erp.medical_view', 'erp.bank_view', 'erp.treasury_view',
    ];
    const denials = () => prisma.auditLog.count({ where: { tenantId: world.slug, action: 'AUTHZ_DENIED' } });

    it.each(KEYS)('without %s, every handler that asks it is refused and recorded once, and the others are not', async (missing) => {
        const own = getPermissionsForRole('OWNER');
        const held: Record<string, Record<string, boolean>> = { erp_hr: { ...own.erp_hr }, erp_accounting: { ...own.erp_accounting } };
        const [domain, action] = missing.split('.');
        if (!RESTRICTED.includes(missing)) held[domain][action] = false;
        const person = await member(`no-${domain}-${action}`, Role.READER, EVERY.filter((k) => k !== missing));
        const role = await prisma.tenantCustomRole.create({ data: { tenantId: world.slug, name: `Without ${missing}`, baseRole: Role.READER, permissionsJson: { ...getPermissionsForRole('READER'), ...held } } });
        await prisma.tenantMembership.updateMany({ where: { tenantId: world.slug, userId: person }, data: { customRoleId: role.id } });

        const wrong: string[] = [];
        for (const r of FILING_ROUTES) {
            const before = await denials();
            const a = await at(person, world.slug, r);
            const recorded = (await denials()) - before;
            const refused = r.keys.includes(missing);
            // The content of a certificate is the named signer's alone, whatever keys somebody holds.
            const signers = r.path.startsWith('benefits/certificates/[certificateId]/') && ['content', 'control-sheet', 'file'].some((x) => r.path.endsWith(x));
            if (refused ? a.status !== 403 || recorded !== 1 : !signers && (a.status === 403 || recorded !== 0)) wrong.push(`${nameOf(r)}: ${a.said} (${recorded} recorded)`);
            wrong.push(...told(a).map((word) => `${nameOf(r)} says ${word}`));
        }
        expect(wrong).toEqual([]);
    });

    it('taken away between two requests of one session: each key, the role, the membership', async () => {
        const held = { where: { tenantId: world.slug, userId: boss } };
        const said = async (name: string) => (await at(boss, world.slug, filingRoute(name))).said;
        const [declaration, content, payments, note] = [
            'GET declarations/[declarationId]', 'GET benefits/certificates/[certificateId]/content', 'GET payroll/runs/[runId]/payments', 'GET benefits/documents/[documentId]',
        ];
        const four = async () => [await said(declaration), await said(content), await said(payments), await said(note)];
        try {
            expect(await four()).toEqual(['200', '200', '200', '200']);
            await prisma.tenantMembership.updateMany({ ...held, data: { restrictedAccess: ['erp.medical_view'] } });
            expect(await four()).toEqual(['403 ERP_PAYROLL_VIEW_REQUIRED', '200', '403 ERP_PAYROLL_VIEW_REQUIRED', '200']);
            await prisma.tenantMembership.updateMany({ ...held, data: { restrictedAccess: ['erp.payroll_view'] } });
            expect(await four()).toEqual(['200', '403 ERP_MEDICAL_VIEW_REQUIRED', '403 ERP_TREASURY_VIEW_REQUIRED', '403 ERP_MEDICAL_VIEW_REQUIRED']);
            await prisma.tenantMembership.updateMany({ ...held, data: { role: Role.READER, restrictedAccess: [...EVERY] } });
            expect(Object.entries(await sweep(boss)).filter(([, a]) => !a.startsWith('403'))).toEqual([]);
            await prisma.tenantMembership.updateMany({ ...held, data: { status: 'DEACTIVATED' } });
            // An id that spells a planted amount, as a random one once did: the refusal repeats it, and it is nobody's data.
            expect(await sweep(boss, world.slug, { 'x-request-id': 'db25271e-5126-4acb-b0ba-c51fd143556e' })).toEqual(all('403'));
        } finally {
            await prisma.tenantMembership.updateMany({ ...held, data: { role: Role.OWNER, status: 'ACTIVE', restrictedAccess: [...EVERY] } });
        }
        await expectOpen();
    });

    it('opens nothing to any role that holds no restricted key', async () => {
        for (const role of [Role.OWNER, Role.ADMIN, Role.EDITOR, Role.READER, Role.AUDITOR, Role.AI_ADMIN]) {
            const got = await sweep(await member(`plain-${role}`, role, []));
            expect([role, Object.entries(got).filter(([, a]) => !a.startsWith('403'))]).toEqual([role, []]);
        }
    });
});

describe('callers that are not a person of this workspace', () => {
    const mint = async (agentId: string | null) => {
        const k = generateApiKey();
        await prisma.tenantApiKey.create({
            data: { tenantId: world.slug, name: `k-${randomUUID().slice(0, 6)}`, keyPrefix: k.keyPrefix, keyHash: k.keyHash, scopes: ['*'], createdById: boss, agentId },
        });
        return { authorization: `Bearer ${k.plaintext}` };
    };

    it('an API key with every scope, made by somebody who holds everything', async () => {
        expect(await sweep('', world.slug, await mint(null))).toEqual(all('403 ERP_PERSON_REQUIRED'));
    });

    it('an API key bound to a live agent, and to a suspended one', async () => {
        for (const status of ['ACTIVE', 'SUSPENDED'] as const) {
            const system = await prisma.aiSystem.create({ data: { tenantId: world.slug, name: `Filing ${status}`, riskTier: 'MINIMAL', createdByUserId: boss } });
            const agent = await prisma.registeredAgent.create({
                data: {
                    tenantId: world.slug, aiSystemId: system.id, name: `Filing ${status}`, autonomyLevel: 1, dataAccessScope: 'READ_TENANT_DATA',
                    reversibility: 'REVERSIBLE', provenance: 'FIRST_PARTY', status, ownerUserId: boss,
                },
            });
            const got = await sweep('', world.slug, await mint(agent.id));
            expect([status, Object.entries(got).filter(([, a]) => (status === 'ACTIVE' ? a !== '403 ERP_PERSON_REQUIRED' : !a.startsWith('403')))]).toEqual([status, []]);
        }
    });

    it('an agent\'s run and a job, in the name of somebody who holds everything', async () => {
        const ctx = await world.s.w.shop.ws.ctxOf(boss);
        const before = await rowsOf(world.slug);
        const { ids } = world;
        for (const as of [{ ...ctx, agentId: 'agent-synthetic' }, { ...ctx, actorType: 'JOB' }] as RequestContext[]) {
            for (const asked of [
                readDeclaration(as, ids.declarationId), readBenefitDocument(as, ids.documentId), readNoiCertificateContent(as, ids.certificateId), readSalaryPayments(as, ids.runId),
                readProtocol(as, ids.attemptId, ids.protocolId), readProtocol(as, ids.noiAttemptId, ids.noiProtocolId),
                handOffAttempts(as, { attempts: [{ attemptId: ids.attemptId, expectedVersion: 1 }], commandId: randomUUID() }),
            ]) expect(await reasonOf(asked)).toBe('ERP_PERSON_REQUIRED');
        }
        expect(await rowsOf(world.slug)).toBe(before);
    });

    it('an owner of another workspace: not here, and nothing of this one there', async () => {
        expect(await sweep(foreignBoss)).toEqual(all('403'));
        const [before, theirs] = [await rowsOf(world.slug), await rowsOf(foreign.tenantId)];
        const wrong: string[] = [];
        for (const r of FILING_ROUTES) {
            const a = await at(foreignBoss, foreign.tenantId, r);
            // A list without a book in it is their own, and it is empty.
            const empty = a.status === 200 && ['GET benefits/documents', 'GET benefits/certificates'].includes(nameOf(r)) && /"rows":\[\]/.test(a.text);
            // Said before any record is looked up, so it is the same for every id: the content is unusable, or no file is made at all yet.
            const blind = a.said === '400 ERP_FIELD_INVALID' || a.said === (FILES as Record<string, string>)[nameOf(r)];
            if (!empty && !blind && a.status !== 404) wrong.push(`${nameOf(r)}: ${a.said}`);
            for (const word of [...world.planted, world.ids.bookId, 'SYN-FILED']) if (a.text.includes(word)) wrong.push(`${nameOf(r)} says ${word}`);
        }
        expect(wrong).toEqual([]);
        expect([await rowsOf(world.slug), await rowsOf(foreign.tenantId)]).toEqual([before, theirs]);
    });
});

describe('one\'s own record', () => {
    it('is changed, decided and filed by somebody else, whatever keys its person holds', async () => {
        const { employmentId } = world.ids;
        const link = async (accountUserId: string | null) => {
            const { version } = await prisma.erpEmployment.findUniqueOrThrow({ where: { id: employmentId } });
            await prisma.erpEmployment.update({ where: { id: employmentId }, data: { accountUserId, version: version + 1 } });
        };
        await link(boss);
        try {
            const got = await sweep(boss);
            const own = FILING_ROUTES.filter((r) => r.method !== 'GET' && (/^benefits\/(documents|certificates|employments)/.test(r.path) || r.noi || r.path.startsWith('declarations/names')));
            expect(own.length).toBeGreaterThanOrEqual(15);
            expect(Object.fromEntries(own.map((r) => [nameOf(r), got[nameOf(r)]]))).toEqual(Object.fromEntries(own.map((r) => [nameOf(r), '403 ERP_HR_OWN_RECORD'])));
        } finally {
            await link(null);
        }
    });
});
