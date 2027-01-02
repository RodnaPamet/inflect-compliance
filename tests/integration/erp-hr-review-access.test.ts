/**
 * Who can reach what in the employment records (Inflect Business P22), asked
 * of the real route handlers rather than of the usecases.
 *
 * Every handler on disk but payroll's, which `erp-payroll-routes.test.ts`
 * drives, is in `ROUTES`, or the first test fails. Each is then
 * driven by every kind of caller, by one id at a time that belongs to another
 * workspace or to a restricted employment, and against the row policies of
 * the ten tables on a connection that is only `app_user`.
 *
 * The module gate and an organization that holds ERP alone are in
 * `erp-hr-review-module-gate.test.ts`.
 */
import { randomUUID } from 'crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { PrismaClient, Role } from '@prisma/client';

import { prismaTestClient } from '../helpers/db';
import { asDate, openHrWorkspace, todayPlus, workingDayFrom, type HrWorkspace } from '../helpers/erp-hr-fixtures';
import {
    ROUTES, REACH, SWEPT_APART, CANCEL, E, call, command, egnOf, loadHandlers, bare, nameOf, randomId, route, session, terms, world, type Extra, type Ids, type Key, type Route,
} from '../helpers/erp-hr-routes';
import { loadPayrollHandlers } from '../helpers/erp-payroll-routes';
import { REPO_ROOT, repoRelativeFiles } from '../helpers/repo-files';
import { codeOf, declarationOf, functionBodyOf } from '../helpers/source-blocks';
import { getPermissionsForRole } from '@/lib/permissions';
import { generateApiKey } from '@/lib/auth/api-key-auth';
import { readHrAccess } from '@/app-layer/usecases/erp/hr/access';
import { readApprovedTimeForPayroll } from '@/app-layer/usecases/erp/hr/months';
import { openEmploymentWhere } from '@/app-layer/usecases/erp/hr/policy';
import { addCalendarDays } from '@/lib/working-days';

jest.mock('@/lib/auth', () => ({
    __esModule: true,
    ...jest.requireActual('@/lib/auth'),
    getSessionOrThrow: async () => ({ ...session, email: '', role: 'READER' }),
}));

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(270_000);

/** As an answer writes it: an id or a request id may hold the bare digits. */
const SALARY = '"1850.00"';
const MARK = randomUUID().slice(0, 6);
const PAGES = 'src/app/t/[tenantSlug]/(app)/erp/hr';

let w: HrWorkspace;
let other: HrWorkspace;
let open: Ids;
let hidden: Ids;
let foreign: Ids;
const who = {
    owner: '', plain: '', noPay: '', noMedical: '', editor: '', reader: '', aiAdmin: '', auditor: '', external: '', client: '',
    viewOnly: '', manageOnly: '', former: '', stranger: '', hiddenAccount: '',
};
const keys = { star: '', agent: '', agentLive: '' };
const HIDDEN_NAME = `Zephyrine Hidden${MARK}`;
const OPEN_NAME = `Quilla Open${MARK}`;
const secrets = () => [
    HIDDEN_NAME, OPEN_NAME, `Foreign${MARK}`, SALARY, 'MEDNOTE', 'CERT-', egnOf(11), egnOf(12), egnOf(13), 'BG80BNBG96611020345678', 'Измислен', 'Accountant',
];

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
    who.stranger = await other.addMember('stranger', Role.OWNER, [...all]);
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
        await prisma.tenantMembership.updateMany({ where: { tenantId: w.tenantId, userId: who[name] }, data: { customRoleId: role.id } });
    }

    // Older ones, so a page taken after a hidden or a foreign record would show something.
    for (let n = 0; n < 3; n += 1) {
        const e = await w.employ({ employeeId: await w.addEmployee(`Older ${n}`), startOn: todayPlus(-60), accountUserId: n === 0 ? who.reader : null });
        const at = asDate(todayPlus(-40));
        await prisma.erpShift.create({
            data: {
                tenantId: w.tenantId, employmentId: e.id, shiftKind: 'PLANNED', workedOn: at, startsAt: at, endsAt: new Date(at.getTime() + 3_600_000), breakMinutes: 0,
                commandId: command(), recordedByUserId: who.owner,
            },
        });
    }
    open = await world(prisma, w, who.owner, OPEN_NAME, 11, null);
    hidden = await world(prisma, w, who.owner, HIDDEN_NAME, 12, who.hiddenAccount);
    foreign = await world(prisma, other, who.stranger, `Foreign${MARK}`, 13, null);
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
                const shown = a.status < 300 && r.method !== 'GET' && !/(approvals|confirmations)$/.test(r.path);
                if (shown || a.status === 409) wrong.push(`${nameOf(r)} ${key}: ${a.status} ${a.reason}`);
            }
        }
        expect(wrong).toEqual([]);
        expect(asked).toBeGreaterThan(25);
    });
});

