/**
 * THE STOP SWITCH, PULLED WHILE THE MODEL IS ANSWERING (Islestone module 6.6a;
 * hardening gate H6: "no further model or tool call").
 *
 * One hand-over goes all the way, from the work item to the worker's own body on
 * the Tool Runner, against a model scripted on the wire. The switch is pulled
 * from inside its second answer: it has read the item, and what comes back asks
 * for changes. So the run is stopped where a person stops one that goes wrong,
 * and not between two runs. Once each for the agent, the workspace and the whole
 * platform:
 *
 *   - nothing the answer asks for is done, and the model is not asked again;
 *   - the work item says that the agent was stopped.
 *
 * A PERSON'S ASSISTANT stops with a workspace or the platform (question 1 of
 * plan 6.6, `agents-stopped.ts`), says so in one sentence, and leaves no refusal
 * under the name of somebody who only asked something. The switch of one agent
 * does not concern a person.
 *
 * What stood before: the switch at each engine's edges (`driver-conformance`,
 * `tool-runner-driver`), and a hand-over to an agent that is stopped already
 * (`module-agent-runs`, `pm-delegates`).
 */
import type { PrismaClient } from '@prisma/client';

jest.mock('@/app-layer/jobs/queue', () => ({ ...jest.requireActual('@/app-layer/jobs/queue'), enqueue: jest.fn(async () => ({ id: 'job' })) }));

import { haltNotice, DEFAULT_LOOP_BOUNDS } from '@/app-layer/ai/assistant/tool-loop';
import type { AssistantStreamEvent } from '@/app-layer/ai/assistant/stream-events';
import { _resetForTesting as forgetEarlierQuestions } from '@/app-layer/ai/risk-assessment/rate-limiter';
import { askAssistant, streamAssistant } from '@/app-layer/usecases/assistant';
import { engagePlatformKill, liftPlatformKill } from '@/lib/agentic/kill-switch';
import { MCP_MODULE_PROPOSE_TOOL_NAMES } from '@/lib/mcp/tool-catalogue';

import { prismaTestClient } from '../helpers/db';
import { PmAgentWorld } from '../helpers/pm-agent-world';
import { call, resultsIn, ScriptedModel, type Block } from '../helpers/scripted-model';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);

const world = new PmAgentWorld(prisma, 'pm-stop');
const model = new ScriptedModel();
const { max } = world;

const ENV: Record<string, string> = {
    AGENT_PROFILES: '1',
    AGENT_DRIVER_TOOL_RUNNER: '1',
    ANTHROPIC_API_KEY: 'sk-ant-stopped-faux', // pragma: allowlist secret -- a placeholder; the script answers every request
};
const saved = Object.fromEntries(Object.keys(ENV).map((k) => [k, process.env[k]]));

const NOTICE = haltNotice('halted-agents-stopped', DEFAULT_LOOP_BOUNDS)!;
type Scope = 'the agent' | 'the workspace' | 'the platform';

/** Pulls the switch, as the person on the agents' pages or the operator does. */
async function pull(scope: Scope): Promise<void> {
    if (scope === 'the platform') {
        await engagePlatformKill({ reason: 'a drill', engagedByRef: 'pm-stop' });
        return;
    }
    await prisma.agentKillSwitch.create({
        data: { tenantId: world.a.tenantId, agentId: scope === 'the agent' ? world.agentId : null, reason: 'a drill', engagedByUserId: world.users.olive },
    });
}
async function release(): Promise<void> {
    await liftPlatformKill({ liftedByRef: 'pm-stop', liftReason: 'the drill is over' });
    // A lifted stop of the platform still counts, for every workspace of the database, as one that reached its agents this month.
    await prisma.platformAgentKillSwitch.deleteMany({ where: { engagedByRef: 'pm-stop' } });
    await prisma.agentKillSwitch.deleteMany({ where: { tenantId: world.a.tenantId } });
}

const read = (key: string): Block => call('toolu_read', 'pm_get_work_item', { workItem: key });
/** What the second answer asks for: a change and a comment, which wait for a person where nobody stops the model. */
const change = (id: string): Block[] => [
    call('toolu_change', 'pm_propose_work_item_change', { items: [{ workItem: id, title: 'Changed' }] }),
    call('toolu_comment', 'pm_propose_comment', { items: [{ workItem: id, comment: 'Changed.' }] }),
];
const suggestions = () => prisma.agentProposal.count({ where: { tenantId: world.a.tenantId } });
const steps = async (runId: string) =>
    (await prisma.workflowStep.findMany({ where: { runId, toolCalled: { not: null } }, orderBy: { seq: 'asc' }, select: { toolCalled: true, status: true } })).map((s) => [s.toolCalled, s.status]);
