/**
 * Settings, AI use (Islestone module 8.1c), on real rows with row-level security live:
 *
 *   - the page's months, by kind and by project; a project the reader does not see, a
 *     deleted one and those past the list are in one line, with no name and no count of
 *     projects; whoever may not read the module's settings reads nothing;
 *   - a question through the module's door is in it a moment later;
 *   - with a stand-in amount: the question that reaches it is answered, the next is
 *     refused before a fact is read, the button stays, those who look after the module
 *     hear once, and what people do without a model goes on. Today nobody has one.
 */
import type { PrismaClient } from '@prisma/client';

import { _resetForTesting as forgetEarlierQuestions } from '@/app-layer/ai/risk-assessment/rate-limiter';
import { getAiUse, tellOfAiUse } from '@/app-layer/usecases/pm/ai-use';
import { askOfModel } from '@/app-layer/usecases/pm/ask-of-model';
import { createProject, deleteProject } from '@/app-layer/usecases/pm/project';
import { makeProjectPrivate } from '@/app-layer/usecases/pm/project-access';
import { questionOffer } from '@/app-layer/usecases/pm/question-offer';
import { createWorkItem } from '@/app-layer/usecases/pm/work-item';
import type { ModuleQuestion } from '@/lib/modules/question-types';
import { logger } from '@/lib/observability/logger';
import { AI_USE_PROJECTS } from '@/lib/pm/ai-use/types';

import { prismaTestClient } from '../helpers/db';
import { withAiAllowance } from '../helpers/module-ai-allowance';
import { ModuleAiRows } from '../helpers/module-ai-rows';
import { withModuleOnSale } from '../helpers/module-on-sale';
import { claimsJson, moduleQuestionFixture, scriptedModel } from '../helpers/module-question-fixture';
import { PmAnalyticsWorld } from '../helpers/pm-analytics-world';
import { DB_AVAILABLE } from './db-helper';

let mockMode: 'SAAS' | 'SELFHOSTED' = 'SELFHOSTED';
jest.mock('@/lib/billing/billing-mode', () => ({ getBillingMode: () => mockMode }));

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);

const at = (iso: string) => new Date(`${iso}Z`);
const NOW = at('2027-01-20T12:00:00');
const NOTHING = { count: 0, tokens: 0 };

const FACTS = jest.fn(async () => [{ ref: 'figures', values: { done: 3 } }]);
const QUESTION: ModuleQuestion<object> = { name: 'pm-made-up', keys: ['pm.view'], parts: ['SUMMARY'], limits: { facts: 5, claims: 5, claimChars: 200 }, facts: FACTS };
const ENV = { AI_MODULE_QUESTIONS: '1', ANTHROPIC_API_KEY: 'sk-test-only' };
const saved = Object.fromEntries(Object.keys(ENV).map((k) => [k, process.env[k]]));