describe('what the usecases say the caller may do', () => {
    it.each(HOLDS)('%s is offered what the handlers admit', async (name, held, extra) => {
        const ctx = await w.ctxOf(who[name]);
        const a = await readHrAccess(ctx);
        expect([a.view, a.manage, a.approve, a.team, a.payroll, a.medical, a.bank]).toEqual([
            ...EVERY.map((k) => held.includes(k)), extra.includes('payroll'), extra.includes('medical'), false,
        ]);
        expect(openEmploymentWhere(ctx)).toEqual(extra.includes('payroll') ? {} : { restrictedAt: null });
    });
});

/** Ids that a refused version or status would have stopped before they were read. */
describe('a reference inside a request', () => {
    const post = (as: string, name: string, ids: Ids, body: unknown) => call(as, w, route(name), ids, { body });
    const alike = async (theirs: string, ask: (id: string) => Promise<{ status: number; reason: string | undefined; text: string }>) => {
        const nobody = randomId();
        const a = await ask(theirs);
        expect(bare(a, theirs)).toBe(bare(await ask(nobody), nobody));
        expect(a.status).toBeGreaterThanOrEqual(400);
        return a.reason;
    };

    it('to another workspace\'s authority, contract version, step or account reads as one nobody holds', async () => {
        const hired = await w.employ({ employeeId: await w.addEmployee('Handoff Person'), startOn: todayPlus(6), until: 'PREPARING' });
        const event = await prisma.erpEmploymentEvent.findFirstOrThrow({ where: { employmentId: hired.id } });
        const ids: Ids = { ...open, employmentId: hired.id, eventId: event.id };
        const put = await call(who.owner, w, route(`PUT ${E}/statutory`), ids, {
            body: { statutoryName: 'Измислен Друг', identifierKind: 'EGN', personalIdentifier: egnOf(41) },
        });
        expect(put.status).toBeLessThan(300);
        expect((await post(who.owner, 'POST events/[eventId]/submissions', ids, {})).status).toBe(201);
        const s = async () => prisma.erpEmploymentSubmission.findFirstOrThrow({ where: { eventId: event.id } });
        ids.submissionId = (await s()).id;
        const steps = 'POST submissions/[submissionId]/steps';
        expect((await post(who.owner, steps, ids, { step: 'VALIDATE', expectedVersion: 1 })).status).toBe(200);
        expect((await post(who.plain, 'POST submissions/[submissionId]/approval', ids, { expectedVersion: (await s()).version })).status).toBe(200);
        const { version } = await s();
        const authority = await prisma.erpNapAuthority.findFirstOrThrow({ where: { tenantId: other.tenantId } });
        await alike(authority.id, (authorityId) => post(who.owner, steps, ids, { step: 'HAND_OFF', authorityId, expectedVersion: version }));

        const v = (await prisma.erpEmployment.findUniqueOrThrow({ where: { id: hired.id } })).version;
        const contract = await prisma.erpEmploymentContractVersion.findFirstOrThrow({ where: { employmentId: foreign.employmentId } });
        const mine = await prisma.erpEmploymentContractVersion.findFirstOrThrow({ where: { employmentId: hidden.employmentId } });
        for (const id of [contract.id, mine.id]) {
            await alike(id, (correctsVersionId) =>
                post(who.noPay, `POST ${E}/contracts`, ids, { changeKind: 'CORRECTION', correctsVersionId, terms: terms(), expectedVersion: v, commandId: command() }),
            );
        }
        expect(await alike(who.stranger, (accountUserId) => post(who.owner, `POST ${E}/account`, ids, { accountUserId, expectedVersion: v }))).toBe('ERP_HR_ACCOUNT_NOT_A_MEMBER');
        for (const t of [foreign.taskId, hidden.taskId]) {
            await alike(t, (taskId) => post(who.owner, `POST ${E}/steps/[taskId]/complete`, { ...ids, taskId }, undefined));
        }
    });

    it('to a shift in a batch reads the same, one by one', async () => {
        for (const [as, theirs] of [[who.owner, foreign.shiftId], [who.noPay, hidden.shiftId]] as const) {
            const nobody = randomId();
            for (const name of ['POST shifts/approvals', 'POST shifts/confirmations']) {
                const a = await post(as, name, open, { shiftIds: [theirs, nobody] });
                const { items: results } = JSON.parse(a.text) as { items: unknown[] };
                expect(results).toHaveLength(2);
                const [one, two] = results.map((r) => JSON.stringify(r).replace(/c[a-z0-9]{24}/, '<id>'));
                expect(one).toBe(two);
                expect(one).toContain('ERP_HR_NOT_FOUND');
            }
        }
        expect((await prisma.erpShift.findUniqueOrThrow({ where: { id: hidden.shiftId } })).shiftStatus).toBe('RECORDED');
    });
});

