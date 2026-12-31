/**
 * WHO REACHES A PAYROLL DECLARATION OVER HTTP (Inflect Business P24), against
 * the real database: every handler on disk under `declarations/` and
 * `filing-attempts/`, each asked with a request its own schema takes, so the
 * answer is the gate's. A workspace without ERP, an API key, somebody without
 * the payroll key, somebody without a role in payroll and another workspace's
 * owner naming the real records are all refused, and nothing is written.
 */
import { NextRequest } from 'next/server';
import { Role, type PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { openHrWorkspace, type HrWorkspace } from '../helpers/erp-hr-fixtures';
import { ROOT, session } from '../helpers/erp-hr-routes';
import { repoRelativeFiles } from '../helpers/repo-files';
import { generateApiKey } from '@/lib/auth/api-key-auth';

jest.mock('@/lib/auth', () => ({
    __esModule: true,
    ...jest.requireActual('@/lib/auth'),
    getSessionOrThrow: async () => ({ ...session, email: '', role: 'READER' }),
}));

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);

type Handler = (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;
const handlers = new Map<string, Handler>();
const AREAS = ['declarations', 'filing-attempts'];
const EVERY = ['erp.payroll_view', 'erp.bank_view', 'erp.treasury_view'] as const;
const HASH = 'a'.repeat(64);
const commandId = 'synthetic-command';

/** What each handler needs to be asked at all. A handler on disk and not here fails the first test. */
const asks = (id: Record<string, string>): Record<string, { query?: string; body?: unknown }> => {
    const month = { bookId: id.bookId, declarationKind: 'CONTRIBUTIONS', periodLabel: '2026-01' };
    const inMonth = `?bookId=${id.bookId}&declarationKind=CONTRIBUTIONS&periodLabel=2026-01`;
    const version = { expectedVersion: 1 };
    return {
        'GET declarations': { query: `?bookId=${id.bookId}` },
        'POST declarations': { body: { ...month, commandId } },
        'GET declarations/choices': { query: `?bookId=${id.bookId}` },
        'GET declarations/month': { query: inMonth },
        'GET declarations/employer': { query: `?bookId=${id.bookId}` },
        'PUT declarations/employer': { body: { bookId: id.bookId, activityRow: '62', expectedVersion: null } },
        'GET declarations/names/[employmentId]': {},
        'PUT declarations/names/[employmentId]': { body: { familyName: 'Измислен', initials: 'И', expectedVersion: null } },
        'GET declarations/disputes': { query: inMonth },
        'POST declarations/disputes': { body: { ...month, openCode: 'RESULT_UNCLEAR' } },
        'POST declarations/disputes/[disputeId]/close': { body: { ...version, closeCode: 'RECONCILED', note: 'Synthetic.' } },
        'GET declarations/[declarationId]': {},
        'GET declarations/[declarationId]/records/[recordId]': {},
        'GET declarations/[declarationId]/control-sheet': { query: '?form=D1' },
        'GET declarations/[declarationId]/file': {},
        'GET declarations/[declarationId]/payments': {},
        'POST declarations/[declarationId]/payments': { body: { commandId } },
        'POST declarations/[declarationId]/submit': { body: version },
        'POST declarations/[declarationId]/approve': { body: { ...version, contentHash: HASH, acceptedWarnings: [] } },
        'POST declarations/[declarationId]/discard': { body: { ...version, discardCode: 'PREPARED_IN_ERROR' } },
        'POST declarations/[declarationId]/attempts': { body: { authorityId: id.authorityId, ownerUserId: id.ownerUserId, commandId } },
        'POST filing-attempts/handoff': { body: { attempts: [{ attemptId: id.attemptId, ...version }], commandId } },
        'POST filing-attempts/[attemptId]/steps': { body: { step: 'UNCERTAIN', ...version, code: 'PORTAL_NO_ANSWER', commandId } },
        'POST filing-attempts/[attemptId]/protocols': { body: { contentBase64: 'U3ludGhldGlj', mediaType: 'text/plain' } },
        'GET filing-attempts/[attemptId]/protocols/[protocolId]': {},
    };
};

let w: HrWorkspace;
let other: HrWorkspace;
let off: HrWorkspace;
let boss = '';
let ids: Record<string, string>;

async function ask(as: string, slug: string, name: string, bearer?: string) {
    Object.assign(session, { userId: as, tenantId: slug });
    const [method, path] = name.split(' ');
    const params: Record<string, string> = { tenantSlug: slug };
    const tail = path.replace(/\[(\w+)\]/g, (_, p: string) => (params[p] = ids[p]));
    const { query = '', body = {} } = asks(ids)[name];
    const req = new NextRequest(`http://localhost/api/t/${slug}/erp/hr/${tail}${query}`, {
        method, headers: { 'content-type': 'application/json', ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) }, ...(method === 'GET' ? {} : { body: JSON.stringify(body) }),
    });
    const res = await handlers.get(name)!(req, { params: Promise.resolve(params) });
    const text = await res.text();
    const json = (res.headers.get('content-type')?.includes('json') ? JSON.parse(text) : {}) as { error?: { details?: { reason?: string } } };
    return { status: res.status, said: `${res.status} ${json.error?.details?.reason ?? ''}`.trim(), text };
}
/** What each handler answered, by its name. */
async function sweep(as: string, slug: string, bearer?: string): Promise<Record<string, string>> {
    const got: Record<string, string> = {};
    for (const name of handlers.keys()) got[name] = (await ask(as, slug, name, bearer)).said;
    return got;
}
const all = (said: string, except: Record<string, string> = {}) => Object.fromEntries([...handlers.keys()].map((name) => [name, except[name] ?? said]));
const written = async (tenantId: string) => {
    const where = { where: { tenantId } };
    return Promise.all([
        prisma.erpDeclaration.findMany(where), prisma.erpDeclarationAttempt.findMany(where), prisma.erpDeclarationAttemptEvent.count(where), prisma.erpDeclarationDispute.findMany(where),
        prisma.erpDeclarationProtocol.count(where), prisma.erpDeclarationEmployerDetail.count(where), prisma.erpInsuredPersonDetail.count(where), prisma.erpPaymentObligation.count(where),
    ]);
};

