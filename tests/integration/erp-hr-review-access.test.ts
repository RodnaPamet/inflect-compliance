/**
 * Who can reach what in the employment records (Inflect Business P22), asked
 * of the real route handlers rather than of the usecases.
 *
 * Every handler on disk is in `ROUTES`, or the first test fails. Each is then
 * driven by every kind of caller, by one id at a time that belongs to another
 * workspace or to a restricted employment, and against the row policies of
 * the ten tables on a connection that is only `app_user`.
 *
 * The module gate and an organization that holds ERP alone are in
 * `erp-hr-review-module-gate.test.ts`.
 */
import { randomUUID } from 'crypto';
import { NextRequest } from 'next/server';
import { PrismaClient, Role } from '@prisma/client';

import { prismaTestClient } from '../helpers/db';
import { asDate, openHrWorkspace, todayPlus, type HrWorkspace } from '../helpers/erp-hr-fixtures';
import { REPO_ROOT, repoRelativeFiles } from '../helpers/repo-files';
import { codeOf } from '../helpers/source-blocks';
import { getPermissionsForRole } from '@/lib/permissions';
import { generateApiKey } from '@/lib/auth/api-key-auth';
import { isValidEgn } from '@/lib/erp/hr/identifiers';
import { readHrAccess } from '@/app-layer/usecases/erp/hr/access';
import { openEmploymentWhere } from '@/app-layer/usecases/erp/hr/policy';

const session = { userId: '', tenantId: '' };
jest.mock('@/lib/auth', () => ({
    __esModule: true,
    ...jest.requireActual('@/lib/auth'),
    getSessionOrThrow: async () => ({ userId: session.userId, tenantId: session.tenantId, email: '', role: 'READER' }),
}));

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(270_000);

const ROOT = 'src/app/api/t/[tenantSlug]/erp/hr/';
const SALARY = '1850';
const MARK = randomUUID().slice(0, 6);
const command = () => `cmd-${randomUUID()}`;
const randomId = () => `c${randomUUID().replace(/-/g, '').slice(0, 24)}`;

function egnOf(serial: number): string {
    const base = `850715${String(serial).padStart(3, '0')}`;
    for (let c = 0; c < 10; c += 1) if (isValidEgn(`${base}${c}`)) return `${base}${c}`;
    return '';
}

/** One record of each kind, all about one person. */
interface Ids {
    employmentId: string;
    eventId: string;
    submissionId: string;
    shiftId: string;
    absenceId: string;
    taskId: string;
    bookId: string;
    employeeId: string;
}
type Key = 'view' | 'manage' | 'approve' | 'team_view';
type Extra = 'payroll' | 'medical';
interface Route {
    readonly method: 'GET' | 'POST' | 'PUT';
    /** The folder under `erp/hr/`. */
    readonly path: string;
    readonly key: Key;
    /** The restricted key the request below also needs. */
    readonly extra?: Extra;
    readonly query?: (w: Ids) => string;
    /** Valid, and refused for its content (`REACH`), so the matrix leaves the records as they were. */
    readonly body?: (w: Ids) => unknown;
}

const STALE = { expectedVersion: 999 };
const terms = (over: Record<string, unknown> = {}) => ({
    signedOn: todayPlus(-1), effectiveFrom: todayPlus(5), positionTitle: 'Warehouse clerk', occupationCode: '43212005',
    contractBasis: 'INDEFINITE', workDays: [1, 2, 3, 4, 5], dailyMinutes: 480, startMinute: 540, breakMinutes: 60, annualLeaveDays: 20, ...over,
});
const PERIOD = todayPlus(0).slice(0, 7);
/** Long before anybody here was employed. */
const LONG_AGO = '2020-01-06';