describe('what a list gives away', () => {
    const list = (as: string, name: string, query: string) => call(as, w, route(name), open, { query });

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

    it('a manager is shown a restricted report nowhere: not away, not waiting, not to decide', async () => {
        const managerEmployeeId = await w.addEmployee('Team Lead');
        const lead = await w.addMember('lead', Role.READER, ['erp.payroll_view']);
        await w.employ({ employeeId: managerEmployeeId, startOn: todayPlus(-60), accountUserId: lead });
        await prisma.employee.updateMany({ where: { id: { in: [hidden.employeeId, open.employeeId] } }, data: { managerEmployeeId } });
        // The day after the sickness every employment of `world` already carries.
        const day = workingDayFrom(addCalendarDays(workingDayFrom(todayPlus(1)), 1));
        const waiting = await prisma.erpAbsence.create({
            data: {
                tenantId: w.tenantId, employmentId: hidden.employmentId, absenceKind: 'UNPAID_LEAVE', absenceStatus: 'REQUESTED',
                startsOn: asDate(day), endsOn: asDate(day), workingDays: 1, commandId: command(), requestedByUserId: who.hiddenAccount,
            },
        });
        const team = () => list(lead, 'GET availability', `?from=${todayPlus(-5)}&to=${todayPlus(25)}`);
        const seen = await team();
        expect([seen.text.includes(HIDDEN_NAME), seen.text.includes(waiting.id)]).toEqual([true, true]);
        await prisma.tenantMembership.updateMany({ where: { tenantId: w.tenantId, userId: lead }, data: { restrictedAccess: [] } });
        const after = await team();
        expect([after.status, after.text.includes(OPEN_NAME)]).toEqual([200, true]);
        for (const x of [HIDDEN_NAME, waiting.id, hidden.employmentId]) expect(after.text).not.toContain(x);
        const decide = (absenceId: string) =>
            call(lead, w, route('POST absences/[absenceId]/decision'), { ...hidden, absenceId }, { body: { approve: true, expectedVersion: 1 } });
        const [a, nobody] = [await decide(waiting.id), randomId()];
        expect([a.status, bare(a, waiting.id)]).toEqual([404, bare(await decide(nobody), nobody)]);
        await prisma.erpAbsence.delete({ where: { id: waiting.id } });
    });

    it('a restriction hides the first month it alone would open, and the person\'s own page', async () => {
        const months = async (as: string) => (JSON.parse((await list(as, 'GET months', '')).text) as { items: unknown[] }).items.length;
        const before = await months(who.noPay);
        const early = await w.employ({ employeeId: await w.addEmployee(`Early ${HIDDEN_NAME}`), startOn: todayPlus(-300) });
        const { version } = await prisma.erpEmployment.findUniqueOrThrow({ where: { id: early.id } });
        expect((await call(who.owner, w, route(`POST ${E}/restrict`), { ...open, employmentId: early.id }, { body: { expectedVersion: version } })).status).toBe(200);
        expect(await months(who.owner)).toBeGreaterThan(before);
        expect(await months(who.noPay)).toBe(before);
        const own = await list(who.hiddenAccount, 'GET my/leave', '');
        expect(bare(own)).toBe(bare(await list(who.editor, 'GET my/leave', '')));
    });

    it('the approved time payroll reads, which no route gives, takes the payroll view', async () => {
        const ask = async (as: string) => readApprovedTimeForPayroll(await w.ctxOf(as), { bookId: w.bookId, periodCode: '2023-01' });
        await expect(ask(who.plain)).rejects.toMatchObject({ status: 403, details: { reason: 'ERP_PAYROLL_VIEW_REQUIRED' } });
        await expect(ask(who.owner)).rejects.toMatchObject({ status: 409, details: { reason: 'ERP_HR_MONTH_NOT_APPROVED' } });
    });

    it('the pay the checks above look for is what a payroll reader is shown', async () => {
        expect((await list(who.owner, `GET ${E}/pay`, '')).text).toContain(SALARY);
    });

    it('linking the account a restricted employment once held answers as for an account nobody holds', async () => {
        const link = async (accountUserId: string | null) => {
            const { version } = await prisma.erpEmployment.findUniqueOrThrow({ where: { id: open.employmentId } });
            return call(who.noPay, w, route(`POST ${E}/account`), open, { body: { accountUserId, expectedVersion: version } });
        };
        const { accountUserId: former } = await prisma.erpEmployment.findUniqueOrThrow({ where: { id: open.employmentId } });
        const once = await link(who.hiddenAccount);
        const never = await link(who.viewOnly);
        expect([once.status, never.status]).toEqual([200, 200]);
        for (const tell of [hidden.employmentId, HIDDEN_NAME]) expect(once.text).not.toContain(tell);
        expect((await link(former)).status).toBe(200);
    });
});

