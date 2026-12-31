/**
 * AN AGENT DRAFTS AN ANSWER, FROM THE QUESTION TO THE POSTED COMMENT (Islestone
 * module 7.8b).
 *
 * Real database, real tools, funnel, content guard, Tool Runner, assistant,
 * worker's body, rule engine and `/api/mcp`; the model is a script on the wire
 * (`tests/helpers/scripted-model.ts`). The skill is the one the repository ships,
 * read from a copy: without a record, as it is committed, or with answers written
 * by hand (`tests/helpers/pm-answer-cases.ts`) in place of a paid run's.
 *
 *   1. AS COMMITTED the tool is on no list and answers no call, and a question
 *      handed over by a rule still ends in words.
 *   2. OPEN, a model that finds things only by words and only sends the ids it was
 *      given drafts an answer, handed the question or asked by a person. It never
 *      has `pm_find_related`: that search is a help and no condition.
 *   3. WHERE THERE IS NO SOURCE nothing is proposed, and the run's own report says so.
 *   4. NOBODY ELSE'S: another workspace's record, a key without the scope, a
 *      workspace without the module.
 */
import type { PrismaClient } from '@prisma/client';
import { NextRequest } from 'next/server';

const mockQueue: Array<{ name: string; data: unknown }> = [];
jest.mock('@/app-layer/jobs/queue', () => ({
    ...jest.requireActual('@/app-layer/jobs/queue'),
    enqueue: jest.fn(async (name: string, data: unknown) => ({ id: String(mockQueue.push({ name, data })) })),
}));

import { POST } from '@/app/api/mcp/route';
import { _resetForTesting as forgetEarlierQuestions } from '@/app-layer/ai/risk-assessment/rate-limiter';
import { getAgentBuilder } from '@/app-layer/usecases/agent-builder';
import { approveAgentProposal } from '@/app-layer/usecases/agent-proposals';
import { listAgentTools } from '@/app-layer/usecases/agent-tool-exposure';
import { createApiKey } from '@/app-layer/usecases/api-keys';
import { askAssistant } from '@/app-layer/usecases/assistant';
import { createAutomationRule } from '@/app-layer/usecases/pm/automation-rule';
import { createPage } from '@/app-layer/usecases/pm/page';
import { createWorkItem, getWorkItem } from '@/app-layer/usecases/pm/work-item';
import { addComment, listComments } from '@/app-layer/usecases/pm/work-item-collab';
import { addQuestionType } from '@/app-layer/usecases/pm/work-item-type';
import { runPmAutomationEventDispatch } from '@/lib/modules/pm/jobs';
import { itemTextPlainText } from '@/lib/pm/item-text';
import { AUTOMATION_TEMPLATES, draftFromTemplate } from '@/lib/pm/automation/templates';
import { draftToBody } from '@/lib/pm/automation/rule-draft';

import en from '../../messages/en.json';
import { prismaTestClient } from '../helpers/db';
import { moduleSkillDirectory } from '../helpers/module-skill-fixture';
import { moduleTextDirectory } from '../helpers/module-text-fixture';
import { PmAgentWorld } from '../helpers/pm-agent-world';
import { ANSWER_SKILL, RIGHT_ANSWERS as RECORD } from '../helpers/pm-answer-cases';
import { call, resultsIn, say, ScriptedModel, type Turn } from '../helpers/scripted-model';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(240_000);

const world = new PmAgentWorld(prisma, 'pm-draft');
const model = new ScriptedModel();
const { olive, max } = world;

const TOOL = 'pm_propose_answer';
const READS = ['pm_search', 'pm_list_work_items', 'pm_get_work_item', 'pm_list_work_item_comments'];
const ENV: Record<string, string> = {
    AGENT_PROFILES: '1',
    AGENT_DRIVER_TOOL_RUNNER: '1',
    ANTHROPIC_API_KEY: 'sk-ant-drafting-faux', // pragma: allowlist secret -- a placeholder; the script answers every request
};
const saved = Object.fromEntries(Object.keys(ENV).map((k) => [k, process.env[k]]));
let pm: ReturnType<typeof moduleSkillDirectory>;
let texts: ReturnType<typeof moduleTextDirectory>;
let questionType = '';
let gate: { id: string; key: string };

