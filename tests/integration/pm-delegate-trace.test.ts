/**
 * THE TRACE OF A WORK ITEM HANDED TO AN AGENT (Islestone module 6.6d).
 *
 * One hand-over goes all the way, from the work item to the worker's own body on
 * the Tool Runner, against a model scripted on the wire, with the spans kept in
 * memory by OpenTelemetry's own exporter. A trace leaves this system and has none
 * of our tenant isolation, so it may show THAT the agent asked the model and which
 * tools it called, and nothing of what was said.
 *
 * So a word that occurs nowhere else is put in every place the run reads or writes
 * text: the item's title and description, a comment, the agent's instructions, the
 * sentence that goes with the hand-over, a tool's arguments, a tool's error and
 * the model's answer. The control is that each of them did reach the model. Then
 * every span of the run is searched, whoever opened it: names, attributes, events,
 * status messages, links.
 *
 * The same for a person who asks the assistant about the item. That the spans of
 * each engine nest, end and count right is held in the engines' own unit suites.
 */
import type { PrismaClient } from '@prisma/client';

jest.mock('@/app-layer/jobs/queue', () => ({ ...jest.requireActual('@/app-layer/jobs/queue'), enqueue: jest.fn(async () => ({ id: 'job' })) }));

import { askAssistant } from '@/app-layer/usecases/assistant';
import { addComment } from '@/app-layer/usecases/pm/work-item-collab';
import { MCP_MODULE_PROPOSE_TOOL_NAMES } from '@/lib/mcp/tool-catalogue';

import { prismaTestClient } from '../helpers/db';
import { PmAgentWorld } from '../helpers/pm-agent-world';
import { call, say, ScriptedModel } from '../helpers/scripted-model';
import { SpansInMemory } from '../helpers/spans-in-memory';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);

const world = new PmAgentWorld(prisma, 'pm-trace');
const model = new ScriptedModel();
const spans = new SpansInMemory();

const ENV: Record<string, string> = {
    AGENT_PROFILES: '1',
    AGENT_DRIVER_TOOL_RUNNER: '1',
    ANTHROPIC_API_KEY: 'sk-ant-trace-faux', // pragma: allowlist secret -- a placeholder; the script answers every request
};
const saved = Object.fromEntries(Object.keys(ENV).map((k) => [k, process.env[k]]));

/** One word for each place that text comes from, so that a failure names the place. */
const WORDS = {
    title: 'Velmoratitle',
    description: 'Velmorabody',
    comment: 'Velmoracomment',
    instructions: 'Velmorarule',
    handOver: 'Velmorawish',
    argument: 'Velmoraargument',
    answer: 'Velmoraanswer',
};
const found = (text: string): string[] => Object.entries(WORDS).flatMap(([place, word]) => (text.includes(word) ? [place] : []));

/** The run's own spans as a list: what was called, in the order it began, and what is above it. */
function callsUnder(name: string): Array<[string, string]> {
    const byId = new Map(spans.all().map((s) => [s.spanContext().spanId, s.name]));
    return [...spans.of('chat'), ...spans.of('execute_tool')]
        .sort((a, b) => a.startTime[0] - b.startTime[0] || a.startTime[1] - b.startTime[1])
        .map((s): [string, string] => [s.name.replace(/^chat .*/, 'chat'), byId.get(s.parentSpanContext?.spanId ?? '') ?? 'nothing'])
        .filter(([, parent]) => parent === name);
}