const E = 'employments/[employmentId]';
const ROUTES: readonly Route[] = [
    { method: 'GET', path: 'employers', key: 'manage' },
    { method: 'GET', path: 'people', key: 'manage' },
    { method: 'GET', path: 'employments', key: 'view' },
    {
        method: 'POST', path: 'employments', key: 'manage', extra: 'payroll',
        body: (w) => ({
            bookId: w.bookId, employeeId: w.employeeId, contract: terms({ baseSalary: '1850.00', salaryCurrency: 'EUR' }),
            profile: 'PRIVATE_SECTOR_LABOUR_CONTRACT', createKey: command(),
        }),
    },
    { method: 'GET', path: E, key: 'view' },
    { method: 'POST', path: `${E}/account`, key: 'manage', body: () => ({ accountUserId: null, ...STALE }) },
    { method: 'POST', path: `${E}/cancel`, key: 'manage', body: () => STALE },
    {
        method: 'POST', path: `${E}/contracts`, key: 'manage', extra: 'payroll',
        body: () => ({ changeKind: 'AMENDMENT', terms: terms({ baseSalary: '1990.00', salaryCurrency: 'EUR' }), commandId: command(), ...STALE }),
    },
    { method: 'POST', path: `${E}/end`, key: 'manage', body: () => STALE },
    { method: 'GET', path: `${E}/leave`, key: 'view' },
    { method: 'POST', path: `${E}/leave`, key: 'manage', body: () => ({ openingDays: 3, asOf: LONG_AGO }) },
    { method: 'GET', path: `${E}/pay`, key: 'view', extra: 'payroll' },
    { method: 'POST', path: `${E}/restrict`, key: 'manage', body: () => STALE },
    { method: 'POST', path: `${E}/start`, key: 'manage', body: () => ({ actualStartOn: todayPlus(-1), ...STALE }) },
    { method: 'GET', path: `${E}/statutory`, key: 'view', extra: 'payroll' },
    {
        method: 'PUT', path: `${E}/statutory`, key: 'manage', extra: 'payroll',
        body: () => ({ statutoryName: 'Друго Измислено Лице', identifierKind: 'EGN', personalIdentifier: egnOf(77), ...STALE }),
    },
    { method: 'GET', path: `${E}/steps`, key: 'view' },
    { method: 'POST', path: `${E}/steps/[taskId]/complete`, key: 'manage' },
    {
        method: 'POST', path: `${E}/termination`, key: 'manage',
        body: () => ({ occurredOn: todayPlus(0), effectiveOn: todayPlus(3), terminationGround: 'MUTUAL_AGREEMENT', ...STALE }),
    },
    { method: 'GET', path: 'events', key: 'view' },
    { method: 'POST', path: 'events/[eventId]/cancel', key: 'manage', body: () => STALE },
    { method: 'POST', path: 'events/[eventId]/escalation', key: 'manage', body: () => ({ escalationReference: 'CASE-1', ...STALE }) },
    { method: 'POST', path: 'events/[eventId]/submissions', key: 'manage', body: () => ({}) },
    { method: 'POST', path: 'submissions/[submissionId]/approval', key: 'approve', body: () => STALE },
    { method: 'GET', path: 'submissions/[submissionId]/payload', key: 'view', extra: 'payroll' },
    { method: 'POST', path: 'submissions/[submissionId]/steps', key: 'manage', body: () => ({ step: 'VALIDATE', ...STALE }) },
    { method: 'GET', path: 'shifts', key: 'view', query: (w) => `?employmentId=${w.employmentId}` },
    {
        method: 'POST', path: 'shifts', key: 'manage',
        body: (w) => ({ employmentId: w.employmentId, shiftKind: 'WORKED', workedOn: LONG_AGO, startMinute: 540, endMinute: 1080, breakMinutes: 60, commandId: command() }),
    },
    { method: 'POST', path: 'shifts/plan', key: 'manage', body: (w) => ({ employmentId: w.employmentId, from: LONG_AGO, to: LONG_AGO, commandId: command() }) },
    { method: 'POST', path: 'shifts/approvals', key: 'approve', body: (w) => ({ shiftIds: [w.shiftId] }) },
    { method: 'POST', path: 'shifts/[shiftId]/void', key: 'manage', body: () => STALE },
    { method: 'GET', path: 'months', key: 'view', query: (w) => `?bookId=${w.bookId}` },
    { method: 'GET', path: 'months/[period]', key: 'view', query: (w) => `?bookId=${w.bookId}` },
    {
        method: 'POST', path: 'months/[period]/approval', key: 'approve',
        body: (w) => ({ bookId: w.bookId, expectedRevision: 0, contentHash: '0'.repeat(64) }),
    },
    { method: 'POST', path: 'months/[period]/reopen', key: 'approve', body: (w) => ({ bookId: w.bookId, reopenCause: 'LATE_TIME_ENTRY', ...STALE }) },
    { method: 'GET', path: 'absences', key: 'view', query: (w) => `?employmentId=${w.employmentId}` },
    {
        method: 'POST', path: 'absences', key: 'manage', extra: 'medical',
        body: (w) => ({ employmentId: w.employmentId, absenceKind: 'SICKNESS', startsOn: LONG_AGO, endsOn: LONG_AGO, commandId: command() }),
    },
    { method: 'POST', path: 'absences/[absenceId]/cancel', key: 'team_view', body: () => STALE },
    { method: 'POST', path: 'absences/[absenceId]/decision', key: 'team_view', body: () => ({ approve: true, ...STALE }) },
    { method: 'GET', path: 'absences/[absenceId]/medical', key: 'view', extra: 'medical' },
    { method: 'PUT', path: 'absences/[absenceId]/medical', key: 'manage', extra: 'medical', body: () => ({ medicalNote: 'other', ...STALE }) },
    { method: 'GET', path: 'availability', key: 'team_view', query: () => `?from=${todayPlus(0)}&to=${todayPlus(5)}` },
    { method: 'GET', path: 'my/leave', key: 'team_view' },
    { method: 'POST', path: 'my/leave', key: 'team_view', body: () => ({ absenceKind: 'PAID_LEAVE', startsOn: LONG_AGO, endsOn: LONG_AGO, commandId: command() }) },
];
const nameOf = (r: Route) => `${r.method} ${r.path}`;
const CANCEL = 'POST absences/[absenceId]/cancel';