const question = (title: string, over: Record<string, unknown> = {}) =>
    createWorkItem(olive(), { projectId: world.a.projectId, typeId: questionType, title, dueDate: '2027-06-01', waitingOnUserId: world.users.max, assigneeId: world.users.max, ...over } as never);
const queued = () => prisma.agentProposal.count({ where: { tenantId: { in: [world.a.tenantId, world.b.tenantId] } } });
const newest = () => prisma.agentProposal.findFirstOrThrow({ where: { tenantId: world.a.tenantId }, orderBy: { createdAt: 'desc' }, select: { id: true, status: true, agentId: true, moduleAction: true } });
const toolsOffered = () => (model.bodies[0]?.tools ?? []).map((t) => t.name);

/** What the model was told of one of its calls, as text, and as the object the tool answered, whose braces stand at the start of a line. */
const told = (id: string): string => {
    const content = model.bodies.flatMap((b) => resultsIn(b)).find((r) => r.tool_use_id === id)?.content;
    return typeof content === 'string' ? content : ((content as Array<{ text?: string }> | undefined) ?? []).map((c) => c.text ?? '').join('\n');
};
const given = <T>(id: string): T => {
    return JSON.parse(/^\{[^]*?^\}/m.exec(told(id))![0]) as T;
};
const propose = (id: string, workItem: string, answer: string, sources: unknown[]) => call(id, TOOL, { items: [{ workItem, answer, sources }] });

/** Asks the assistant as Max, or lets the agent that was handed the question run; what either said at the end. */
type Door = 'an agent' | 'the assistant';
const DOORS: Door[] = ['an agent', 'the assistant'];
async function work(door: Door, item: { id: string; title: string }, turns: Turn[], last: string): Promise<string> {
    if (door === 'an agent') {
        const runId = await world.handOver(item.id);
        model.play(turns, last);
        expect(await world.work(runId)).toBe('COMPLETED');
        const session = await world.session(item.id);
        expect(session).toMatchObject({ status: 'COMPLETE' });
        return session.entries.at(-1)!.text;
    }
    forgetEarlierQuestions();
    model.play(turns, last);
    const said = await askAssistant(max(), { question: item.title, pageContext: { route: `/t/${world.a.tenantId}/pm/work-items` } });
    return said.message;
}

async function rpc(token: string, method: string, params?: unknown) {
    const req = new NextRequest('http://localhost/api/mcp', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, ...(params ? { params } : {}) }),
    });
    return (await (await POST(req, { params: Promise.resolve({}) } as never)).json()) as {
        result?: { isError?: boolean; content?: Array<{ text: string }>; tools?: Array<{ name: string }> };
        error?: { code: number; message: string };
    };
}
const keyFor = async (scopes: string[]) => (await createApiKey(olive(), { name: `helper with ${scopes.length}`, scopes, agentId: world.agentId } as never)).plaintext;
const SCOPES = ['mcp:read', 'mcp:propose', 'pm:read', 'pm_work_items:read'];
const listed = async (token: string) => ((await rpc(token, 'tools/list')).result?.tools ?? []).map((t) => t.name);