describeFn('the AI the module used', () => {
    const w = new PmAnalyticsWorld(prisma, 'pm-aiu');
    const other = new PmAnalyticsWorld(prismaTestClient(), 'pm-aio');
    let here: ModuleAiRows;
    let there: ModuleAiRows;
    let organizationId = '';
    const read = (key: 'owner' | 'admin' = 'owner', now = NOW) => getAiUse(w.as(key), now);
    const bells = () => prisma.notification.findMany({ where: { tenantId: w.tenantId, dedupeKey: { startsWith: 'MODULE_AI_NEAR_LIMIT:' } }, orderBy: { userId: 'asc' } });

    beforeAll(async () => {
        await w.open();
        await other.open();
        process.env.MODULE_PREVIEW_PM_TENANTS = `${w.tenantId},${other.tenantId}`;
        organizationId = (await prisma.tenant.findUniqueOrThrow({ where: { id: w.tenantId }, select: { organizationId: true } })).organizationId!;
        here = new ModuleAiRows(prisma, w.tenantId, w.users.owner!);
        there = new ModuleAiRows(prisma, other.tenantId, other.users.owner!);
        await makeProjectPrivate(w.as('owner'), w.otherProjectId, { userIds: [] });
    });

    beforeEach(async () => {
        mockMode = 'SELFHOSTED';
        await here.clear();
        await there.clear();
        await prisma.notification.deleteMany({ where: { tenantId: w.tenantId } });
    });

    afterAll(async () => {
        await here.close();
        await there.close();
        await prisma.organizationModuleSeat.deleteMany({ where: { organizationId } });
        await prisma.organizationModuleSubscription.deleteMany({ where: { organizationId } });
        await other.close();
        await w.close();
    });

    it('is told by month, by kind and by project, and a private project only to whoever sees it', async () => {
        await here.run(at('2027-01-05T09:00:00'), 100, { group: w.projectId });
        await here.run(at('2027-01-06T09:00:00'), 50, { group: w.projectId });
        await here.run(at('2027-01-06T09:00:00'), 700, { group: w.otherProjectId });
        await here.answer(at('2027-01-08T09:00:00'), 900, 80);
        await here.answer(at('2027-01-08T10:00:00'), 20, 0, 'module-answer:pm-request-triage');
        await here.run(at('2026-12-31T23:59:59.999'), 5, { group: w.projectId });
        // Another workspace's, of a project with an id of ours: it has nothing to do with this one.
        await there.run(at('2027-01-05T09:00:00'), 9_999, { group: w.projectId });

        const platform = { id: w.projectId, name: 'Platform', keyPrefix: 'PLT', isPrivate: false };
        const mobile = { id: w.otherProjectId, name: 'Mobile', keyPrefix: 'MOB', isPrivate: true };
        const january = { month: '2027-01', tokens: 1_850, runs: { count: 3, tokens: 850 }, answers: { count: 2, tokens: 1_000 } };
        const december = { month: '2026-12', tokens: 5, runs: { count: 1, tokens: 5 }, answers: NOTHING, projects: [{ ...platform, count: 1, tokens: 5 }], otherProjects: null };
        const november = { month: '2026-11', tokens: 0, runs: NOTHING, answers: NOTHING, projects: [], otherProjects: null };
        expect(await read()).toEqual({
            limit: null,
            months: [{ ...january, projects: [{ ...mobile, count: 1, tokens: 700 }, { ...platform, count: 2, tokens: 150 }], otherProjects: null }, december, november],
        });
        // An Admin who is not in the private project: the same sums, and a line without a name.
        const admins = await read('admin');
        expect(admins).toEqual({
            limit: null,
            months: [{ ...january, projects: [{ ...platform, count: 2, tokens: 150 }], otherProjects: { count: 1, tokens: 700 } }, december, november],
        });
        expect(JSON.stringify(admins)).not.toMatch(new RegExp(`Mobile|MOB|${w.otherProjectId}`));
    });

    it('puts a deleted project, and those past the list, in the line of the others', async () => {
        const owner = w.as('owner');
        const gone = await createProject(owner, { teamId: w.teamId, name: 'Gone', keyPrefix: 'GON' });
        await here.run(at('2027-01-05T09:00:00'), 1_000_000, { group: gone.id });
        await deleteProject(owner, gone.id);
        // guardrail-allow: n+1 — a list longer than the page shows, one project after another.
        for (let i = 0; i < AI_USE_PROJECTS + 2; i++) {
            const { id } = await createProject(owner, { teamId: w.teamId, name: `Many ${i}`, keyPrefix: `MN${String.fromCharCode(65 + i)}` });
            await here.run(at('2027-01-05T09:00:00'), 10 + i, { group: id });
        }
        const [january] = (await read()).months;
        expect(january!.projects.map((p) => p.tokens)).toEqual(Array.from({ length: AI_USE_PROJECTS }, (_, i) => 10 + AI_USE_PROJECTS + 1 - i));
        expect(january!.otherProjects).toEqual({ count: 3, tokens: 1_000_000 + 10 + 11 });
        expect(january!.runs.count).toBe(AI_USE_PROJECTS + 3);
        expect(JSON.stringify(january)).not.toContain('Gone');
    });

    it.each(['member', 'viewer', 'guest'])('is refused to a %s of the module', async (key) => {
        await expect(getAiUse(w.as(key), NOW)).rejects.toMatchObject({ status: 403 });
    });

    describe('a question through the door', () => {
        const files = moduleQuestionFixture(QUESTION);
        let model: ReturnType<typeof scriptedModel>;
        const owner = () => w.as('owner');
        const ask = (ctx = owner()) => askOfModel(ctx, QUESTION, {}, { language: 'en' });
        const used = async () => (await getAiUse(owner())).months[0]!;

        beforeEach(() => {
            Object.assign(process.env, ENV);
            forgetEarlierQuestions();
            FACTS.mockClear();
            // It takes 1,000 tokens in and 80 out.
            model = scriptedModel(() => claimsJson({ part: 'SUMMARY', text: '3 items were finished.', facts: ['f1'] }));
        });
        afterEach(() => model.restore());
        afterAll(async () => {
            files.restore();
            for (const [k, v] of Object.entries(saved)) {
                if (v === undefined) delete process.env[k];
                else process.env[k] = v;
            }
        });

        it('is counted a moment later, a dropped answer too, and nobody is told or stopped today', async () => {
            // Two seats, of the two who are told of it: whoever has none is told nothing (tests/integration/pm-people-without-seat.test.ts).
            await prisma.organizationModuleSubscription.create({ data: { organizationId, offer: 'PM', provider: 'OPERATOR', status: 'ACTIVE', seats: 2, lastEventAt: new Date() } });
            await prisma.organizationModuleSeat.createMany({ data: [w.users.owner!, w.users.admin!].map((userId) => ({ organizationId, module: 'PM' as const, state: 'CLAIMED' as const, userId, claimedAt: new Date() })) });
            await here.run(new Date(), 5_000_000, { group: w.projectId });
            mockMode = 'SAAS';
            await withModuleOnSale('PM', async () => {
                await ask();
                model.restore();
                model = scriptedModel(() => claimsJson({ part: 'SUMMARY', text: '9 items were finished.', facts: ['f1'] }));
                await expect(ask()).rejects.toMatchObject({ details: { reason: 'AI_ANSWER_NOT_SUPPORTED' } });
                expect((await used()).answers).toEqual({ count: 2, tokens: 2_160 });
                expect((await getAiUse(owner())).limit).toBeNull();
            });
            expect(await bells()).toEqual([]);
        });

        it('that reaches the amount is answered, and the next waits for the next month', async () => {
            mockMode = 'SAAS';
            await withModuleOnSale('PM', () => withAiAllowance('PM', 1_000, async () => {
                await ask();
                expect(await bells()).toEqual([]);
                expect((await getAiUse(owner())).limit).toMatchObject({ used: 1_080, allowance: 2_000, standing: 'FREE' });
                // It is let in with 1,080 of 2,000 used and leaves 2,160: what was begun is finished.
                expect((await ask()).claims).toHaveLength(1);
                const now = new Date();
                const renewsAt = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString();
                expect((await getAiUse(owner())).limit).toEqual({ used: 2_160, allowance: 2_000, standing: 'USED_UP', renewsAt });
                expect((await bells()).map((b) => b.userId).sort()).toEqual([w.users.owner, w.users.admin].sort());

                FACTS.mockClear();
                model.sent.length = 0;
                await expect(ask()).rejects.toMatchObject({ status: 409, details: { reason: 'AI_MONTH_USED_UP' }, message: expect.stringMatching(/from the first day of next month \(UTC\)\.$/) });
                expect(FACTS).not.toHaveBeenCalled();
                expect(model.sent).toHaveLength(0);
                // The button does not come and go: pressed, it says so.
                expect(await questionOffer(owner(), QUESTION)).toEqual({ ask: true });
                expect(await bells()).toHaveLength(2);
                // What people do themselves does not ask.
                await expect(createWorkItem(owner(), { projectId: w.projectId, typeId: w.typeId, title: 'By hand' })).resolves.toMatchObject({ title: 'By hand' });
            }));
        });

        it('is answered though nobody could be told', async () => {
            mockMode = 'SAAS';
            const warned = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);
            const broken = jest.spyOn(jest.requireActual<typeof import('@/lib/prisma')>('@/lib/prisma').prisma.notification, 'createMany').mockRejectedValue(new Error('no room'));
            try {
                await withModuleOnSale('PM', () => withAiAllowance('PM', 500, async () => {
                    expect((await ask()).claims).toHaveLength(1);
                    expect(broken).toHaveBeenCalled();
                    expect(warned).toHaveBeenCalledWith(expect.stringContaining('nobody could be told'), expect.objectContaining({ component: 'pm-ai-use' }));
                }));
            } finally {
                broken.mockRestore();
                warned.mockRestore();
            }
            // The next look tells them.
            await withModuleOnSale('PM', () => withAiAllowance('PM', 500, () => tellOfAiUse(owner())));
            expect(await bells()).toHaveLength(2);
        });
    });
});