/** What an owner holding every key hears for each write below; every read is a 200. */
const REACH: Readonly<Record<string, string>> = {
    'POST absences': '409 ERP_HR_ABSENCE_OUTSIDE_EMPLOYMENT',
    'POST absences/[absenceId]/cancel': '409 ERP_STALE_VERSION',
    'POST absences/[absenceId]/decision': '403 ERP_HR_SELF_DECISION',
    'POST employments': '409 ERP_HR_EMPLOYMENT_LIVE',
    'POST employments/[employmentId]/account': '409 ERP_STALE_VERSION',
    'POST employments/[employmentId]/cancel': '409 ERP_STALE_VERSION',
    'POST employments/[employmentId]/contracts': '409 ERP_STALE_VERSION',
    'POST employments/[employmentId]/end': '409 ERP_STALE_VERSION',
    'POST employments/[employmentId]/leave': '409 ERP_HR_OPENING_DAY',
    'POST employments/[employmentId]/restrict': '409 ERP_STALE_VERSION',
    'POST employments/[employmentId]/start': '409 ERP_STALE_VERSION',
    'POST employments/[employmentId]/steps/[taskId]/complete': '200',
    'POST employments/[employmentId]/termination': '409 ERP_STALE_VERSION',
    'POST events/[eventId]/cancel': '409 ERP_STALE_VERSION',
    'POST events/[eventId]/escalation': '409 ERP_STALE_VERSION',
    'POST events/[eventId]/submissions': '201',
    'POST months/[period]/approval': '409 ERP_HR_MONTH_BLOCKED',
    'POST months/[period]/reopen': '409 ERP_HR_MONTH_NOT_APPROVED',
    'POST my/leave': '404 ERP_HR_NO_LINKED_EMPLOYMENT',
    'POST shifts': '409 ERP_HR_SHIFT_BEFORE_REGISTERED_START',
    'POST shifts/[shiftId]/void': '409 ERP_STALE_VERSION',
    'POST shifts/approvals': '200',
    'POST shifts/plan': '409 ERP_HR_SHIFT_BEFORE_REGISTERED_START',
    'POST submissions/[submissionId]/approval': '409 ERP_STALE_VERSION',
    'POST submissions/[submissionId]/steps': '409 ERP_STALE_VERSION',
    'PUT absences/[absenceId]/medical': '409 ERP_STALE_VERSION',
    'PUT employments/[employmentId]/statutory': '409 ERP_STALE_VERSION',
};