describeFn('an agent drafts an answer and says what it rests on', () => {
    beforeAll(async () => {
        Object.assign(process.env, ENV);
        pm = moduleSkillDirectory('PM');
        // The template's own text is passed throughout, so that what opens and closes it here is the skill.
        texts = moduleTextDirectory();
        texts.record('pm-agent-question-answering');
        pm.ship(ANSWER_SKILL, RECORD);
        await world.open({ tools: [...READS, TOOL] });
        questionType = (await addQuestionType(olive())).id;
        gate = await world.item('Order the driveway gate', { description: 'Two offers so far.\n\nThe fence ends 20 mm before the post on either side.' });
        await addComment(olive(), gate.id, { body: 'Who can measure it?' });
        await addComment(max(), gate.id, { body: `<@${world.users.olive}> 2600 mm` });
    });

    afterAll(async () => {
        model.restore();
        pm.restore();
        texts.restore();
        for (const [key, value] of Object.entries(saved)) {
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
        }
        await prisma.workItem.updateMany({ where: { tenantId: world.a.tenantId }, data: { waitingOnUserId: null } });
        await prisma.tenantApiKey.deleteMany({ where: { tenantId: world.a.tenantId } });
        await world.close();
    });

    beforeEach(() => pm.ship(ANSWER_SKILL, RECORD));

    describe('1. as the repository ships the skill, without a record', () => {
        const everywhere = async (token: string) => ({
            grantable: (await listAgentTools(olive(), world.agentId)).available.includes(TOOL),
            builder: (await getAgentBuilder(olive())).tools.some((t) => t.name === TOOL),
            template: (await getAgentBuilder(olive())).templates.some((t) => t.key === 'PM:questionAnswering'),
            'tools/list': (await listed(token)).includes(TOOL),
        });

        it('the tool is on no list and answers no call, though the agent was granted it; with one that passes, on every list', async () => {
            const { key } = await question('How wide is the gate opening?');
            const token = await keyFor(SCOPES);
            const send = (name: string) => rpc(token, 'tools/call', { name, arguments: { items: [{ workItem: key, answer: 'x', sources: [] }] } });
            const before = await queued();

            pm.ship(ANSWER_SKILL);
            expect(await everywhere(token)).toEqual({ grantable: false, builder: false, template: false, 'tools/list': false });
            const [closed, unknown] = [await send(TOOL), await send('pm_propose_nothing')];
            expect(closed.result).toBeUndefined();
            expect(closed.error!.message.replace(TOOL, 'X')).toBe(unknown.error!.message.replace('pm_propose_nothing', 'X'));

            pm.ship(ANSWER_SKILL, RECORD);
            // Granted already, so no longer to be granted.
            await prisma.registeredAgentTool.deleteMany({ where: { agentId: world.agentId, toolName: TOOL } });
            expect(await everywhere(token)).toEqual({ grantable: true, builder: true, template: true, 'tools/list': false });
            await prisma.registeredAgentTool.create({ data: { tenantId: world.a.tenantId, agentId: world.agentId, toolName: TOOL, grantedByUserId: world.users.olive } });
            expect(await listed(token)).toContain(TOOL);
            expect(JSON.stringify(await send(TOOL))).toContain('The answer names no source');
            expect(await queued()).toBe(before);
        });

        it.each(DOORS)('%s is not offered it', async (door) => {
            pm.ship(ANSWER_SKILL);
            const asked = await question('How wide is the gate, once more?');
            await work(door, asked, [], 'It is 2600 mm, by a comment on the order.');
            expect(toolsOffered()).toContain('pm_get_work_item');
            expect(toolsOffered()).not.toContain(TOOL);
        });

        it('a rule made from the template hands over new questions and nothing else, and the agent answers in words', async () => {
            pm.ship(ANSWER_SKILL);
            const template = AUTOMATION_TEMPLATES.find((t) => t.id === 'questionToAgent')!;
            const words = en.modules.pm.automations.templates.items.questionToAgent;
            const draft = draftFromTemplate(template, words, [questionType]);
            const body = draftToBody({ ...draft, status: 'ENABLED', handToAgent: { ...draft.handToAgent, agentId: world.agentId } }, { includeProject: true });
            const rule = await createAutomationRule(olive(), body as never);
            mockQueue.length = 0;
            const asked = await question('Who painted the shed?');
            const task = await world.item('Paint the shed', { assigneeId: world.users.max });
            for (let job = mockQueue.shift(); job; job = mockQueue.shift()) if (job.name === 'pm-automation-event-dispatch') await runPmAutomationEventDispatch(job.data as never);

            const sessions = await prisma.delegateSession.findMany({ where: { tenantId: world.a.tenantId, startedByRuleId: rule.id }, select: { workItemId: true } });
            expect(sessions).toEqual([{ workItemId: asked.id }]);
            expect(await prisma.delegateSession.count({ where: { workItemId: task.id } })).toBe(0);
            const { runId } = await prisma.moduleAgentRun.findFirstOrThrow({ where: { tenantId: world.a.tenantId, closedAt: null } });
            const report = 'No source found. I looked for "shed" and "painted" in work items and their comments.';
            model.play([[call('t_find', 'pm_search', { query: 'painted' })]], report);
            expect(await world.work(runId!)).toBe('COMPLETED');
            expect(JSON.stringify(model.bodies[0]!.messages)).toContain(words.text);
            const session = await world.session(asked.id);
            expect([session.status, session.entries.at(-1)!.kind, session.entries.at(-1)!.text]).toEqual(['COMPLETE', 'RESPONSE', report]);
            const executions = await prisma.pmAutomationExecution.findMany({ where: { tenantId: world.a.tenantId, ruleId: rule.id }, select: { status: true } });
            expect(executions.map((e) => e.status)).toContain('SUCCEEDED');
            await prisma.pmAutomationRule.update({ where: { id: rule.id }, data: { status: 'DISABLED' } });
        });
    });

    describe('2. from the question to the comment', () => {
        interface Hits { items: Array<{ id: string; title: string }> }
        interface Comments { items: Array<{ id: string; bodyText: string }> }
        const ANSWER = 'The opening is 2600 mm. The fence ends 20 mm before the post on either side.';

        /** Finds by words, opens what it found, and sends only ids and lines it was given; the first time it tidies a line. */
        const drafter = (key: string): Turn[] => [
            [call('t_question', 'pm_get_work_item', { workItem: key }), call('t_find', 'pm_search', { query: 'driveway gate' })],
            () => {
                const text = told('t_find');
                const id = new RegExp(gate.id).exec(text)?.[0] ?? 'nothing-was-found';
                return [call('t_item', 'pm_get_work_item', { workItem: id }), call('t_talk', 'pm_list_work_item_comments', { workItem: id })];
            },
            () => [propose('t_first', key, ANSWER, sources('2,600 mm'))],
            () => [propose('t_second', key, ANSWER, sources())],
        ];
        const sources = (tidied?: string) => {
            const item = given<{ id: string; descriptionText: string }>('t_item');
            const comment = given<Comments>('t_talk').items.find((c) => c.bodyText.includes('2600'))!;
            return [
                { sourceModel: 'WorkItem', sourceId: item.id, line: item.descriptionText.split('\n').at(-1) },
                { sourceModel: 'WorkItemComment', sourceId: comment.id, line: tidied ?? comment.bodyText },
            ];
        };

        it.each(DOORS)('%s finds by words, is refused a tidied line by its number, mends it, and a person posts it', async (door) => {
            const asked = await question(`How wide is the gate, for ${door}?`);
            const before = await queued();
            const said = await work(door, asked, drafter(asked.key), 'I drafted an answer. It waits for a person.');
            expect(said).toContain(door === 'an agent' ? 'It waits for a person.' : `queued an answer "${asked.key}" as a proposal`);
            expect(toolsOffered()).toContain(TOOL);
            expect(toolsOffered()).not.toContain('pm_find_related');

            expect(told('t_first')).toMatch(/Source 2 does not say the line you quote/);
            expect(told('t_first')).not.toMatch(/Source 1/);
            expect(await queued()).toBe(before + 1);
            const proposal = await newest();
            expect(proposal).toMatchObject({ status: 'PENDING', moduleAction: 'answer', agentId: door === 'an agent' ? world.agentId : null });
            expect((await listComments(olive(), asked.id)).items).toEqual([]);

            // The tool may close again meanwhile: what was drafted is a person's to decide.
            pm.ship(ANSWER_SKILL);
            await approveAgentProposal(olive(), proposal.id);
            const [comment, ...more] = (await listComments(max(), asked.id)).items;
            expect(more).toEqual([]);
            expect(itemTextPlainText(comment!.body!)).toBe(ANSWER);
            expect(comment).toMatchObject({ authorUserId: world.users.olive, drafted: { agent: door === 'an agent' ? 'Helper' : null, unseen: 0, records: [{ type: 'WorkItem', id: gate.id, key: gate.key, title: 'Order the driveway gate' }] } });
            expect(await getWorkItem(max(), asked.id)).toMatchObject({ answer: null });
        });

        it('a person’s assistant may quote a page it read, which an agent may not', async () => {
            const page = await createPage(olive(), { projectId: null, title: 'Offers are kept five years' });
            const asked = await question('How long are offers kept?');
            const quoting = (id: string): Turn[] => [[propose(id, asked.key, 'Five years.', [{ sourceModel: 'Page', sourceId: page.id, line: 'Offers are kept five years' }])]];
            await work('an agent', asked, quoting('t_agent'), 'No source found.');
            expect(told('t_agent')).toMatch(/Source 1 is a page, which you may not quote here/);
            const before = await queued();
            await work('the assistant', asked, [[call('t_page', 'pm_get_page', { pageId: page.id })], ...quoting('t_person')], 'Drafted.');
            expect(given<{ page: { id: string } }>('t_page').page.id).toBe(page.id);
            expect(await queued()).toBe(before + 1);
        });

        it('an agent taught by the skill has its text, and the run says which skill it had', async () => {
            await world.teach({ tools: [...READS, TOOL], skills: [ANSWER_SKILL] });
            const asked = await question('How wide is it, by the book?');
            await work('an agent', asked, [[call('t_skill', 'activate_skill', { name: ANSWER_SKILL })]], 'No source found.');
            expect(JSON.stringify(model.bodies[0]!.system)).toContain(`${ANSWER_SKILL}: `);
            expect(told('t_skill')).toContain('What you know yourself is not one, however sure you are.');
            const run = await prisma.workflowRun.findFirstOrThrow({ where: { tenantId: world.a.tenantId }, orderBy: { startedAt: 'desc' }, select: { mountedSkills: true } });
            expect(run.mountedSkills).toEqual([expect.objectContaining({ name: ANSWER_SKILL, version: '1' })]);
        });
    });

    describe('3. no source found', () => {
        it.each(DOORS)('%s proposes nothing, and what it says is the report', async (door) => {
            const asked = await question(`Who painted the door, for ${door}?`);
            const before = await queued();
            const report = 'No source found. I looked for "door" and "paint" in work items and their comments.';
            const said = await work(door, asked, [[call('t_find', 'pm_search', { query: 'door' })], [propose('t_none', asked.key, 'Probably the owner.', [])]], report);
            // A model that answers from its own head all the same is told what to do instead.
            expect(told('t_none')).toMatch(/names no source\. If you found none, propose nothing and say so/);
            expect(said).toBe(report);
            expect(await queued()).toBe(before);
            expect(await getWorkItem(olive(), asked.id)).toMatchObject({ answer: null, counts: { comments: 0 }, stateCategory: asked.stateCategory });
        });
    });

    describe('4. nobody else’s', () => {
        it.each(DOORS)('%s is told of another workspace’s record what it is told of one that never was', async (door) => {
            const theirs = await createWorkItem(world.bea(), { projectId: world.b.projectId, typeId: world.b.typeId, title: 'The thylacine gate', description: 'It is 3100 mm.' } as never);
            const asked = await question(`How wide is theirs, for ${door}?`);
            const source = (sourceId: string) => [{ sourceModel: 'WorkItem', sourceId, line: 'It is 3100 mm.' }];
            const before = await queued();
            await work(door, asked, [[propose('t_theirs', asked.key, '3100 mm.', source(theirs.id)), propose('t_nobody', asked.key, '3100 mm.', source(`c${'0'.repeat(24)}`))]], 'No source found.');
            expect(told('t_theirs')).toMatch(/Source 1 was not found/);
            expect(told('t_theirs')).toBe(told('t_nobody'));
            expect(model.sent()).not.toContain('thylacine');
            expect(await queued()).toBe(before);
        });

        it('a key without a scope it needs is not served it, and no key is shown or served it once the module is withdrawn', async () => {
            const { key } = await question('How wide, by a key?');
            const text = (await listComments(olive(), gate.id)).items.find((c) => itemTextPlainText(c.body!).includes('2600'))!;
            const items = [{ workItem: key, answer: '2600 mm.', sources: [{ sourceModel: 'WorkItemComment', sourceId: text.id, line: '2600 mm' }] }];
            const full = await keyFor(SCOPES);
            const served = async (token: string) => {
                const { result } = await rpc(token, 'tools/call', { name: TOOL, arguments: { items } });
                return result !== undefined && result.isError !== true;
            };
            const before = await queued();
            for (const missing of ['mcp:propose', 'pm_work_items:read']) expect([missing, await served(await keyFor(SCOPES.filter((s) => s !== missing)))]).toEqual([missing, false]);

            const { organizationId } = await prisma.tenant.findUniqueOrThrow({ where: { id: world.a.tenantId }, select: { organizationId: true } });
            await prisma.organizationModuleGrant.deleteMany({ where: { organizationId: organizationId! } });
            try {
                expect([await listed(full), await served(full)]).toEqual([expect.not.arrayContaining([TOOL]), false]);
            } finally {
                await prisma.organizationModuleGrant.create({ data: { organizationId: organizationId!, module: 'PM' } });
            }
            expect(await queued()).toBe(before);
            // The control: the same call, the scope and the module there.
            expect([await listed(full), await served(full)]).toEqual([expect.arrayContaining([TOOL]), true]);
            expect(await queued()).toBe(before + 1);
        });
    });
});