const TABLES = [
    'ErpEmployment', 'ErpEmployeeStatutoryRecord', 'ErpEmploymentContractVersion', 'ErpEmploymentEvent', 'ErpEmploymentSubmission',
    'ErpShift', 'ErpAbsence', 'ErpLeaveEntry', 'ErpTimeMonthApproval', 'ErpTimeMonthLine',
] as const;
/** The two tables nobody may even try to change. */
const INSERT_ONLY: readonly string[] = ['ErpLeaveEntry', 'ErpTimeMonthLine'];

describe('the ten tables, on a connection that is only app_user', () => {
    type Tx = Parameters<Parameters<PrismaClient['$transaction']>[0]>[0];
    class Undo extends Error {}
    /** Everything `run` does is undone. */
    async function asApp<T>(tenantId: string | null, held: string | null, run: (db: Tx) => Promise<T>): Promise<T> {
        let out: { value: T } | null = null;
        await prisma
            .$transaction(async (db) => {
                await db.$executeRawUnsafe('SET LOCAL ROLE app_user');
                if (tenantId !== null) await db.$executeRaw`SELECT set_config('app.tenant_id', ${tenantId}, true)`;
                if (held !== null) await db.$executeRaw`SELECT set_config('app.held_modules', ${held}, true)`;
                out = { value: await run(db) };
                throw new Undo();
            })
            .catch((e: unknown) => {
                if (!(e instanceof Undo)) throw e;
            });
        return out!.value;
    }
    const count = (db: Tx, table: string, tenantId: string) =>
        db.$queryRawUnsafe<Array<{ n: number }>>(`SELECT count(*)::int AS n FROM "${table}" WHERE "tenantId" = $1`, tenantId).then((r) => r[0].n);
    const messageOf = (p: Promise<unknown>) => p.then(() => 'done', (e: Error) => e.message);

    beforeAll(async () => {
        for (const [at, ids, by] of [[w, open, who.owner], [other, foreign, who.stranger]] as const) {
            const tenantId = at.tenantId;
            await prisma.erpLeaveEntry.create({ data: { tenantId, employmentId: ids.employmentId, entryKind: 'OPENING', days: 2, entryOn: asDate(todayPlus(-5)), createdByUserId: by } });
            const month = await prisma.erpTimeMonthApproval.create({
                data: { tenantId, bookId: ids.bookId, periodCode: '2024-01', revision: 1, contentHash: 'a'.repeat(64), approvedByUserId: by },
            });
            await prisma.erpTimeMonthLine.create({ data: { tenantId, approvalId: month.id, employmentId: ids.employmentId, payCode: 'REGULAR', minutes: 480, days: 1 } });
        }
    });

    it.each(TABLES)('%s shows one workspace its own rows, and only while it holds ERP', async (table) => {
        const own = await asApp(w.tenantId, 'ERP', (db) => count(db, table, w.tenantId));
        expect(own).toBeGreaterThan(0);
        expect(await asApp(other.tenantId, 'ERP', (db) => count(db, table, other.tenantId))).toBeGreaterThan(0);
        for (const [tenantId, held] of [[other.tenantId, 'ERP'], [null, 'ERP'], [w.tenantId, null], [w.tenantId, ''], [w.tenantId, 'CRM,PM'], [w.tenantId, 'ERPX']] as const) {
            expect([tenantId, held, await asApp(tenantId, held, (db) => count(db, table, w.tenantId))]).toEqual([tenantId, held, 0]);
        }
    });

    it.each(TABLES)('%s takes no row for another workspace, none without ERP, and gives none away', async (table) => {
        const [mine] = await prisma.$queryRawUnsafe<Array<{ row: string }>>(`SELECT to_jsonb(t)::text AS row FROM "${table}" t WHERE "tenantId" = $1 LIMIT 1`, w.tenantId);
        const [theirs] = await prisma.$queryRawUnsafe<Array<{ id: string; row: string }>>(
            `SELECT "id", to_jsonb(t)::text AS row FROM "${table}" t WHERE "tenantId" = $1 LIMIT 1`, other.tenantId,
        );
        const copy = (row: string, over: Record<string, unknown>) => JSON.stringify({ ...(JSON.parse(row) as object), id: randomId(), ...over });
        const insert = (db: Tx, row: string) => db.$executeRawUnsafe(`INSERT INTO "${table}" SELECT * FROM jsonb_populate_record(NULL::"${table}", $1::jsonb)`, row);
        const refusal = async (p: Promise<unknown>) => (await messageOf(p)).replace(/^[\s\S]*?(?:row-level security|ERP_\w+)[\s\S]*$/, 'refused');
        // Their row written as theirs, their row claimed as ours, ours written as theirs, and ours with no ERP.
        expect(await refusal(asApp(w.tenantId, 'ERP', (db) => insert(db, copy(theirs.row, {}))))).toBe('refused');
        expect(await refusal(asApp(w.tenantId, 'ERP', (db) => insert(db, copy(mine.row, { tenantId: other.tenantId }))))).toBe('refused');
        expect(await refusal(asApp(w.tenantId, 'CRM', (db) => insert(db, copy(mine.row, {}))))).toBe('refused');
        if (table !== 'ErpEmployeeStatutoryRecord') {
            expect(await refusal(asApp(w.tenantId, 'ERP', (db) => insert(db, copy(theirs.row, { tenantId: w.tenantId }))))).toBe('refused');
        }

        const setId = `UPDATE "${table}" SET "id" = "id" WHERE "id" = $1`;
        if (INSERT_ONLY.includes(table)) {
            expect(await messageOf(asApp(w.tenantId, 'ERP', (db) => db.$executeRawUnsafe(setId, theirs.id)))).toContain('permission denied');
        } else {
            expect(await asApp(w.tenantId, 'ERP', (db) => db.$executeRawUnsafe(setId, theirs.id))).toBe(0);
            const { id } = JSON.parse(mine.row) as { id: string };
            expect(await asApp(w.tenantId, 'CRM', (db) => db.$executeRawUnsafe(setId, id))).toBe(0);
            const give = asApp(w.tenantId, 'ERP', (db) => db.$executeRawUnsafe(`UPDATE "${table}" SET "tenantId" = $2 WHERE "id" = $1`, id, other.tenantId));
            expect(await refusal(give)).toBe('refused');
        }
        expect(await messageOf(asApp(w.tenantId, 'ERP', (db) => db.$executeRawUnsafe(`DELETE FROM "${table}" WHERE "tenantId" = $1`, w.tenantId)))).toContain('permission denied');
    });

    it.each([
        ['ErpEmployment', `"employeeId" = 'somebody', "version" = "version" + 1`, 'ERP_EMPLOYMENT_FIXED'],
        ['ErpEmployment', `"restrictedAt" = NULL, "restrictionBasis" = NULL, "restrictedByUserId" = NULL, "version" = "version" + 1`, 'ERP_EMPLOYMENT_RESTRICTED'],
        ['ErpEmployeeStatutoryRecord', `"employeeId" = 'somebody', "version" = "version" + 1`, 'ERP_STATUTORY_FIXED'],
        ['ErpEmploymentContractVersion', `"dailyMinutes" = 240`, 'ERP_CONTRACT_WRITTEN_ONCE'],
        ['ErpEmploymentContractVersion', `"baseSalary" = '9999.00'`, 'ERP_CONTRACT_WRITTEN_ONCE'],
        ['ErpEmploymentEvent', `"effectiveOn" = "effectiveOn" + 1, "version" = "version" + 1`, 'ERP_EVENT_'],
        ['ErpEmploymentSubmission', `"payloadHash" = repeat('0', 64), "version" = "version" + 1`, 'ERP_SUBMISSION_FIXED'],
        ['ErpShift', `"breakMinutes" = 5, "version" = "version" + 1`, 'ERP_SHIFT_FIXED'],
        ['ErpAbsence', `"endsOn" = "endsOn" + 1, "version" = "version" + 1`, 'ERP_ABSENCE_FIXED'],
        ['ErpLeaveEntry', `"days" = 30`, 'ERP_LEAVE_WRITTEN_ONCE'],
        ['ErpTimeMonthApproval', `"contentHash" = repeat('0', 64), "version" = "version" + 1`, 'ERP_TIME_MONTH_FIXED'],
        ['ErpTimeMonthLine', `"minutes" = 1`, 'ERP_TIME_MONTH_FIXED'],
    ])('%s refuses SET %s, whoever writes it', async (table, change, code) => {
        const only = code === 'ERP_EMPLOYMENT_RESTRICTED' ? ' AND "restrictedAt" IS NOT NULL' : '';
        const sql = `UPDATE "${table}" SET ${change} WHERE "tenantId" = $1${only}`;
        expect(await messageOf(prisma.$executeRawUnsafe(sql, w.tenantId))).toContain(code);
        expect(await messageOf(asApp(w.tenantId, 'ERP', (db) => db.$executeRawUnsafe(sql, w.tenantId)))).toContain(INSERT_ONLY.includes(table) ? 'permission denied' : code);
    });

    it('every one has row-level security forced, and points only at ERP and the workspace', async () => {
        const flags = await prisma.$queryRawUnsafe<Array<{ relname: string; ok: boolean }>>(
            `SELECT relname, relrowsecurity AND relforcerowsecurity AS ok FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' AND relname = ANY($1)`, [...TABLES],
        );
        expect(flags.filter((f) => f.ok).map((f) => f.relname).sort()).toEqual([...TABLES].sort());
        const policies = await prisma.$queryRawUnsafe<Array<{ said: string; n: number }>>(
            `SELECT policyname || ' ' || permissive || ' ' || cmd || ' ' || COALESCE(qual, '-') || ' ' || COALESCE(with_check, '-') AS said, count(*)::int AS n
               FROM pg_policies WHERE schemaname = 'public' AND tablename = ANY($1) GROUP BY 1`, [...TABLES],
        );
        expect(policies.map((p) => [p.said.split(' ').slice(0, 3).join(' '), p.n]).sort()).toEqual([
            ['module_visibility RESTRICTIVE ALL', 10], ['superuser_bypass PERMISSIVE ALL', 10], ['tenant_isolation PERMISSIVE ALL', 10], ['tenant_isolation_insert PERMISSIVE INSERT', 10],
        ]);
        const visible = policies.find((p) => p.said.startsWith('module_visibility'))!.said;
        expect(visible.split("'app.held_modules'")).toHaveLength(3);
        const rights = await prisma.$queryRawUnsafe<Array<{ t: string; p: string }>>(
            `SELECT t, string_agg(p, ',' ORDER BY p) AS p FROM unnest($1::text[]) t, unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE']) p
              WHERE has_table_privilege('app_user', format('public.%I', t), p) GROUP BY t`, [...TABLES],
        );
        expect(Object.fromEntries(rights.map((r) => [r.t, r.p]))).toEqual(
            Object.fromEntries(TABLES.map((t) => [t, INSERT_ONLY.includes(t) ? 'INSERT,SELECT' : 'INSERT,SELECT,UPDATE'])),
        );
        const keysOut = await prisma.$queryRawUnsafe<Array<{ target: string }>>(
            `SELECT DISTINCT confrelid::regclass::text AS target FROM pg_constraint WHERE contype = 'f' AND conrelid = ANY(SELECT oid FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relname = ANY($1))`, [...TABLES],
        );
        const allowed = [...TABLES, 'Tenant', 'ErpBook', 'ErpNapAuthority'].map((t) => `"${t}"`);
        expect(keysOut.map((k) => k.target).filter((t) => !allowed.includes(t))).toEqual([]);
        const keysIn = await prisma.$queryRawUnsafe<Array<{ source: string }>>(
            `SELECT DISTINCT conrelid::regclass::text AS source FROM pg_constraint WHERE contype = 'f' AND confrelid = ANY(SELECT oid FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relname = ANY($1))`, [...TABLES],
        );
        // Payroll's own records about an employment (P23), and what the authorities are told of it (P24), what the Labour Code asks about it (P32.3), kept as long as it is.
        const about = ['ErpPayComponent', 'ErpPayTerms', 'ErpReliefStatement', 'ErpPayslip', 'ErpSalaryInstruction', 'ErpDeclarationRecord', 'ErpInsuredPersonDetail', 'ErpNoiCertificate', 'ErpSickDocument', 'ErpBenefitChange', 'ErpLabourRecord'];
        expect(keysIn.map((k) => k.source).filter((t) => ![...TABLES, ...about].map((x) => `"${x}"`).includes(t))).toEqual([]);
    });
});

