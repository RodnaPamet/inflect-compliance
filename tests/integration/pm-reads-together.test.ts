/**
 * The reads of one screen in one request (`GET pm/together`; load, H8), against a real
 * database and through the routes' own handlers.
 *
 * It saves asking who is asking, and nothing else may differ. So every read on the list is
 * asked alone and together, by an Owner, a reader, a guest in one project and a stranger to
 * the module's private project, and each answer, refusals included, has to be the same.
 */
const mockSession = jest.fn();
jest.mock('@/lib/auth', () => ({ __esModule: true, ...jest.requireActual('@/lib/auth'), getSessionOrThrow: (...a: unknown[]) => mockSession(...a) }));
jest.mock('@/app-layer/jobs/queue', () => ({ ...jest.requireActual('@/app-layer/jobs/queue'), enqueue: async () => ({ id: 'job' }) }));

import { randomUUID } from 'node:crypto';
import path from 'node:path';

import type { PrismaClient } from '@prisma/client';
import { NextRequest } from 'next/server';

import type { RequestContext } from '@/app-layer/types';
import { createPage } from '@/app-layer/usecases/pm/page';
import { createProject } from '@/app-layer/usecases/pm/project';
import { makeProjectPrivate } from '@/app-layer/usecases/pm/project-access';
import { createWorkItem } from '@/app-layer/usecases/pm/work-item';
import { addComment } from '@/app-layer/usecases/pm/work-item-collab';
import { PM_GUEST_LEVELS } from '@/lib/modules/pm/contract/guest-routes';
import { READS_TOGETHER, READS_TOGETHER_MAX, type AnswersTogether } from '@/lib/modules/pm/contract/reads-together';
import { PM_READS_TOGETHER_LIMIT } from '@/lib/security/rate-limit';
import { clearAllRateLimits } from '@/lib/security/rate-limit-middleware';

import { prismaTestClient } from '../helpers/db';
import { PmAnalyticsWorld } from '../helpers/pm-analytics-world';
import { clearProjects } from '../helpers/pm-holdings';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(300_000);

type Handler = (req: NextRequest, args: { params: Promise<Record<string, string>> }) => Promise<Response>;
const ROUTES = path.join(process.cwd(), 'src/app/api/t/[tenantSlug]/pm');