beforeAll(async () => {
    for (const file of repoRelativeFiles().filter((f) => AREAS.some((a) => f.startsWith(`${ROOT}${a}/`)) && f.endsWith('/route.ts'))) {
        const path = file.slice(ROOT.length, -'/route.ts'.length);
        const mod = (await import(`@/app/api/t/[tenantSlug]/erp/hr/${path}/route`)) as Record<string, unknown>;
        for (const method of ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']) if (typeof mod[method] === 'function') handlers.set(`${method} ${path}`, mod[method] as Handler);
    }
    w = await openHrWorkspace(prisma, 'decl-http');
    other = await openHrWorkspace(prisma, 'decl-http-other');
    off = await openHrWorkspace(prisma, 'decl-http-off', { erpOff: true });
    boss = await w.addMember('boss', Role.OWNER, [...EVERY]);
    const employment = await w.employ({ employeeId: await w.addEmployee('Synthetic Declared'), startOn: '2026-01-01' });
    ids = {
        bookId: w.bookId, employmentId: employment.id, authorityId: await w.addAuthority('SOCIAL_INSURANCE_DECLARATION'), ownerUserId: boss,
        ...Object.fromEntries(['declarationId', 'recordId', 'attemptId', 'protocolId', 'disputeId'].map((k) => [k, `${k.slice(0, 6)}-${w.tenantId}`.slice(0, 40)])),
    };
    const at = new Date('2026-02-01T00:00:00Z');
    const base = { tenantId: w.tenantId };
    const month = { bookId: w.bookId, declarationKind: 'CONTRIBUTIONS', periodLabel: '2026-01' } as const;
    await prisma.$transaction(async (tx) => {
        // The subject is who reaches a record, not how one comes to be.
        await tx.$executeRaw`SET LOCAL session_replication_role = replica`;
        await tx.erpDeclaration.create({ data: {
            ...base, ...month, id: ids.declarationId, commandId: 'made', commandHash: 'h', sequence: 1, declarationStatus: 'DRAFT', dueOn: at, sourceHash: HASH, contentHash: HASH, rulesCode: 'R/1', rulesHash: HASH,
            sourceRunIds: [], peopleCount: 1, recordCount: 1, columnCount: 0, findingsJson: [], blockerCount: 0, warningCodes: [], acceptedWarnings: [], preparedByUserId: boss,
        } });
        await tx.erpDeclarationRecord.create({ data: { ...base, id: ids.recordId, declarationId: ids.declarationId, employmentId: employment.id, recordPosition: 1, recordCode: 'INITIAL', recordPayload: '{}', recordHash: HASH, recordKeyHash: HASH, resultCodes: [] } });
        await tx.erpDeclarationDispute.create({ data: { ...base, ...month, id: ids.disputeId, openCode: 'RESULT_UNCLEAR', openedByUserId: boss } });
        await tx.erpDeclarationAttempt.create({ data: {
            ...base, id: ids.attemptId, bookId: w.bookId, commandId: 'made', commandHash: 'h', attemptService: 'NAP_D1', declarationId: ids.declarationId, attemptNo: 1, attemptStatus: 'READY', contentHash: HASH,
            adapterCode: 'NAP_PORTAL/1', attemptChannel: 'PORTAL_HANDOFF', ownerUserId: boss, authorityId: ids.authorityId, createdByUserId: boss,
        } });
        await tx.erpDeclarationProtocol.create({ data: { ...base, id: ids.protocolId, attemptId: ids.attemptId, protocolSha256: HASH, protocolMediaType: 'text/plain', byteLength: 3, protocolBase64: 'YWJj', recordedByUserId: boss } });
    });
});

afterAll(async () => {
    const mine = { where: { tenantId: w.tenantId } };
    await prisma.tenantApiKey.deleteMany(mine);
    await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SET LOCAL session_replication_role = replica`;
        await tx.erpDeclarationProtocol.deleteMany(mine);
        await tx.erpDeclarationAttempt.deleteMany(mine);
        await tx.erpDeclarationDispute.deleteMany(mine);
        await tx.erpDeclarationRecord.deleteMany(mine);
        await tx.erpDeclaration.deleteMany(mine);
    });
    for (const x of [w, other, off]) await x.cleanup();
    await prisma.$disconnect();
});

it('asks every handler on disk', () => {
    expect(handlers.size).toBeGreaterThan(20);
    expect(Object.keys(asks(ids)).sort()).toEqual([...handlers.keys()].sort());
});

it('is not there in a workspace without ERP, for an owner holding every key', async () => {
    expect(await sweep(await off.addMember('boss', Role.OWNER, [...EVERY]), off.tenantId)).toEqual(all('404 MODULE_NOT_GRANTED'));
});

it('shows and gives nothing to an API key, whoever made it', async () => {
    const key = generateApiKey();
    await prisma.tenantApiKey.create({ data: { tenantId: w.tenantId, name: 'synthetic', keyPrefix: key.keyPrefix, keyHash: key.keyHash, scopes: ['*'], createdById: boss } });
    const before = await written(w.tenantId);
    const got = await sweep('', w.tenantId, key.plaintext);
    expect(Object.entries(got).filter(([, said]) => !said.startsWith('403'))).toEqual([]);
    expect(await written(w.tenantId)).toEqual(before);
});

it('takes the payroll key beside the role, and the role beside the key', async () => {
    const before = await written(w.tenantId);
    expect(await sweep(await w.addMember('no-pay', Role.OWNER, ['erp.bank_view', 'erp.treasury_view', 'erp.medical_view']), w.tenantId)).toEqual(all('403 ERP_PAYROLL_VIEW_REQUIRED'));
    const reader = await sweep(await w.addMember('reader', Role.READER, [...EVERY]), w.tenantId);
    expect(Object.entries(reader).filter(([, said]) => !said.startsWith('403'))).toEqual([]);
    // Amounts to pay take the treasury key too, and proposing them the bank key.
    const payments = ['GET declarations/[declarationId]/payments', 'POST declarations/[declarationId]/payments'];
    const noTreasury = await w.addMember('no-treasury', Role.OWNER, ['erp.payroll_view', 'erp.bank_view']);
    for (const name of payments) expect([name, (await ask(noTreasury, w.tenantId, name)).said]).toEqual([name, '403 ERP_TREASURY_VIEW_REQUIRED']);
    const noBank = await w.addMember('no-bank', Role.OWNER, ['erp.payroll_view', 'erp.treasury_view']);
    expect((await ask(noBank, w.tenantId, payments[1])).said).toBe('403 ERP_BANK_VIEW_REQUIRED');
    expect(await written(w.tenantId)).toEqual(before);
});

it('finds nothing of it for another workspace\'s owner, here or in their own', async () => {
    const stranger = await other.addMember('boss', Role.OWNER, [...EVERY]);
    const before = [await written(w.tenantId), await written(other.tenantId)];
    const here = await sweep(stranger, w.tenantId);
    expect(Object.entries(here).filter(([, said]) => !/^40[34]/.test(said))).toEqual([]);
    for (const name of handlers.keys()) {
        const a = await ask(stranger, other.tenantId, name);
        // НАП's own file is refused before any record is read, whoever's it is.
        expect([name, a.said]).toEqual([name, name.endsWith('/file') ? '409 ERP_DECLARATION_LAYOUT_NOT_PINNED' : expect.stringMatching(/^404/)]);
        expect([name, Object.values(ids).filter((id) => a.text.includes(id))]).toEqual([name, []]);
    }
    expect([await written(w.tenantId), await written(other.tenantId)]).toEqual(before);
});

it('answers its own owner, so a refusal above is about who asked', async () => {
    const got = Object.fromEntries(await Promise.all([...handlers.keys()].filter((n) => n.startsWith('GET')).map(async (name) => [name, (await ask(boss, w.tenantId, name)).status])));
    expect(Object.entries(got).filter(([, status]) => status === 403 || status === 404)).toEqual([]);
});