describeFn('the trace of a handed-over work item', () => {
    let item: { id: string; key: string };

    beforeAll(async () => {
        Object.assign(process.env, ENV);
        await world.open({
            tools: ['pm_get_work_item', 'pm_list_work_item_comments', ...MCP_MODULE_PROPOSE_TOOL_NAMES.PM],
            instructions: `Do the work you are handed. Never forget ${WORDS.instructions}.`,
        });
        item = await world.item(`Order oak for ${WORDS.title}`, { description: `The board of ${WORDS.description} wants it.` });
        await addComment(world.olive(), item.id, { body: `Ask ${WORDS.comment} first.` });
    });
    beforeEach(() => spans.start());
    afterEach(() => spans.stop());
    afterAll(async () => {
        model.restore();
        for (const [key, value] of Object.entries(saved)) {
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
        }
        await world.close();
    });

    /** Reads the item and its comments, calls one tool that fails, suggests a comment, and answers. */
    const script = () => [
        [call('toolu_1', 'pm_get_work_item', { workItem: item.key }), call('toolu_2', 'pm_list_work_item_comments', { workItem: item.key })],
        [call('toolu_3', 'pm_get_work_item', { workItem: WORDS.argument })],
        [call('toolu_4', 'pm_propose_comment', { items: [{ workItem: item.key, comment: `Asked ${WORDS.argument}.` }] })],
        [say(`Prepared by an AI assistant. ${WORDS.answer} is asked.`)],
    ];
    const CALLS = ['chat', 'execute_tool pm_get_work_item', 'execute_tool pm_list_work_item_comments', 'chat', 'execute_tool pm_get_work_item', 'chat', 'execute_tool pm_propose_comment', 'chat'];

    it('shows the calls the agent made, and none of the words', async () => {
        const runId = await world.handOver(item.id, `Please do it for ${WORDS.handOver}.`);
        spans.start();
        model.play(script());
        expect(await world.work(runId)).toBe('COMPLETED');

        // What it did, in order, under one span for the agent's work.
        const [agent] = spans.of('invoke_agent');
        expect(spans.of('invoke_agent')).toHaveLength(1);
        expect(callsUnder('invoke_agent').map(([name]) => name)).toEqual(CALLS);
        expect(agent.attributes).toEqual({
            'gen_ai.operation.name': 'invoke_agent',
            'gen_ai.provider.name': 'anthropic',
            'gen_ai.agent.id': world.agentId,
            'gen_ai.conversation.id': runId,
        });
        const own = [...spans.of('invoke_agent'), ...spans.of('chat'), ...spans.of('execute_tool')];
        expect(new Set(own.map((s) => s.attributes['gen_ai.conversation.id']))).toEqual(new Set([runId]));
        expect(spans.of('chat').map((s) => [s.attributes['gen_ai.usage.input_tokens'], s.attributes['gen_ai.usage.output_tokens']])).toEqual(Array(4).fill([10, 5]));
        expect(spans.leftOpen()).toEqual([]);

        // The control: every place's text did go to the model, or come from it.
        expect(found(model.sent()).sort()).toEqual(Object.keys(WORDS).filter((place) => place !== 'answer').sort());
        // And no span of the run holds any of it, ours or another's.
        expect(found(spans.said())).toEqual([]);

        // Who it was for is not in our spans either: no address, no workspace, no person.
        const said = JSON.stringify(own.map((s) => [s.name, s.attributes, s.status, s.events]));
        expect(said).not.toContain('@');
        for (const id of [world.a.tenantId, ...Object.values(world.users)]) expect(said).not.toContain(id);
    });

    it('a person who asks the assistant about it leaves the same trace, and none of the words', async () => {
        model.play(script().slice(0, 2).concat(script().slice(3)));
        await askAssistant(world.max(), { question: `How is ${WORDS.handOver} going?`, pageContext: { route: `/t/${world.a.tenantId}/pm/work-items` } });

        expect(spans.of('invoke_agent')).toHaveLength(1);
        expect(callsUnder('invoke_agent').map(([name]) => name)).toEqual([...CALLS.slice(0, 5), 'chat']);
        // The assistant is no registered agent and has no run.
        expect(spans.of('invoke_agent')[0].attributes).toEqual({ 'gen_ai.operation.name': 'invoke_agent', 'gen_ai.provider.name': 'anthropic' });
        expect(found(model.sent()).sort()).toEqual(['argument', 'comment', 'description', 'handOver', 'title']);
        expect(found(spans.said())).toEqual([]);
        expect(spans.leftOpen()).toEqual([]);
    });
});