/** What the trail says of refusals, whoever they are laid at. */
const refusals = () => prisma.auditLog.count({ where: { tenantId: world.a.tenantId, action: 'AUTHZ_DENIED' } });

describeFn('the stop switch, pulled in the middle of a run', () => {
    beforeAll(async () => {
        Object.assign(process.env, ENV);
        await world.open({ tools: ['pm_get_work_item', ...MCP_MODULE_PROPOSE_TOOL_NAMES.PM] });
    });
    beforeEach(() => forgetEarlierQuestions());
    afterEach(release);
    afterAll(async () => {
        model.restore();
        for (const [key, value] of Object.entries(saved)) {
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
        }
        await world.close();
    });

    describe('an item handed to an agent', () => {
        it('the control: nobody stops it, and the same answer makes its suggestions', async () => {
            const item = await world.item('Order oak');
            const runId = await world.handOver(item.id);
            model.play([[read(item.key)], change(item.id)]);
            const before = await suggestions();
            expect(await world.work(runId)).toBe('COMPLETED');
            expect(model.bodies).toHaveLength(3);
            expect(await suggestions()).toBe(before + 2);
            expect((await steps(runId)).map(([name]) => name)).toEqual(['pm_get_work_item', 'pm_propose_work_item_change', 'pm_propose_comment']);
        });

        it.each<Scope>(['the agent', 'the workspace', 'the platform'])('%s is stopped while the model answers: nothing it asks for is done, and it is not asked again', async (scope) => {
            const item = await world.item('Order pine');
            const runId = await world.handOver(item.id);
            const [before, rows] = [await suggestions(), await world.rows()];
            model.play([
                [read(item.key)],
                async () => {
                    await pull(scope);
                    return change(item.id);
                },
            ]);
            const ended = await world.work(runId);
            // The item was read, so the run was well under way.
            expect(resultsIn(model.bodies[1])).toHaveLength(1);
            expect(model.bodies).toHaveLength(2);
            expect(await suggestions()).toBe(before);
            expect(await world.rows()).toEqual(rows);
            expect(ended).toBe('ABORTED');
            expect(await steps(runId)).toEqual([['pm_get_work_item', 'DONE']]);
            expect(await world.session(item.id)).toMatchObject({ status: 'ERROR', endReason: 'RUN_STOPPED', run: null });
        });
    });

    describe('a person’s assistant', () => {
        const ask = () => askAssistant(max(), { question: 'How is the work going?', pageContext: { route: `/t/${world.a.tenantId}/pm/work-items` } });

        it.each<Scope>(['the workspace', 'the platform'])('%s is stopped while the model answers: it ends with one sentence, and no refusal under the person’s name', async (scope) => {
            const item = await world.item('Order ash');
            const [before, refused] = [await suggestions(), await refusals()];
            model.play([
                [read(item.key)],
                async () => {
                    await pull(scope);
                    return change(item.id);
                },
            ]);
            const said = await ask();
            expect(said).toMatchObject({ kind: 'answer', message: NOTICE });
            expect(model.bodies).toHaveLength(2);
            expect(await suggestions()).toBe(before);
            expect(await refusals()).toBe(refused);
        });

        it('is not asked at all where the workspace is stopped already, the record of the turn names no model, and the page is sent the sentence', async () => {
            await pull('the workspace');
            model.play([]);
            expect(await ask()).toMatchObject({ kind: 'answer', message: NOTICE });
            const sent: AssistantStreamEvent[] = [];
            await streamAssistant(max(), { question: 'How is the work going?' }, { emit: (e) => sent.push(e) });
            // A page that has no words for the outcome shows the notice that comes with it.
            expect(sent).toContainEqual({ type: 'halt', outcome: 'halted-agents-stopped', notice: NOTICE });
            expect(model.bodies).toEqual([]);
            const records = await prisma.aiDecisionLog.findMany({ where: { tenantId: world.a.tenantId, feature: 'assistant' }, orderBy: { createdAt: 'desc' }, take: 2, select: { provider: true, model: true } });
            expect(records).toEqual(Array(2).fill({ provider: 'deterministic', model: null }));
        });

        it('goes on where one agent is stopped, which says nothing about a person', async () => {
            const item = await world.item('Order elm');
            await pull('the agent');
            const before = await suggestions();
            model.play([[read(item.key)], change(item.id)]);
            await ask();
            expect(model.bodies).toHaveLength(3);
            expect(await suggestions()).toBe(before + 2);
        });
    });
});
