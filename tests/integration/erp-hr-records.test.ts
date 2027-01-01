/**
 * P22.1 — ERP'S EMPLOYMENT RECORDS (Inflect Business), against the real
 * database with row-level security live and through the real route handlers.
 * Only the browser session is stood in for.
 *
 * What the part carries: another workspace, a role without the key and an API
 * key read nothing; no answer carries a salary, an identifier or an account to
 * somebody without the restricted key, an OWNER included; they are encrypted
 * at rest and a duplicate identifier is refused without saying whose it is; a
 * correction keeps what it corrects; nobody starts before the register
 * accepted the hire; a termination leaves the HR directory's row byte for
 * byte; and no audit row carries a salary, an identifier or a name.
 */
const session = { userId: '', tenantId: '' };
jest.mock('@/lib/auth', () => ({
    __esModule: true,
    ...jest.requireActual('@/lib/auth'),
    getSessionOrThrow: async () => ({ userId: session.userId, tenantId: session.tenantId, email: '', role: 'READER' }),
}));

import { randomUUID } from 'crypto';
import { NextRequest } from 'next/server';
import { PrismaClient, Role } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { asDate, openHrWorkspace, todayPlus, type HrWorkspace } from '../helpers/erp-hr-fixtures';
import { createApiKey } from '@/app-layer/usecases/api-keys';
import type { RequestContext } from '@/app-layer/types';
import type { ContractTermsInput, EmploymentCreateInput } from '@/lib/erp/hr/wire';
import { isValidEgn } from '@/lib/erp/hr/identifiers';
import { hashForLookup } from '@/lib/security/encryption';
import { addCalendarDays } from '@/lib/working-days';
import {
    cancelEmployment, createEmployment, endEmployment, getEmployment, linkEmploymentAccount, listEmployments, restrictEmployment, startEmployment,
    terminateEmployment,
} from '@/app-layer/usecases/erp/hr/employments';
import { changeContract, readPay } from '@/app-layer/usecases/erp/hr/contracts';
import { readStatutory, saveStatutory } from '@/app-layer/usecases/erp/hr/statutory';
import { cancelEmploymentEvent } from '@/app-layer/usecases/erp/hr/events';
import { readHrEmployers } from '@/app-layer/usecases/erp/hr/employers';
import { searchHrPeople } from '@/app-layer/usecases/erp/hr/people';
import * as employmentsRoute from '@/app/api/t/[tenantSlug]/erp/hr/employments/route';
import * as employmentRoute from '@/app/api/t/[tenantSlug]/erp/hr/employments/[employmentId]/route';
import * as accountRoute from '@/app/api/t/[tenantSlug]/erp/hr/employments/[employmentId]/account/route';
import * as cancelRoute from '@/app/api/t/[tenantSlug]/erp/hr/employments/[employmentId]/cancel/route';
import * as contractsRoute from '@/app/api/t/[tenantSlug]/erp/hr/employments/[employmentId]/contracts/route';
import * as endRoute from '@/app/api/t/[tenantSlug]/erp/hr/employments/[employmentId]/end/route';
import * as payRoute from '@/app/api/t/[tenantSlug]/erp/hr/employments/[employmentId]/pay/route';
import * as restrictRoute from '@/app/api/t/[tenantSlug]/erp/hr/employments/[employmentId]/restrict/route';
import * as startRoute from '@/app/api/t/[tenantSlug]/erp/hr/employments/[employmentId]/start/route';
import * as statutoryRoute from '@/app/api/t/[tenantSlug]/erp/hr/employments/[employmentId]/statutory/route';
import * as terminationRoute from '@/app/api/t/[tenantSlug]/erp/hr/employments/[employmentId]/termination/route';
import * as peopleRoute from '@/app/api/t/[tenantSlug]/erp/hr/people/route';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(240_000);

/** Made up; the account is a published example. */
const SALARY = '2718.28';
const IBAN = 'BG80BNBG96611020345678';

/** A made-up ЕГН with a right check digit. */
function egnOf(serial: number): string {
    const base = `850715${String(serial).padStart(3, '0')}`;
    for (let c = 0; c < 10; c += 1) if (isValidEgn(`${base}${c}`)) return `${base}${c}`;
    return '';
}

/** Employments opened through the API. */
let w: HrWorkspace;
/** Employments the fixture carried through the register, for what comes after. */
let f: HrWorkspace;
/** Another organization's ERP workspace, and one that holds no ERP. */
let other: HrWorkspace;
let off: HrWorkspace;

const people = { payroll: '', bank: '', owner: '', editor: '', reader: '', stranger: '', worker: '', guest: '' };
const fixturePeople = { payroll: '', owner: '' };
let offOwner = '';

beforeAll(async () => {
    w = await openHrWorkspace(prisma, 'rec');
    f = await openHrWorkspace(prisma, 'life');
    other = await openHrWorkspace(prisma, 'other');
    off = await openHrWorkspace(prisma, 'off', { erpOff: true });
    people.payroll = await w.addMember('payroll', Role.ADMIN, ['erp.payroll_view']);
    people.bank = await w.addMember('bank', Role.ADMIN, ['erp.payroll_view', 'erp.bank_view']);
    people.owner = await w.addMember('owner', Role.OWNER);
    people.editor = await w.addMember('editor', Role.EDITOR);
    people.reader = await w.addMember('reader', Role.READER);
    people.worker = await w.addMember('worker', Role.EDITOR);
    people.guest = await w.addMember('guest', Role.PROJECT_GUEST);
    people.stranger = await other.addMember('stranger', Role.OWNER, ['erp.payroll_view', 'erp.bank_view']);
    fixturePeople.payroll = await f.addMember('payroll', Role.ADMIN, ['erp.payroll_view']);
    fixturePeople.owner = await f.addMember('owner', Role.OWNER);
    offOwner = await off.addMember('owner', Role.OWNER, ['erp.payroll_view']);
});