describe('the boundaries of the employment records', () => {
    const read = (file: string) => codeOf(readFileSync(path.join(REPO_ROOT, file), 'utf8'));
    const files = repoRelativeFiles().filter((f) => f.startsWith('src/') && /\/erp\/hr(\/|[.-])/.test(f) && /\.tsx?$/.test(f));
    /** What an ERP file may take from the business layer that is not ERP's. */
    const PLATFORM = ['context', 'types', 'events/audit', 'usecases/task-module', 'domain/task-status'];

    it('imports nothing of CRM, GRC or Audit', () => {
        expect(files.length).toBeGreaterThan(70);
        const seen: string[] = [];
        for (const file of files) {
            for (const [, from] of read(file).matchAll(/(?:from|import\()\s*'(@\/[^']+)'/g)) {
                const layer = from.startsWith('@/app-layer/') ? from.slice('@/app-layer/'.length) : null;
                const ours = /\/erp(\/|$)/.test(from);
                if (layer !== null && !ours && !PLATFORM.includes(layer)) seen.push(`${file}: ${from}`);
                if (/\/(crm|pm)(\/|-|$)/.test(from) || /^@\/lib\/(audit|risk|controls?|frameworks?|mcp|agentic|ai)(\/|$)/.test(from)) seen.push(`${file}: ${from}`);
            }
        }
        expect(seen).toEqual([]);
    });

    it('every handler\'s usecase asks for the same key again itself', () => {
        const wrong: string[] = [];
        for (const r of ROUTES) {
            const src = read(`src/app/api/t/[tenantSlug]/erp/hr/${r.path}/route.ts`);
            const called = [...declarationOf(src, r.method).matchAll(/\b(\w+)\(ctx\b/g)].map(([, name]) => name);
            if (called.length === 0) wrong.push(`${nameOf(r)} calls no usecase`);
            for (const name of called) {
                const from = [...src.matchAll(/import \{([^}]*)\} from '@\/([^']+)'/g)].find(([, names]) => names.split(',').some((n) => n.trim() === name))?.[2];
                const body = from ? functionBodyOf(read(`src/${from}.ts`), name) : '';
                if (!body.includes(`await assertErpHr(ctx, '${r.key}'`)) wrong.push(`${nameOf(r)}: ${name} does not ask ${r.key}`);
            }
        }
        expect(wrong).toEqual([]);
    });

    it('reads the HR directory and never writes it, nor a record of another module', () => {
        const writes = files.filter((f) => !f.startsWith('src/app/t/')).flatMap((file) =>
            [...read(file).matchAll(/\.(\w+)\.(?:create|createMany|update|updateMany|upsert|delete|deleteMany|createManyAndReturn|updateManyAndReturn)\(/g)]
                .filter(([, model]) => !/^erp[A-Z]/.test(model))
                .map(([call]) => `${file} ${call}`),
        );
        expect(writes).toEqual([]);
        const raw = files.flatMap((file) => [...read(file).matchAll(/(?:INSERT INTO|UPDATE|DELETE FROM|FROM|JOIN)\s+"(\w+)"/g)].map(([, t]) => t));
        expect(raw.filter((t) => !t.startsWith('Erp'))).toEqual([]);
    });

    it('is refused to every legacy workspace, page and handler alike', async () => {
        const rows = readFileSync(path.join(REPO_ROOT, 'docs/inflect-business/legacy-access-baseline.tsv'), 'utf8').split('\n').map((l) => l.split('\t')).filter(([, key]) => /^erp\/hr(\/|$)/.test(key ?? ''));
        expect(rows.filter((r) => r.slice(3).some((v) => v !== 'REFUSE') || r.length !== 6)).toEqual([]);
        const apis = rows.filter(([kind]) => kind === 'api').map(([, key, method]) => `${method} ${key.slice('erp/hr/'.length)}`);
        const apart = apis.filter((name) => SWEPT_APART.some((a) => name.split(' ')[1].split('/')[0] === a));
        expect(apis.filter((name) => !apart.includes(name)).sort()).toEqual(onDisk);
        const payroll = (await loadPayrollHandlers()).map((name) => name.replace(' ', ' payroll/'));
        expect(apart.filter((name) => name.includes(' payroll/')).sort()).toEqual(payroll.sort());
        expect(new Set(apart.map((name) => name.split(' ')[1].split('/')[0]))).toEqual(new Set(SWEPT_APART));
        const pages = repoRelativeFiles().filter((f) => f.startsWith(PAGES) && f.endsWith('/page.tsx')).map((f) => `erp/${f.slice(PAGES.length - 'hr'.length, -'/page.tsx'.length)}`);
        expect(rows.filter(([kind]) => kind === 'page').map(([, key]) => key).sort()).toEqual(pages.sort());
    });
});