describeFn('the reads of a screen in one request', () => {
    const prisma: PrismaClient = prismaTestClient();
    const w = new PmAnalyticsWorld(prisma, 'pm-together');
    /** The ids each folder's parameter takes, by the project they are of. */
    const of = {} as Record<'bridge' | 'tower', Record<string, string>>;
    let owner: RequestContext;

    const handlerOf = async (route: string) => ((await import(path.join(ROUTES, route, 'route.ts'))) as { GET: Handler }).GET;
    const as = (who: string) => mockSession.mockResolvedValue({ userId: w.users[who]!, user: { id: w.users[who]! } });
    const requestOf = (at: string, headers: Record<string, string> = {}) => new NextRequest(`http://localhost/api/t/${w.tenantId}/pm/${at}`, { headers: { 'x-request-id': randomUUID(), 'sec-fetch-site': 'same-origin', ...headers } });

    /** A read's path below `pm/` for the records of one project. */
    const pathOf = (route: string, where: keyof typeof of) => {
        const filled = route.replaceAll(/\[(\w+)\]/g, (_m, name: string) => of[where][name]!);
        if (route === 'work-items/refs') return `${filled}?ids=${of[where].workItemId}`;
        if (route === 'pages') return `${filled}?projectId=${of[where].projectId}`;
        return route === 'inbox' ? `${filled}?view=all` : filled;
    };
    async function alone(who: string, route: string, where: keyof typeof of) {
        as(who);
        const res = await (await handlerOf(route))(requestOf(pathOf(route, where)), { params: Promise.resolve({ tenantSlug: w.tenantId, ...of[where] }) });
        return { status: res.status, body: (await res.json()) as unknown };
    }
    async function together(who: string, reads: readonly string[], headers?: Record<string, string>) {
        as(who);
        const res = await (await handlerOf('together'))(requestOf(`together?${reads.map((r) => `read=${encodeURIComponent(r)}`).join('&')}`, headers), { params: Promise.resolve({ tenantSlug: w.tenantId }) });
        return { status: res.status, body: (await res.json()) as AnswersTogether & { error?: { code: string; details?: { reason?: string } } } };
    }
    /** An error names its request, and each request has its own name. */
    const withoutRequest = (answer: unknown) => JSON.parse(JSON.stringify(answer, (key, value: unknown) => (key === 'requestId' ? undefined : value))) as unknown;

    beforeAll(async () => {
        await w.open();
        owner = w.as('owner');
        await prisma.tenantGuestSettings.create({ data: { tenantId: w.tenantId, guestsOn: true, levels: [...PM_GUEST_LEVELS] } });
        await prisma.tenantModuleRole.deleteMany({ where: { tenantId: w.tenantId } });
        for (const [name, keyPrefix] of [['bridge', 'BRG'], ['tower', 'TWR']] as const) {
            const projectId = (await createProject(owner, { teamId: w.teamId, name: `The ${name}`, keyPrefix })).id;
            const made = await createWorkItem(owner, { projectId, typeId: w.typeId, title: `Pour the ${name}` } as never);
            await addComment(owner, made.id, { body: `Said of the ${name}` } as never);
            of[name] = { projectId, workItemId: made.id, key: made.key, pageId: (await createPage(owner, { projectId, title: `${name} log` })).id };
        }
        await makeProjectPrivate(owner, of.tower.projectId!, { userIds: [w.users.owner!] });
        await w.addMember('outsider', 'PROJECT_GUEST', 'Guest of the bridge');
        await prisma.projectMember.create({ data: { tenantId: w.tenantId, projectId: of.bridge.projectId!, userId: w.users.outsider!, addedById: w.users.owner!, guestLevel: 'READ' } });
    });
    beforeEach(() => clearAllRateLimits());
    afterAll(async () => {
        await clearProjects(w);
        await w.close();
    });

    it.each(['owner', 'viewer', 'outsider'])('answers each read as its own route answers it, for %s', async (who) => {
        const seen = new Set<number>();
        for (const where of ['bridge', 'tower'] as const) {
            const expected = [];
            for (const route of READS_TOGETHER) expected.push({ route, ...(await alone(who, route, where)) });
            const got: unknown[] = [];
            for (let from = 0; from < READS_TOGETHER.length; from += READS_TOGETHER_MAX) {
                const { status, body } = await together(who, READS_TOGETHER.slice(from, from + READS_TOGETHER_MAX).map((route) => pathOf(route, where)));
                expect(status).toBe(200);
                got.push(...body.answers);
            }
            expect(got.map((answer, i) => ({ route: READS_TOGETHER[i], ...(withoutRequest(answer) as object) }))).toEqual(expected.map(withoutRequest));
            for (const { status } of expected) seen.add(status);
            if (where === 'tower' && who !== 'owner') expect(JSON.stringify(got)).not.toMatch(/The tower|Pour the tower|Said of the tower|TWR-/);
        }
        // Not a comparison of refusals with refusals, nor of nothing but good answers: the tower is private.
        expect(seen.has(200)).toBe(true);
        expect(seen.has(404)).toBe(true);
    });

    it('keeps a refused read’s own answer beside the others’', async () => {
        const { body } = await together('viewer', ['labels', `work-items/${of.tower.workItemId}`, 'teams']);
        expect(body.answers.map((a) => a?.status)).toEqual([200, 404, 200]);
        expect(JSON.stringify(body.answers[1])).not.toContain('tower');
    });

    it('leaves to its own request what it does not carry', async () => {
        const { status, body } = await together('owner', ['search?q=pour', 'labels', '../labels', 'work-items/deleted', 'together?read=labels', 'work-items/refs/x']);
        expect(status).toBe(200);
        expect(body.answers.map((a) => a && a.status)).toEqual([null, 200, null, null, null, null]);
    });

    it('is for a person with some reads and not too many', async () => {
        expect((await together('owner', [])).status).toBe(400);
        expect((await together('owner', Array<string>(READS_TOGETHER_MAX + 1).fill('labels'))).status).toBe(400);
        expect((await together('owner', Array<string>(READS_TOGETHER_MAX).fill('labels'))).status).toBe(200);
    });

    it('charges a person by the number of reads, all or nothing', async () => {
        process.env.RATE_LIMIT_ENABLED = '1';
        try {
            const full = Array<string>(READS_TOGETHER_MAX).fill('labels');
            const fits = Math.floor(PM_READS_TOGETHER_LIMIT.maxAttempts / READS_TOGETHER_MAX);
            for (let i = 0; i < fits; i += 1) expect((await together('owner', full)).status).toBe(200);
            const left = PM_READS_TOGETHER_LIMIT.maxAttempts - fits * READS_TOGETHER_MAX;
            const refused = await together('owner', Array<string>(left + 1).fill('labels'));
            expect({ status: refused.status, code: refused.body.error?.code }).toEqual({ status: 429, code: 'RATE_LIMITED' });
            // Somebody else of the same office has their own.
            expect((await together('viewer', full)).status).toBe(200);
        } finally {
            delete process.env.RATE_LIMIT_ENABLED;
        }
    });

    it('asks who is asking once, however many reads it carries', async () => {
        const asked = async (reads: string[]) => {
            const spy = jest.spyOn(jest.requireActual<{ default: PrismaClient }>('@/lib/prisma').default.tenantMembership, 'findUnique');
            await together('owner', reads);
            const calls = spy.mock.calls.length;
            spy.mockRestore();
            return calls;
        };
        const one = await asked(['labels']);
        expect(await asked(['labels', 'teams', 'cycles', 'views', 'work-item-types'])).toBe(one);
    });

    it('goes through one transaction, and a read that is refused costs the next one a new one', async () => {
        const opened = async (reads: string[]) => {
            const spy = jest.spyOn(jest.requireActual<{ prismaRead: PrismaClient }>('@/lib/prisma').prismaRead, '$transaction');
            const { body } = await together('viewer', reads);
            const calls = spy.mock.calls.length;
            spy.mockRestore();
            return { calls, statuses: body.answers.map((a) => a?.status) };
        };
        const item = `work-items/${of.bridge.workItemId}`;
        expect(await opened([item, `${item}/comments`, `${item}/time`, `${item}/watchers`, 'labels', 'members'])).toEqual({ calls: 1, statuses: Array<number>(6).fill(200) });
        expect(await opened(['labels', `work-items/${of.tower.workItemId}`, 'teams'])).toEqual({ calls: 2, statuses: [200, 404, 200] });
    });

    it('holds one connection at a time: a refusal is recorded once the shared transaction has ended', async () => {
        const { default: client } = jest.requireActual<{ default: PrismaClient }>('@/lib/prisma');
        const transaction = client.$transaction.bind(client) as (...a: unknown[]) => Promise<unknown>;
        let open = 0;
        let most = 0;
        const spy = jest.spyOn(client, '$transaction').mockImplementation((async (...a: unknown[]) => {
            most = Math.max(most, (open += 1));
            return transaction(...a).finally(() => (open -= 1));
        }) as never);
        const denied = { tenantId: w.tenantId, action: 'AUTHZ_DENIED' };
        const before = await prisma.auditLog.count({ where: denied });
        const { body } = await together('viewer', ['labels', 'delegates', 'teams']);
        spy.mockRestore();
        expect(body.answers.map((a) => a?.status)).toEqual([200, 403, 200]);
        expect(await prisma.auditLog.count({ where: denied })).toBe(before + 1);
        expect(most).toBe(1);
    });
});