afterAll(async () => {
    await prisma.tenantApiKey.deleteMany({ where: { tenantId: w?.tenantId } });
    for (const x of [off, other, f, w]) await x?.cleanup();
    await prisma.$disconnect();
});

async function reasonOf(p: Promise<unknown>): Promise<string> {
    try {
        await p;
    } catch (err) {
        const e = err as { status?: number; details?: { reason?: string }; message?: string };
        return e.details?.reason ?? `status-${e.status ?? 'none'}: ${e.message}`;
    }
    return 'resolved';
}

const command = () => `cmd-${randomUUID()}`;

function termsOf(over: Partial<ContractTermsInput> = {}): ContractTermsInput {
    return {
        signedOn: todayPlus(-1), effectiveFrom: todayPlus(5), positionTitle: 'Warehouse clerk', occupationCode: '43212005',
        contractBasis: 'INDEFINITE', workDays: [1, 2, 3, 4, 5], dailyMinutes: 480, startMinute: 540, breakMinutes: 60, annualLeaveDays: 20, ...over,
    };
}

let serial = 100;
async function inputOf(over: Partial<EmploymentCreateInput> = {}): Promise<EmploymentCreateInput> {
    serial += 1;
    return {
        bookId: w.bookId, employeeId: await w.addEmployee(`Ivan Synthetic ${serial}`), contract: termsOf({ baseSalary: SALARY }),
        statutory: { statutoryName: `Иван Измислен ${serial}`, identifierKind: 'EGN', personalIdentifier: egnOf(serial) },
        profile: 'PRIVATE_SECTOR_LABOUR_CONTRACT', createKey: command(), ...over,
    };
}

const rowOf = (table: string, id: string) =>
    prisma.$queryRawUnsafe<Array<{ row: string }>>(`SELECT to_jsonb(t)::text AS row FROM "${table}" t WHERE "id" = $1`, id).then((r) => r[0]?.row);