type Handler = (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;
const handlers = new Map<string, Handler>();

/** Every handler git lists under the module's employment routes. */
async function loadHandlers(): Promise<string[]> {
    const found: string[] = [];
    for (const file of repoRelativeFiles().filter((f) => f.startsWith(ROOT) && f.endsWith('/route.ts'))) {
        const at = file.slice(ROOT.length, -'/route.ts'.length);
        const mod = (await import(`@/app/api/t/[tenantSlug]/erp/hr/${at}/route`)) as Record<string, unknown>;
        for (const method of ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']) {
            if (typeof mod[method] !== 'function') continue;
            found.push(`${method} ${at}`);
            handlers.set(`${method} ${at}`, mod[method] as Handler);
        }
    }
    return found.sort();
}

interface Answer {
    status: number;
    reason: string | undefined;
    text: string;
}
async function call(as: string, at: HrWorkspace, r: Route, ids: Ids, over: { bearer?: string; body?: unknown; query?: string } = {}): Promise<Answer> {
    Object.assign(session, { userId: as, tenantId: at.tenantId });
    const params: Record<string, string> = { tenantSlug: at.tenantId };
    const tail = r.path.replace(/\[(\w+)\]/g, (_, p: string) => (params[p] = p === 'period' ? PERIOD : ids[p as keyof Ids]));
    const headers = new Headers({ 'content-type': 'application/json' });
    if (over.bearer) headers.set('authorization', `Bearer ${over.bearer}`);
    const body = 'body' in over ? over.body : r.body?.(ids);
    const req = new NextRequest(`http://localhost/api/t/${at.tenantId}/erp/hr/${tail}${over.query ?? r.query?.(ids) ?? ''}`, {
        method: r.method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const res = await handlers.get(nameOf(r))!(req, { params: Promise.resolve(params) });
    const text = await res.text();
    const json = JSON.parse(text || '{}') as { error?: { details?: { reason?: string } } };
    return { status: res.status, reason: json.error?.details?.reason, text };
}
const route = (name: string): Route => ROUTES.find((r) => nameOf(r) === name)!;
/** The answer without what differs from one request to the next. */
const bare = (a: Answer, ...ids: string[]) =>
    ids.reduce((t, id) => t.split(id).join('<id>'), `${a.status} ${a.text}`).replace(/"requestId":"[^"]*"/g, '"requestId":"-"');

let w: HrWorkspace;
let other: HrWorkspace;
let open: Ids;
let hidden: Ids;
let foreign: Ids;
const who = {
    owner: '', plain: '', noPay: '', noMedical: '', editor: '', reader: '', aiAdmin: '', auditor: '', external: '', client: '',
    viewOnly: '', manageOnly: '', former: '', stranger: '', strangerOwner: '', hiddenAccount: '',
};
const keys = { star: '', agent: '', agentLive: '' };
const roleIds: string[] = [];
const HIDDEN_NAME = `Zephyrine Hidden${MARK}`;
const OPEN_NAME = `Quilla Open${MARK}`;
const secrets = () => [
    HIDDEN_NAME, OPEN_NAME, `Foreign${MARK}`, SALARY, 'MEDNOTE', 'CERT-', egnOf(11), egnOf(12), egnOf(13), 'BG80BNBG96611020345678', 'Измислен', 'Accountant',
];

/** An employment with a register record, a shift, a sickness and steps, all made by its owner through the API. */
async function world(at: HrWorkspace, owner: string, fullName: string, serial: number, account: string | null): Promise<Ids> {
    const employeeId = await at.addEmployee(fullName);
    const e = await at.employ({ employeeId, startOn: todayPlus(-30), accountUserId: account });
    const s = await prisma.erpEmploymentSubmission.findFirstOrThrow({ where: { employmentId: e.id } });
    const ids: Ids = { employmentId: e.id, eventId: s.eventId, submissionId: s.id, shiftId: '', absenceId: '', taskId: '', bookId: at.bookId, employeeId };
    const made = async (name: string, body: unknown) => {
        const a = await call(owner, at, route(name), ids, { body });
        if (a.status >= 300) throw new Error(`${name}: ${a.status} ${a.text}`);
        return JSON.parse(a.text) as Record<string, unknown>;
    };
    await made(`PUT ${E}/statutory`, {
        statutoryName: `Измислен ${serial}`, identifierKind: 'EGN', personalIdentifier: egnOf(serial), bankIban: 'BG80BNBG96611020345678',
    });
    let day = todayPlus(-7);
    while ([0, 6].includes(asDate(day).getUTCDay())) day = new Date(asDate(day).getTime() - 86_400_000).toISOString().slice(0, 10);
    await made('POST shifts', { employmentId: e.id, shiftKind: 'WORKED', workedOn: day, startMinute: 540, endMinute: 1080, breakMinutes: 60, commandId: command() });
    let sick = todayPlus(1);
    while ([0, 6].includes(asDate(sick).getUTCDay())) sick = new Date(asDate(sick).getTime() + 86_400_000).toISOString().slice(0, 10);
    await made('POST absences', {
        employmentId: e.id, absenceKind: 'SICKNESS', startsOn: sick, endsOn: sick, commandId: command(),
        medicalCertificateRef: `CERT-${serial}`, medicalNote: `MEDNOTE ${serial}`,
    });
    const version = (await prisma.erpEmployment.findUniqueOrThrow({ where: { id: e.id } })).version;
    await made(`POST ${E}/termination`, { occurredOn: todayPlus(0), effectiveOn: todayPlus(20), terminationGround: 'MUTUAL_AGREEMENT', expectedVersion: version });
    ids.shiftId = (await prisma.erpShift.findFirstOrThrow({ where: { employmentId: e.id } })).id;
    ids.absenceId = (await prisma.erpAbsence.findFirstOrThrow({ where: { employmentId: e.id } })).id;
    ids.taskId = (await prisma.task.findFirstOrThrow({ where: { tenantId: at.tenantId, createKey: { endsWith: ':LAST_TIME' }, links: { some: { entityId: e.id } } } })).id;
    return ids;
}

let onDisk: string[] = [];
beforeAll(async () => {
    onDisk = await loadHandlers();
    w = await openHrWorkspace(prisma, 'acc');
    other = await openHrWorkspace(prisma, 'accother');
    const all = ['erp.payroll_view', 'erp.bank_view', 'erp.medical_view'] as const;
    who.owner = await w.addMember('owner', Role.OWNER, [...all]);
    who.plain = await w.addMember('plain', Role.OWNER);
    who.noPay = await w.addMember('nopay', Role.ADMIN, ['erp.medical_view']);
    who.noMedical = await w.addMember('nomed', Role.ADMIN, ['erp.payroll_view']);
    who.editor = await w.addMember('editor', Role.EDITOR);
    who.reader = await w.addMember('reader', Role.READER);
    who.aiAdmin = await w.addMember('aiadmin', Role.AI_ADMIN);
    who.auditor = await w.addMember('auditor', Role.AUDITOR);
    who.external = await w.addMember('external', Role.EXTERNAL_AUDITOR);
    who.hiddenAccount = await w.addMember('hiddenaccount', Role.READER);
    who.former = await w.addMember('former', Role.ADMIN, [...all]);
    await prisma.tenantMembership.updateMany({ where: { tenantId: w.tenantId, userId: who.former }, data: { status: 'DEACTIVATED' } });
    who.strangerOwner = await other.addMember('stranger', Role.OWNER, [...all]);
    who.stranger = who.strangerOwner;
    who.client = await w.addMember('client', Role.READER);
    await prisma.tenantMembership.updateMany({ where: { tenantId: w.tenantId, userId: who.client }, data: { role: Role.CLIENT, clientLevel: 'MANAGER' } });
    for (const [name, erp_hr] of [
        ['viewOnly', { view: true, manage: false, approve: false, team_view: false }],
        ['manageOnly', { view: false, manage: true, approve: false, team_view: false }],
    ] as const) {
        who[name] = await w.addMember(name.toLowerCase(), Role.READER);
        const role = await prisma.tenantCustomRole.create({
            data: { tenantId: w.tenantId, name, baseRole: Role.READER, permissionsJson: { ...getPermissionsForRole('READER'), erp_hr } },
        });
        roleIds.push(role.id);
        await prisma.tenantMembership.updateMany({ where: { tenantId: w.tenantId, userId: who[name] }, data: { customRoleId: role.id } });
    }

    // Older ones, so a page taken after a hidden or a foreign record would show something.
    for (let n = 0; n < 3; n += 1) {
        const e = await w.employ({ employeeId: await w.addEmployee(`Older ${n}`), startOn: todayPlus(-60), accountUserId: n === 0 ? who.reader : null });
        const at = asDate('2026-11-02');
        await prisma.erpShift.create({
            data: {
                tenantId: w.tenantId, employmentId: e.id, shiftKind: 'PLANNED', workedOn: at, startsAt: at, endsAt: new Date(at.getTime() + 3_600_000), breakMinutes: 0,
                commandId: command(), recordedByUserId: who.owner,
            },
        });
    }
    open = await world(w, who.owner, OPEN_NAME, 11, null);
    hidden = await world(w, who.owner, HIDDEN_NAME, 12, who.hiddenAccount);
    foreign = await world(other, who.strangerOwner, `Foreign${MARK}`, 13, null);
    const { version } = await prisma.erpEmployment.findUniqueOrThrow({ where: { id: hidden.employmentId } });
    const restricted = await call(who.owner, w, route(`POST ${E}/restrict`), hidden, { body: { expectedVersion: version } });
    if (restricted.status !== 200) throw new Error(restricted.text);

    for (const [slot, agentStatus] of [['agent', 'SUSPENDED'], ['agentLive', 'ACTIVE']] as const) {
        const entry = await prisma.aiSystem.create({ data: { tenantId: w.tenantId, name: `HR review ${slot}`, riskTier: 'MINIMAL', createdByUserId: who.owner } });
        const agent = await prisma.registeredAgent.create({
            data: {
                tenantId: w.tenantId, aiSystemId: entry.id, name: `HR ${slot}`, autonomyLevel: 1, dataAccessScope: 'READ_TENANT_DATA',
                reversibility: 'REVERSIBLE', provenance: 'FIRST_PARTY', status: agentStatus, ownerUserId: who.owner,
            },
        });
        keys[slot] = await mint(agent.id);
    }
    keys.star = await mint(null);
});

async function mint(agentId: string | null): Promise<string> {
    const k = generateApiKey();
    await prisma.tenantApiKey.create({
        data: { tenantId: w.tenantId, name: `k${randomUUID().slice(0, 6)}`, keyPrefix: k.keyPrefix, keyHash: k.keyHash, scopes: ['*'], createdById: who.owner, agentId },
    });
    return k.plaintext;
}

afterAll(async () => {
    const mine = { where: { tenantId: w.tenantId } };
    await prisma.tenantApiKey.deleteMany(mine);
    await prisma.registeredAgent.deleteMany(mine);
    await prisma.aiSystem.deleteMany(mine);
    await prisma.tenantMembership.updateMany({ ...mine, data: { customRoleId: null } });
    await prisma.tenantCustomRole.deleteMany(mine);
    await w.cleanup();
    await other.cleanup();
    await prisma.$disconnect();
});

const denials = () => prisma.auditLog.count({ where: { tenantId: w.tenantId, action: 'AUTHZ_DENIED' } });

describe('the table', () => {
    it('names every handler on disk, once', () => {
        expect(ROUTES.map(nameOf).sort()).toEqual(onDisk);
        expect(onDisk.length).toBeGreaterThan(40);
    });
});

describe('a person holding every key', () => {
    it.each(ROUTES.map((r) => [nameOf(r), r] as const))('reaches %s', async (name, r) => {
        const a = await call(who.owner, w, r, open);
        expect(`${a.status} ${a.reason ?? ''}`.trim()).toBe(r.method === 'GET' ? '200' : REACH[name]);
    });
});

/** The keys of the `erp_hr` domain each caller holds, and the restricted ones. */
const EVERY: readonly Key[] = ['view', 'manage', 'approve', 'team_view'];
const HOLDS: ReadonlyArray<[keyof typeof who, readonly Key[], readonly Extra[]]> = [
    ['plain', EVERY, []],
    ['noPay', EVERY, ['medical']],
    ['noMedical', EVERY, ['payroll']],
    ['editor', ['team_view'], []],
    ['reader', ['team_view'], []],
    ['aiAdmin', ['team_view'], []],
    ['auditor', [], []],
    ['viewOnly', ['view'], []],
    ['manageOnly', ['manage'], []],
];

describe('every role at every handler', () => {
    it.each(HOLDS)('%s', async (name, held, extra) => {
        const wrong: string[] = [];
        for (const r of ROUTES) {
            const admitted = held.includes(r.key);
            const before = await denials();
            const a = await call(who[name], w, r, open);
            const written = (await denials()) - before;
            // Cancelling somebody else's sickness is the medical view's too, once the absence is found.
            const alsoMedical = nameOf(r) === CANCEL && held.includes('view') && !extra.includes('medical');
            const allowed = admitted && !alsoMedical && (!r.extra || extra.includes(r.extra));
            const reason = !admitted ? undefined : alsoMedical ? 'ERP_HR_ABSENCE_RESTRICTED' : r.extra === 'payroll' ? 'ERP_PAYROLL_VIEW_REQUIRED' : 'ERP_MEDICAL_VIEW_REQUIRED';
            const right = allowed ? a.status !== 403 && a.status !== 401 && written === 0 : a.status === 403 && a.reason === reason && written === 1;
            if (!right) wrong.push(`${nameOf(r)}: ${a.status} ${a.reason} (${written} rows)`);
            // A refusal names nobody. An answer holds pay and medical text only for the key that opens it.
            const leaked = secrets().filter((x) => {
                if (!a.text.includes(x)) return false;
                if (!allowed) return true;
                if (/NOTE|CERT/.test(x)) return !extra.includes('medical');
                if (x === OPEN_NAME || x === 'Accountant') return false;
                // The directory lists everybody; what it may not say is that this person is employed.
                if (x === HIDDEN_NAME && r.path === 'people') return false;
                return !extra.includes('payroll');
            });
            if (leaked.length > 0) wrong.push(`${nameOf(r)} says ${leaked.join(', ')}`);
        }
        expect(wrong).toEqual([]);
    });

    it.each([
        ['external', '403 EXTERNAL_AUDITOR_SCOPE'],
        ['client', '403 CLIENT_SCOPE'],
        ['former', '403 undefined'],
        ['stranger', '403 undefined'],
    ] as const)('%s is refused everywhere, and told nothing', async (name, answer) => {
        const seen = new Set<string>();
        for (const r of ROUTES) {
            const a = await call(who[name], w, r, open);
            seen.add(`${a.status} ${a.reason}`);
            for (const x of secrets()) expect(a.text).not.toContain(x);
        }
        expect([...seen]).toEqual([answer]);
    });

    it.each([
        ['star', '403 ERP_PERSON_REQUIRED'],
        ['agent', '403 undefined'],
        ['agentLive', '403 ERP_PERSON_REQUIRED'],
    ] as const)('an API key (%s) made by an owner is refused everywhere', async (name, answer) => {
        const seen = new Set<string>();
        const before = await denials();
        for (const r of ROUTES) {
            const a = await call('', w, r, open, { bearer: keys[name] });
            seen.add(`${a.status} ${a.reason}`);
            for (const x of secrets()) expect(a.text).not.toContain(x);
        }
        expect([[...seen], (await denials()) - before]).toEqual([[answer], ROUTES.length]);
    });
});

/** The ids a request names, in its address, its query or its body. */
const idKeysOf = (r: Route): Array<keyof Ids> => {
    const probe = Object.fromEntries(Object.keys(open).map((k) => [k, `@${k}@`])) as unknown as Ids;
    const said = `${r.path.replace(/\[(\w+)\]/g, '@$1@')}${r.query?.(probe) ?? ''}${JSON.stringify(r.body?.(probe) ?? {})}`;
    return (Object.keys(open) as Array<keyof Ids>).filter((k) => said.includes(`@${k}@`));
};

describe('an id that is not the caller\'s to open', () => {
    it.each([
        ['another workspace\'s, asked by an owner holding every key', 'owner', 'foreign'],
        ['a restricted employment\'s, asked without the payroll view', 'noPay', 'hidden'],
        ['a restricted employment\'s, asked by a plain owner', 'plain', 'hidden'],
    ] as const)('%s answers as an id nobody holds', async (_label, caller, which) => {
        const theirs = which === 'foreign' ? foreign : hidden;
        const wrong: string[] = [];
        let asked = 0;
        for (const r of ROUTES) {
            for (const key of idKeysOf(r)) {
                // The employer and the person of the directory are not restricted.
                if (which === 'hidden' && (key === 'bookId' || key === 'employeeId')) continue;
                asked += 1;
                const nobody = randomId();
                const a = await call(who[caller], w, r, { ...open, [key]: theirs[key] });
                const b = await call(who[caller], w, r, { ...open, [key]: nobody });
                if (bare(a, theirs[key]) !== bare(b, nobody)) wrong.push(`${nameOf(r)} ${key}: ${bare(a, theirs[key])} <> ${bare(b, nobody)}`);
                const shown = a.status < 300 && r.method !== 'GET' && !r.path.endsWith('approvals');
                if (shown || a.status === 409) wrong.push(`${nameOf(r)} ${key}: ${a.status} ${a.reason}`);
            }
        }
        expect(wrong).toEqual([]);
        expect(asked).toBeGreaterThan(25);
    });
});

describe('what a list gives away', () => {
    const list = async (as: string, name: string, query: string) => {
        const a = await call(as, w, route(name), open, { query });
        return a;
    };

    it.each([
        ['GET employments', 'employmentId'],
        ['GET shifts', 'shiftId'],
        ['GET events', 'eventId'],
    ] as const)('%s takes no place in the list from a record the caller cannot open', async (name, key) => {
        const nobody = randomId();
        for (const [as, theirs] of [[who.noPay, hidden[key]], [who.owner, foreign[key]]] as const) {
            const a = await list(as, name, `?cursor=${theirs}`);
            const b = await list(as, name, `?cursor=${nobody}`);
            expect(bare(a, theirs)).toBe(bare(b, nobody));
            expect([a.status, a.reason]).toEqual([400, 'ERP_FIELD_INVALID']);
        }
        const mine = await list(who.noPay, name, `?cursor=${open[key]}`);
        expect(mine.status).toBe(200);
    });

    it('the next page loses nobody when the last record of a page left the list meanwhile', async () => {
        const pageOf = async (cursor?: string) => {
            const a = await list(who.noPay, 'GET shifts', `?kind=PLANNED&status=RECORDED&limit=2${cursor ? `&cursor=${cursor}` : ''}`);
            return JSON.parse(a.text) as { items: Array<{ id: string; version: number }>; nextCursor: string | null };
        };
        const every = (await prisma.erpShift.findMany({ where: { tenantId: w.tenantId, shiftKind: 'PLANNED' }, select: { id: true } })).map((s) => s.id).sort();
        expect(every).toHaveLength(3);
        const first = await pageOf();
        const last = first.items[1];
        const voided = await call(who.noPay, w, route('POST shifts/[shiftId]/void'), { ...open, shiftId: last.id }, { body: { expectedVersion: last.version } });
        expect(voided.status).toBe(200);
        const second = await pageOf(first.nextCursor!);
        expect([...first.items, ...second.items].map((s) => s.id).sort()).toEqual(every);
    });

    it('an absence cursor is a place on the calendar, whoever\'s id it carries', async () => {
        const day = todayPlus(1);
        const texts = await Promise.all(
            [hidden.absenceId, foreign.absenceId].map((id) => list(who.noPay, 'GET absences', `?cursor=${day}_${id}`)),
        );
        for (const a of texts) expect([a.status, a.text.includes(hidden.absenceId)]).toEqual([200, false]);
    });

    it('no list, count, filter or search knows a restricted employment', async () => {
        const number = (await prisma.erpEmployment.findUniqueOrThrow({ where: { id: hidden.employmentId } })).employmentNumber;
        const queries: Array<[string, string]> = [
            ['GET employments', ''], ['GET employments', `?q=Zephyrine`], ['GET employments', `?q=${number}`],
            ['GET employments', '?status=ACTIVE'], ['GET employments', '?deadline=DUE_SOON'], ['GET employments', '?limit=1'],
            ['GET events', ''], ['GET events', '?kind=TERMINATION'], ['GET events', '?status=OPEN'], ['GET shifts', ''], ['GET shifts', '?kind=WORKED'],
            ['GET absences', ''], ['GET absences', '?status=APPROVED'], ['GET availability', `?from=${todayPlus(-5)}&to=${todayPlus(25)}`],
            ['GET months', ''], ['GET months/[period]', ''],
        ];
        const mine = new Set([hidden.employmentId, hidden.eventId, hidden.submissionId, hidden.shiftId, hidden.absenceId, HIDDEN_NAME, number]);
        for (const [name, query] of queries) {
            const a = await list(who.noPay, name, query);
            expect([name, query, a.status]).toEqual([name, query, 200]);
            expect([name, query, [...mine].filter((x) => a.text.includes(x))]).toEqual([name, query, []]);
        }
        for (const q of ['Zephyrine', number]) {
            const a = await list(who.noPay, 'GET employments', `?q=${q}`);
            const b = await list(who.noPay, 'GET employments', `?q=nobody${MARK}`);
            expect(bare(a)).toBe(bare(b));
        }
        // The person of the directory reads as one never employed.
        const people = JSON.parse((await list(who.noPay, 'GET people', '?q=Zephyrine')).text) as Array<Record<string, unknown>>;
        expect(JSON.stringify(people)).toContain('"hasLiveEmployment":false');
        // The payroll view does see all of it, or the test above proves nothing.
        expect((await list(who.owner, 'GET employments', `?q=${number}`)).text).toContain(HIDDEN_NAME);
    });

    it('linking an account held by a restricted employment says what it says of any held account, and no name', async () => {
        const link = async (as: string, accountUserId: string) => {
            const { version } = await prisma.erpEmployment.findUniqueOrThrow({ where: { id: open.employmentId } });
            return call(as, w, route(`POST ${E}/account`), open, { body: { accountUserId, expectedVersion: version } });
        };
        const a = await link(who.noPay, who.hiddenAccount);
        const b = await link(who.noPay, who.reader);
        expect(bare(a)).toBe(bare(b));
    });
});