/** One request to a real route handler, as this person's browser sends it. */
type Handler = (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;
async function call(as: string, at: HrWorkspace, handler: unknown, method: string, tail: string, body?: unknown, bearer?: string): Promise<Response> {
    Object.assign(session, { userId: as, tenantId: at.tenantId });
    // An error answer carries the request's id. A random one can hold any four digits, an account's last four included.
    const headers = new Headers({ 'content-type': 'application/json', 'x-request-id': 'hr-records-test' });
    if (bearer) headers.set('authorization', `Bearer ${bearer}`);
    const req = new NextRequest(`http://localhost/api/t/${at.tenantId}/erp/hr/${tail}`, {
        method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const employmentId = /^employments\/([^/?]+)/.exec(tail)?.[1] ?? '';
    return (handler as Handler)(req, { params: Promise.resolve({ tenantSlug: at.tenantId, employmentId }) });
}

/** Every a1 route, with a body that would be taken from somebody who may. */
const routes = (id: string): Array<[string, unknown, string, unknown?]> => [
    ['GET', employmentsRoute.GET, 'employments'],
    ['POST', employmentsRoute.POST, 'employments', { bookId: w.bookId, employeeId: 'x', contract: termsOf({ baseSalary: SALARY }), profile: 'PRIVATE_SECTOR_LABOUR_CONTRACT', createKey: command() }],
    ['GET', employmentRoute.GET, `employments/${id}`],
    ['POST', accountRoute.POST, `employments/${id}/account`, { accountUserId: null, expectedVersion: 1 }],
    ['POST', cancelRoute.POST, `employments/${id}/cancel`, { expectedVersion: 999 }],
    ['POST', contractsRoute.POST, `employments/${id}/contracts`, { changeKind: 'AMENDMENT', terms: termsOf(), expectedVersion: 999, commandId: command() }],
    ['POST', endRoute.POST, `employments/${id}/end`, { expectedVersion: 999 }],
    ['GET', payRoute.GET, `employments/${id}/pay`],
    ['POST', restrictRoute.POST, `employments/${id}/restrict`, { expectedVersion: 999 }],
    ['POST', startRoute.POST, `employments/${id}/start`, { actualStartOn: todayPlus(0), expectedVersion: 999 }],
    ['GET', statutoryRoute.GET, `employments/${id}/statutory`],
    ['PUT', statutoryRoute.PUT, `employments/${id}/statutory`, { statutoryName: 'No One', identifierKind: 'EGN', personalIdentifier: egnOf(1), expectedVersion: 999 }],
    ['POST', terminationRoute.POST, `employments/${id}/termination`, { occurredOn: todayPlus(0), effectiveOn: todayPlus(0), terminationGround: 'MUTUAL_AGREEMENT', expectedVersion: 999 }],
    ['GET', peopleRoute.GET, 'people?q=Synthetic'],
];

describe('opening an employment', () => {
    it('writes the number, the contract, the identity record and the hire event together', async () => {
        const ctx = await w.ctxOf(people.bank);
        const input = await inputOf();
        const made = await createEmployment(ctx, { ...input, statutory: { ...input.statutory!, bankIban: 'bg80 BNBG 9661 1020 3456 78' } });
        expect(made).toMatchObject({
            replayed: false, status: 'PREPARING', employeeId: input.employeeId, scheduledStartOn: todayPlus(5), version: 1, hasStatutoryRecord: true,
            startBlocker: 'NOT_SUBMITTED', restricted: false,
        });
        expect(made.employmentNumber).toMatch(/^E-\d{4}$/);
        expect(made.contracts).toHaveLength(1);
        expect(made.contracts[0]).toMatchObject({ revision: 1, changeKind: 'INITIAL', corrected: false, positionTitle: 'Warehouse clerk' });
        expect(made.events).toHaveLength(1);
        expect(made.events[0]).toMatchObject({ eventKind: 'HIRE', status: 'OPEN', occurredOn: todayPlus(-1), effectiveOn: todayPlus(5), contractRevision: 1 });
        expect(await readPay(ctx, made.id)).toEqual({ items: [{ revision: 1, effectiveFrom: todayPlus(5), baseSalary: SALARY, currency: 'EUR', inForce: false }] });
        expect(await readStatutory(ctx, made.id)).toMatchObject({ personalIdentifier: input.statutory!.personalIdentifier, bankIban: IBAN, bankIbanMasked: false });
    });

    it('replays the first answer for the same key, and refuses the key for anything else', async () => {
        const ctx = await w.ctxOf(people.payroll);
        const input = await inputOf();
        const both = await Promise.all([createEmployment(ctx, input), createEmployment(ctx, input)]);
        expect(both.map((b) => b.replayed).sort()).toEqual([false, true]);
        expect(both[0].id).toBe(both[1].id);
        expect(await prisma.erpEmployment.count({ where: { tenantId: w.tenantId, employeeId: input.employeeId } })).toBe(1);
        expect(await prisma.erpEmploymentEvent.count({ where: { employmentId: both[0].id } })).toBe(1);
        const changed = { ...input, contract: { ...input.contract, baseSalary: '2718.29' } };
        expect(await reasonOf(createEmployment(ctx, changed))).toBe('ERP_HR_COMMAND_REUSED');
        expect(await reasonOf(createEmployment(await w.ctxOf(people.bank), input))).toBe('ERP_HR_COMMAND_REUSED');
        // The replay still answers after somebody moved the employment on.
        const linked = await linkEmploymentAccount(ctx, both[0].id, { accountUserId: people.worker, expectedVersion: 1 });
        expect(await createEmployment(ctx, input)).toMatchObject({ id: both[0].id, replayed: true, version: linked.version });
        await linkEmploymentAccount(ctx, both[0].id, { accountUserId: null, expectedVersion: linked.version });
    });

    it('numbers employments opened at once without a gap or a repeat', async () => {
        const ctx = await w.ctxOf(people.payroll);
        const inputs = [await inputOf(), await inputOf(), await inputOf()];
        const made = await Promise.all(inputs.map((i) => createEmployment(ctx, i)));
        const numbers = made.map((m) => Number(m.employmentNumber.slice(2))).sort((a, b) => a - b);
        expect(numbers).toEqual([numbers[0], numbers[0] + 1, numbers[0] + 2]);
    });

    it('names why it refuses, and then keeps nothing', async () => {
        const ctx = await w.ctxOf(people.payroll);
        const input = await inputOf();
        const before = await prisma.erpEmployment.count({ where: { tenantId: w.tenantId } });
        const attempt = (over: Partial<EmploymentCreateInput>) => reasonOf(createEmployment(ctx, { ...input, createKey: command(), ...over }));
        const contract = (over: Partial<ContractTermsInput>) => attempt({ contract: termsOf({ baseSalary: SALARY, ...over }) });
        expect(await attempt({ profile: 'MARITIME' as EmploymentCreateInput['profile'] })).toBe('ERP_HR_PROFILE_UNSUPPORTED');
        expect(await attempt({ bookId: other.bookId })).toBe('ERP_HR_NOT_FOUND');
        expect(await attempt({ employeeId: await other.addEmployee('Elsewhere') })).toBe('ERP_HR_NOT_FOUND');
        expect(await attempt({ accountUserId: people.stranger })).toBe('ERP_HR_ACCOUNT_NOT_A_MEMBER');
        // A guest of an Islestone project is a member here, and nobody's employee.
        expect(await attempt({ accountUserId: people.guest })).toBe('ERP_HR_ACCOUNT_NOT_A_MEMBER');
        expect(await attempt({ statutory: { ...input.statutory!, bankIban: IBAN } })).toBe('ERP_BANK_VIEW_REQUIRED');
        expect(await attempt({ statutory: { ...input.statutory!, personalIdentifier: '8507151010' } })).toBe('ERP_FIELD_INVALID');
        expect(await contract({ baseSalary: undefined })).toBe('ERP_FIELD_INVALID');
        expect(await contract({ baseSalary: '0.00' })).toBe('ERP_FIELD_INVALID');
        expect(await contract({ salaryCurrency: 'BGN' })).toBe('ERP_FIELD_INVALID');
        expect(await contract({ annualLeaveDays: 19 })).toBe('ERP_FIELD_INVALID');
        expect(await contract({ signedOn: todayPlus(2) })).toBe('ERP_FIELD_INVALID');
        expect(await contract({ contractBasis: 'FIXED_TERM' })).toBe('ERP_FIELD_INVALID');
        expect(await contract({ signedOn: '2025-05-30', effectiveFrom: '2025-05-31' })).toBe('ERP_HR_BEFORE_THE_REGISTER');
        const second = await prisma.erpBook.create({
            data: { tenantId: w.tenantId, code: `B${serial}`, entityLabel: 'Second', taxpayerId: '987654321', createdByUserId: people.owner },
        });
        expect(await attempt({ bookId: second.id })).toBe('ERP_HR_ONE_EMPLOYER');
        expect(await prisma.erpEmployment.count({ where: { tenantId: w.tenantId } })).toBe(before);
        expect(await prisma.erpEmployeeStatutoryRecord.count({ where: { employeeId: input.employeeId } })).toBe(0);
        const made = await createEmployment(ctx, input);
        expect(await attempt({})).toBe('ERP_HR_EMPLOYMENT_LIVE');
        // Withdrawn before the register accepted it, it leaves room for another.
        expect(await reasonOf(cancelEmployment(ctx, made.id, { expectedVersion: 9 }))).toBe('ERP_STALE_VERSION');
        const cancelled = await cancelEmployment(ctx, made.id, { expectedVersion: 1 });
        expect(cancelled).toMatchObject({ status: 'CANCELLED', version: 2 });
        expect(cancelled.events.map((e) => e.status)).toEqual(['CANCELLED']);
        expect((await listEmployments(ctx, { q: made.employmentNumber })).items[0].nextDeadline).toBeNull();
        expect(await prisma.task.count({ where: { tenantId: w.tenantId, title: { contains: made.employmentNumber }, status: { notIn: ['CLOSED', 'CANCELED', 'RESOLVED'] } } })).toBe(0);
        expect(await reasonOf(cancelEmployment(ctx, made.id, { expectedVersion: 2 }))).toBe('ERP_HR_EMPLOYMENT_FINISHED');
        expect(await attempt({})).toBe('resolved');
    });
});

describe('the identity record', () => {
    it('is encrypted at rest, found by a keyed hash, and a duplicate does not say whose it is', async () => {
        const ctx = await w.ctxOf(people.bank);
        const input = await inputOf();
        const egn = input.statutory!.personalIdentifier;
        const made = await createEmployment(ctx, { ...input, statutory: { ...input.statutory!, bankIban: IBAN } });
        const record = await prisma.erpEmployeeStatutoryRecord.findFirstOrThrow({ where: { employeeId: input.employeeId }, select: { id: true } });
        const stored = JSON.parse(await rowOf('ErpEmployeeStatutoryRecord', record.id)) as Record<string, string>;
        for (const c of ['statutoryName', 'personalIdentifier', 'bankIban']) expect(stored[c]).toMatch(/^v[12]:/);
        expect(stored.personalIdentifierHash).toBe(hashForLookup(`erp:personal-number:${egn}`));
        const contract = JSON.parse(await rowOf('ErpEmploymentContractVersion', made.contracts[0].id)) as Record<string, string>;
        expect(contract.baseSalary).toMatch(/^v[12]:/);
        expect(JSON.stringify([stored, contract])).not.toContain(egn);

        const twin = await inputOf();
        const error = await createEmployment(ctx, { ...twin, statutory: { ...twin.statutory!, personalIdentifier: ` ${egn.slice(0, 6)} ${egn.slice(6)}` } })
            .then(() => null, (e: { message: string; details: unknown }) => e);
        expect(error?.details).toEqual({ reason: 'ERP_HR_IDENTIFIER_TAKEN' });
        expect(error?.message).toBe('This personal identifier is already recorded for another person.');
        expect(await prisma.erpEmployment.count({ where: { employeeId: twin.employeeId } })).toBe(0);
        const twinMade = await createEmployment(ctx, twin);
        expect(await reasonOf(saveStatutory(ctx, twinMade.id, { ...twin.statutory!, personalIdentifier: egn, expectedVersion: 1 }))).toBe('ERP_HR_IDENTIFIER_TAKEN');
    });

    it('masks the account without the bank key, which changing it needs too', async () => {
        const bank = await w.ctxOf(people.bank);
        const payroll = await w.ctxOf(people.payroll);
        const input = await inputOf({ statutory: undefined });
        const { id } = await createEmployment(payroll, input);
        expect(await reasonOf(readStatutory(payroll, id))).toBe('ERP_HR_STATUTORY_NOT_RECORDED');
        const typed = { statutoryName: 'Мария Измислена', identifierKind: 'EGN' as const, personalIdentifier: egnOf(serial) };
        expect(await saveStatutory(payroll, id, typed)).toMatchObject({ version: 1, bankIban: null });
        expect(await reasonOf(saveStatutory(payroll, id, { ...typed, bankIban: IBAN, expectedVersion: 1 }))).toBe('ERP_BANK_VIEW_REQUIRED');
        expect(await saveStatutory(bank, id, { ...typed, bankIban: IBAN, expectedVersion: 1 })).toMatchObject({ version: 2, bankIban: IBAN });
        // The one without the key renames, and the account they cannot read stays.
        const renamed = await saveStatutory(payroll, id, { ...typed, statutoryName: 'Мария Друга', expectedVersion: 2 });
        expect(renamed).toMatchObject({ version: 3, bankIban: '••••5678', bankIbanMasked: true });
        expect((await readStatutory(bank, id)).bankIban).toBe(IBAN);
        expect(await reasonOf(saveStatutory(payroll, id, { ...typed, expectedVersion: 2 }))).toBe('ERP_STALE_VERSION');
        expect(await reasonOf(saveStatutory(payroll, id, { ...typed, personalIdentifier: '1234567890', expectedVersion: 3 }))).toBe('ERP_FIELD_INVALID');
    });
});

describe('who reads what', () => {
    it('an OWNER without the payroll key gets no salary, identifier or account from any route', async () => {
        const bank = await w.ctxOf(people.bank);
        const input = await inputOf();
        const made = await createEmployment(bank, { ...input, statutory: { ...input.statutory!, bankIban: IBAN } });
        const secrets = [SALARY, input.statutory!.personalIdentifier, IBAN, input.statutory!.statutoryName, 'baseSalary'];
        // The last four standing alone, as a masked account shows them: the ids in a list may hold the same digits.
        const lastFour = new RegExp(`(?<![0-9a-z])${IBAN.slice(-4)}(?![0-9a-z])`, 'i');
        const status: Record<string, number> = {};
        for (const [method, handler, tail, body] of routes(made.id)) {
            const res = await call(people.owner, w, handler, method, tail, body);
            const text = await res.text();
            const leaked = [...secrets.filter((s) => text.includes(s)), ...(lastFour.test(text) ? ['the last four'] : [])];
            expect({ tail, leaked }).toEqual({ tail, leaked: [] });
            status[`${method} ${tail.replace(made.id, ':id')}`] = res.status;
        }
        expect(status).toMatchObject({
            'GET employments': 200, 'GET employments/:id': 200, 'GET people?q=Synthetic': 200, 'POST employments': 403,
            'GET employments/:id/pay': 403, 'GET employments/:id/statutory': 403, 'PUT employments/:id/statutory': 403,
        });
        // With the key, the same routes answer.
        const pay = await call(people.payroll, w, payRoute.GET, 'GET', `employments/${made.id}/pay`);
        expect(((await pay.json()) as { items: unknown[] }).items).toEqual([expect.objectContaining({ baseSalary: SALARY })]);
        const statutory = await (await call(people.payroll, w, statutoryRoute.GET, 'GET', `employments/${made.id}/statutory`)).text();
        expect(statutory).toContain('••••5678');
        expect(lastFour.test(statutory)).toBe(true);
        expect(statutory).not.toContain(IBAN);
        // The owner may keep the contract, only not its pay.
        const owner = await w.ctxOf(people.owner);
        const change = { changeKind: 'AMENDMENT' as const, expectedVersion: 1, commandId: command() };
        const paid = { ...change, terms: termsOf({ effectiveFrom: todayPlus(40), baseSalary: '3000.00' }) };
        expect(await reasonOf(changeContract(owner, made.id, paid))).toBe('ERP_PAYROLL_VIEW_REQUIRED');
        await changeContract(owner, made.id, { ...change, terms: termsOf({ effectiveFrom: todayPlus(40), dailyMinutes: 240 }) });
        expect((await readPay(bank, made.id)).items.map((i) => i.baseSalary)).toEqual([SALARY, SALARY]);
    });

    it('a role without the key and an API key are refused on every route', async () => {
        const made = await createEmployment(await w.ctxOf(people.payroll), await inputOf());
        const { plaintext } = await createApiKey(await w.ctxOf(people.owner), { name: 'everything', scopes: ['*'], expiresAt: null });
        for (const [method, handler, tail, body] of routes(made.id)) {
            for (const person of [people.editor, people.reader]) {
                expect([tail, (await call(person, w, handler, method, tail, body)).status]).toEqual([tail, 403]);
            }
            expect([tail, (await call(people.owner, w, handler, method, tail, body, plaintext)).status]).toEqual([tail, 403]);
        }
        // Not only at the door: a key's context is refused by the usecase too.
        const asKey: RequestContext = { ...(await w.ctxOf(people.payroll)), apiKeyId: 'key-1' };
        expect(await reasonOf(listEmployments(asKey, {}))).toBe('ERP_PERSON_REQUIRED');
        expect(await reasonOf(getEmployment(asKey, made.id))).toBe('ERP_PERSON_REQUIRED');
        expect(await reasonOf(searchHrPeople(await w.ctxOf(people.editor)))).toBe('ERP_HR_MANAGE_REQUIRED');
        expect((await call(people.payroll, w, employmentRoute.GET, 'GET', `employments/${made.id}`)).status).toBe(200);
    });

    it('another workspace sees nothing, and one without ERP has no such page', async () => {
        const made = await createEmployment(await w.ctxOf(people.payroll), await inputOf());
        const stranger = await other.ctxOf(people.stranger);
        expect((await listEmployments(stranger, {})).items).toEqual([]);
        expect(await searchHrPeople(stranger, 'Synthetic')).toEqual([]);
        for (const [method, handler, tail, body] of routes(made.id).filter(([, , t]) => t.includes(made.id))) {
            const res = await call(people.stranger, other, handler, method, tail, body);
            expect([method, tail, res.status]).toEqual([method, tail, 404]);
        }
        expect(await reasonOf(getEmployment(stranger, made.id))).toBe('ERP_HR_NOT_FOUND');
        expect((await call(people.stranger, w, employmentsRoute.GET, 'GET', 'employments')).status).toBe(403);
        expect((await call(offOwner, off, employmentsRoute.GET, 'GET', 'employments')).status).toBe(404);
        expect(await reasonOf(listEmployments(await off.ctxOf(offOwner), {}))).toMatch(/404|MODULE/);
    });

    it('a restricted employment does not exist for anybody without the payroll key', async () => {
        const payroll = await w.ctxOf(people.payroll);
        const owner = await w.ctxOf(people.owner);
        const input = await inputOf();
        const made = await createEmployment(payroll, input);
        const linked = await linkEmploymentAccount(owner, made.id, { accountUserId: people.worker, expectedVersion: 1 });
        expect(linked.accountUserId).toBe(people.worker);
        const elsewhere = await createEmployment(payroll, await inputOf());
        expect(await reasonOf(linkEmploymentAccount(owner, elsewhere.id, { accountUserId: people.worker, expectedVersion: 1 }))).toBe('ERP_HR_ACCOUNT_LINKED');
        await linkEmploymentAccount(owner, made.id, { accountUserId: null, expectedVersion: 2 });
        expect(await restrictEmployment(owner, made.id, { expectedVersion: 3 })).toEqual({ id: made.id, restricted: true });
        for (const [method, handler, tail, body] of routes(made.id).filter(([, , t]) => t.includes(made.id) && !/pay|statutory/.test(t))) {
            const res = await call(people.owner, w, handler, method, tail, body);
            expect([method, tail, res.status]).toEqual([method, tail, 404]);
        }
        expect(await reasonOf(getEmployment(owner, made.id))).toBe('ERP_HR_NOT_FOUND');
        expect((await listEmployments(owner, { q: made.employmentNumber })).items).toEqual([]);
        expect(await getEmployment(payroll, made.id)).toMatchObject({ restricted: true, restrictionBasis: 'HR_REQUEST', version: 4 });
        expect((await listEmployments(payroll, { q: made.employmentNumber })).items).toHaveLength(1);
        expect(await reasonOf(restrictEmployment(payroll, made.id, { expectedVersion: 4 }))).toBe('ERP_HR_RESTRICTED');
        expect(await reasonOf(linkEmploymentAccount(payroll, made.id, { accountUserId: people.worker, expectedVersion: 4 }))).toBe('ERP_HR_RESTRICTED');
    });

    it('refuses a body that names what the server decides', async () => {
        const input = await inputOf();
        const post = (body: unknown) => call(people.payroll, w, employmentsRoute.POST, 'POST', 'employments', body);
        for (const extra of [{ tenantId: other.tenantId }, { employmentNumber: 'E-9999' }, { status: 'ACTIVE' }]) {
            expect((await post({ ...input, ...extra })).status).toBe(400);
        }
        expect((await post({ ...input, profile: 'CIVIL_SERVICE' })).status).toBe(409);
        expect((await post(input)).status).toBe(201);
        expect((await post(input)).status).toBe(200);
    });
});

describe('the list', () => {
    it('finds by number, name, status and deadline, a page at a time', async () => {
        const ctx = await f.ctxOf(fixturePeople.owner);
        const late = await f.employ({ employeeId: await f.addEmployee('Late Person'), startOn: todayPlus(-10), until: 'PREPARING' });
        const soon = await f.employ({ employeeId: await f.addEmployee('Recent Person'), startOn: todayPlus(3), until: 'PREPARING' });
        const done = await f.employ({ employeeId: await f.addEmployee('Settled Person'), startOn: todayPlus(-10) });
        const ids = async (q: Parameters<typeof listEmployments>[1]) => (await listEmployments(ctx, q)).items.map((i) => i.id);
        expect(await ids({ q: 'late per' })).toEqual([late.id]);
        expect(await ids({ q: done.employmentNumber.toLowerCase() })).toEqual([done.id]);
        expect(await ids({ status: 'ACTIVE' })).toEqual([done.id]);
        expect(await ids({ deadline: 'LATE' })).toEqual([late.id]);
        const rows = (await listEmployments(ctx, {})).items;
        expect(rows.find((r) => r.id === late.id)?.nextDeadline).toMatchObject({ kind: 'HIRE', state: 'LATE' });
        expect(rows.find((r) => r.id === soon.id)?.nextDeadline?.state).not.toBe('LATE');
        expect(rows.find((r) => r.id === done.id)?.nextDeadline).toBeNull();
        const first = await listEmployments(ctx, { limit: 2 });
        const second = await listEmployments(ctx, { limit: 2, cursor: first.nextCursor! });
        expect([...first.items, ...second.items].map((i) => i.id).sort()).toEqual([late.id, soon.id, done.id].sort());
        expect(second.nextCursor).toBeNull();
        expect(JSON.stringify(rows)).not.toMatch(/baseSalary|1850\.00|"1850"/);
    });
});

describe('contract versions', () => {
    it('a correction keeps what it corrects and opens no event; an amendment opens one', async () => {
        const ctx = await w.ctxOf(people.payroll);
        const made = await createEmployment(ctx, await inputOf());
        const original = made.contracts[0];
        const before = await rowOf('ErpEmploymentContractVersion', original.id);
        const correction = {
            changeKind: 'CORRECTION' as const, correctsVersionId: original.id, expectedVersion: 1, commandId: command(),
            terms: termsOf({ effectiveFrom: todayPlus(6), positionTitle: 'Senior warehouse clerk', baseSalary: '2917.45' }),
        };
        const corrected = await changeContract(ctx, made.id, correction);
        expect(corrected.contracts.map((c) => [c.revision, c.changeKind, c.correctsRevision, c.corrected])).toEqual([[1, 'INITIAL', null, true], [2, 'CORRECTION', 1, false]]);
        expect(corrected).toMatchObject({ version: 2, scheduledStartOn: todayPlus(6) });
        expect(corrected.events).toHaveLength(1);
        expect(await rowOf('ErpEmploymentContractVersion', original.id)).toBe(before);
        expect((await readPay(ctx, made.id)).items.map((i) => i.baseSalary)).toEqual([SALARY, '2917.45']);

        expect(await changeContract(ctx, made.id, correction)).toMatchObject({ replayed: true, version: 2 });
        expect(await reasonOf(changeContract(ctx, made.id, { ...correction, terms: termsOf() }))).toBe('ERP_HR_COMMAND_REUSED');
        expect(await reasonOf(changeContract(ctx, made.id, { ...correction, commandId: command() }))).toBe('ERP_STALE_VERSION');
        expect(await reasonOf(changeContract(ctx, made.id, { ...correction, commandId: command(), expectedVersion: 2 }))).toBe('ERP_HR_VERSION_CORRECTED');

        const amendment = { changeKind: 'AMENDMENT' as const, expectedVersion: 2, commandId: command(), terms: termsOf({ effectiveFrom: todayPlus(30), dailyMinutes: 240 }) };
        expect(await reasonOf(changeContract(ctx, made.id, { ...amendment, terms: termsOf({ effectiveFrom: todayPlus(6) }) }))).toBe('ERP_HR_CONTRACT_ORDER');
        const amended = await changeContract(ctx, made.id, amendment);
        expect(amended.events.map((e) => [e.eventKind, e.contractRevision]).sort()).toEqual([['AMENDMENT', 3], ['HIRE', 1]]);
        expect((await readPay(ctx, made.id)).items.map((i) => i.baseSalary)).toEqual([SALARY, '2917.45', '2917.45']);
        // The database refuses a rewrite whoever asks.
        await expect(prisma.erpEmploymentContractVersion.update({ where: { id: original.id }, data: { dailyMinutes: 60 } })).rejects.toThrow(/ERP_/);
    });
});

describe('from the register to the last day', () => {
    it('nobody starts before the register accepted the hire', async () => {
        const ctx = await f.ctxOf(fixturePeople.owner);
        const e = await f.employ({ employeeId: await f.addEmployee('Eager Person'), startOn: todayPlus(-1), until: 'PREPARING' });
        const refused = await startEmployment(ctx, e.id, { actualStartOn: todayPlus(-1), expectedVersion: 1 }).then(() => null, (x: { status: number; details: unknown }) => x);
        expect(refused).toMatchObject({ status: 409, details: { reason: 'ERP_HR_START_BLOCKED', startBlocker: 'NOT_SUBMITTED' } });
        expect((await getEmployment(ctx, e.id)).status).toBe('PREPARING');
        expect(await reasonOf(terminateEmployment(ctx, e.id, { occurredOn: todayPlus(-1), effectiveOn: todayPlus(-1), terminationGround: 'MUTUAL_AGREEMENT', expectedVersion: 1 })))
            .toBe('ERP_HR_NOT_REGISTERED');

        const ready = await f.employ({ employeeId: await f.addEmployee('Ready Person'), startOn: todayPlus(-3), until: 'READY_TO_START' });
        const at = await getEmployment(ctx, ready.id);
        expect(at).toMatchObject({ status: 'READY_TO_START', startBlocker: null, can: { start: true } });
        const start = (actualStartOn: string) => startEmployment(ctx, ready.id, { actualStartOn, expectedVersion: at.version });
        expect(await reasonOf(start(todayPlus(-4)))).toBe('ERP_HR_BEFORE_REGISTERED_START');
        expect(await reasonOf(start(todayPlus(2)))).toBe('ERP_FIELD_INVALID');
        expect(await start(todayPlus(-2))).toMatchObject({ status: 'ACTIVE', actualStartOn: todayPlus(-2), version: at.version + 1 });
        expect(await reasonOf(cancelEmployment(ctx, ready.id, { expectedVersion: at.version + 1 }))).toBe('ERP_HR_ALREADY_REGISTERED');
    });

    it('a termination leaves the HR directory row and every account as they were', async () => {
        const ctx = await f.ctxOf(fixturePeople.owner);
        const account = await f.addMember('leaver', Role.EDITOR);
        const employeeId = await f.addEmployee('Leaving Person');
        const e = await f.employ({ employeeId, startOn: todayPlus(-20), accountUserId: account });
        const row = await rowOf('Employee', employeeId);
        const membership = await prisma.tenantMembership.findFirstOrThrow({ where: { tenantId: f.tenantId, userId: account } });
        const at = await getEmployment(ctx, e.id);
        const terminate = (over: object) =>
            terminateEmployment(ctx, e.id, { occurredOn: todayPlus(-1), effectiveOn: todayPlus(-1), terminationGround: 'MUTUAL_AGREEMENT', expectedVersion: at.version, ...over });
        expect(await reasonOf(terminate({ effectiveOn: todayPlus(-2) }))).toBe('ERP_FIELD_INVALID');
        expect(await reasonOf(terminate({ occurredOn: todayPlus(2), effectiveOn: todayPlus(2) }))).toBe('ERP_FIELD_INVALID');
        expect(await reasonOf(terminate({ occurredOn: todayPlus(-30), effectiveOn: todayPlus(-30) }))).toBe('ERP_HR_BEFORE_START');
        expect(await reasonOf(endEmployment(ctx, e.id, { expectedVersion: at.version }))).toBe('ERP_HR_TERMINATION_REQUIRED');
        const terminated = await terminate({});
        expect(terminated).toMatchObject({ status: 'ACTIVE', endedOn: todayPlus(-1), version: at.version + 1, can: { end: true, terminate: false } });
        expect(terminated.events.find((x) => x.eventKind === 'TERMINATION')).toMatchObject({ status: 'OPEN', terminationGround: 'MUTUAL_AGREEMENT', effectiveOn: todayPlus(-1) });
        expect(await reasonOf(terminate({ expectedVersion: at.version + 1 }))).toBe('ERP_HR_TERMINATION_RECORDED');
        expect(await endEmployment(ctx, e.id, { expectedVersion: at.version + 1 })).toMatchObject({
            status: 'ENDED', version: at.version + 2, can: { amend: false, correct: true },
        });
        expect(await rowOf('Employee', employeeId)).toBe(row);
        expect(await prisma.tenantMembership.findFirstOrThrow({ where: { id: membership.id } })).toEqual(membership);
        // Finished, the person may be employed again.
        expect((await searchHrPeople(ctx, 'Leaving'))[0]).toMatchObject({ employeeId, hasLiveEmployment: false });
    });

    it('time recorded after the last day, or a month approved for payroll, holds the change', async () => {
        const ctx = await f.ctxOf(fixturePeople.payroll);
        const e = await f.employ({ employeeId: await f.addEmployee('Busy Person'), startOn: todayPlus(-60) });
        const at = await getEmployment(ctx, e.id);
        const leave = (occurredOn: string) => terminateEmployment(ctx, e.id, { occurredOn, effectiveOn: occurredOn, terminationGround: 'EMPLOYEE_NOTICE', expectedVersion: at.version });
        const absence = await prisma.erpAbsence.create({
            data: {
                tenantId: f.tenantId, employmentId: e.id, absenceKind: 'UNPAID_LEAVE', startsOn: asDate(todayPlus(4)), endsOn: asDate(todayPlus(5)),
                workingDays: 1, requestedByUserId: fixturePeople.owner,
            },
        });
        expect(await reasonOf(leave(todayPlus(-1)))).toBe('ERP_HR_TIME_AFTER_END');
        await prisma.erpAbsence.update({
            where: { id: absence.id },
            data: { absenceStatus: 'CANCELLED', cancelledAt: new Date(), cancelledByUserId: fixturePeople.owner, version: { increment: 1 } },
        });
        const month = addCalendarDays(`${todayPlus(0).slice(0, 7)}-01`, -1).slice(0, 7);
        await prisma.erpTimeMonthApproval.create({
            data: { tenantId: f.tenantId, bookId: f.bookId, periodCode: month, revision: 1, contentHash: 'f'.repeat(64), approvedByUserId: fixturePeople.owner },
        });
        expect(await reasonOf(leave(`${month}-10`))).toBe('ERP_TIME_MONTH_APPROVED');
        const amend = (over: Partial<ContractTermsInput>) =>
            changeContract(ctx, e.id, { changeKind: 'AMENDMENT', expectedVersion: at.version, commandId: command(), terms: termsOf({ signedOn: `${month}-05`, ...over }) });
        expect(await reasonOf(amend({ effectiveFrom: `${month}-05`, dailyMinutes: 240 }))).toBe('ERP_TIME_MONTH_APPROVED');
        expect(await amend({ effectiveFrom: todayPlus(0), dailyMinutes: 240 })).toMatchObject({ version: at.version + 1 });
    });

    it('offers the books and the authorities in force to whoever keeps employments, by name only', async () => {
        const authorityId = await f.addAuthority();
        const shown = await readHrEmployers(await f.ctxOf(fixturePeople.owner));
        expect(shown.books).toEqual([{ id: f.bookId, code: 'HR1', entityLabel: 'HR fixture' }]);
        expect(shown.authorities).toContainEqual({ id: authorityId, representativeRef: 'MANDATE-HR/1', validTo: todayPlus(300) });
        expect((await readHrEmployers(await f.ctxOf(fixturePeople.owner), new Date(Date.now() + 2 * 365 * 86_400_000))).authorities).toEqual([]);
        expect(await reasonOf(readHrEmployers(await w.ctxOf(people.reader)))).toBe('ERP_HR_MANAGE_REQUIRED');
    });

    it('closing on the recorded last day asks for no month, and withdrawing the end does', async () => {
        const g = await openHrWorkspace(prisma, 'rec-close');
        try {
            const ctx = await g.ctxOf(await g.addMember('closer', Role.OWNER));
            const month = addCalendarDays(`${todayPlus(0).slice(0, 7)}-01`, -1).slice(0, 7);
            const lastDay = addCalendarDays(`${month}-01`, -1);
            const startOn = addCalendarDays(lastDay, -20);
            const approveMonth = () =>
                prisma.erpTimeMonthApproval.create({
                    data: { tenantId: g.tenantId, bookId: g.bookId, periodCode: month, revision: 1, contentHash: 'f'.repeat(64), approvedByUserId: ctx.userId as string },
                });
            const left = await g.employ({ employeeId: await g.addEmployee('Left Earlier'), startOn });
            const other = await g.employ({ employeeId: await g.addEmployee('Left As Well'), startOn });
            const end = async (id: string) =>
                terminateEmployment(ctx, id, { occurredOn: lastDay, effectiveOn: lastDay, terminationGround: 'MUTUAL_AGREEMENT', expectedVersion: (await getEmployment(ctx, id)).version });
            await end(left.id);
            const withdrawn = (await end(other.id)).events.find((x) => x.eventKind === 'TERMINATION');
            await approveMonth();
            // The month was approved knowing the last day, so closing changes nothing in it.
            expect(await endEmployment(ctx, left.id, { expectedVersion: (await getEmployment(ctx, left.id)).version })).toMatchObject({ status: 'ENDED' });
            // Without the end, the approved month would be missing this person's days.
            expect(await reasonOf(cancelEmploymentEvent(ctx, withdrawn?.id as string, { expectedVersion: withdrawn?.version as number }))).toBe('ERP_TIME_MONTH_APPROVED');
            expect(await getEmployment(ctx, other.id)).toMatchObject({ endedOn: lastDay, status: 'ACTIVE' });
        } finally {
            await g.cleanup();
        }
    });
});

describe('the audit trail', () => {
    it('records every change by id and number, and nothing personal', async () => {
        const rows = await prisma.auditLog.findMany({ where: { tenantId: { in: [w.tenantId, f.tenantId] } } });
        const actions = new Set(rows.map((r) => r.action));
        for (const a of [
            'ERP_EMPLOYMENT_OPENED', 'ERP_EMPLOYMENT_CANCELLED', 'ERP_EMPLOYMENT_STARTED', 'ERP_EMPLOYMENT_TERMINATION_RECORDED', 'ERP_EMPLOYMENT_ENDED',
            'ERP_EMPLOYMENT_ACCOUNT_LINKED', 'ERP_EMPLOYMENT_RESTRICTED', 'ERP_CONTRACT_VERSION_ADDED', 'ERP_STATUTORY_RECORD_SAVED', 'AUTHZ_DENIED',
        ]) expect(actions).toContain(a);
        const text = JSON.stringify(rows);
        // Each needle has a character no random id or hash holds, or is too long to turn up in one.
        const personal = [
            SALARY, '2917.45', '1850.00', '"1850"', IBAN, '•5678', '"5678"', 'Измислен', 'Друга', 'Synthetic', ' Person', 'Warehouse clerk',
            ...Array.from({ length: serial - 100 }, (_, i) => egnOf(101 + i)).flatMap((e) => [e, hashForLookup(`erp:personal-number:${e}`)]),
        ];
        expect(personal.filter((p) => text.includes(p))).toEqual([]);
        const tasks = JSON.stringify(await prisma.task.findMany({ where: { tenantId: { in: [w.tenantId, f.tenantId] } } }));
        expect(personal.filter((p) => tasks.includes(p))).toEqual([]);
    });
});
