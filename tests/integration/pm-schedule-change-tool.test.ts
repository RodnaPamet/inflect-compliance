/**
 * AN AGENT SUGGESTS NEW DATES, FROM THE REQUEST TO THE CHANGED PLAN (Islestone
 * module 7.5c).
 *
 * Real database, real tools, funnel, content guard, Tool Runner, assistant,
 * worker's body and `/api/mcp`; the model is a script on the wire
 * (`tests/helpers/scripted-model.ts`), and outside it is a client that speaks
 * JSON-RPC. The skill is the one the repository ships, read from a copy: without a
 * record, as it is committed, or with answers written by hand
 * (`tests/helpers/pm-schedule-change-cases.ts`) in place of a paid run's.
 *
 *   1. AS COMMITTED the tool is on no list and answers no call.
 *   2. OPEN, a model that was refused mends its call from the refusal alone, handed
 *      the item or asked by a person. No date moves before a person approves, and
 *      who does the work never does.
 *   3. FROM OUTSIDE, with an agent's key, the same, and nothing without its scopes,
 *      of another workspace, or once the module is withdrawn.
 *   4. A PROPOSAL GROWS OLD with an edit of a title. The tool said so when it was
 *      made, and the next one stands.
 *
 * What a change holds and what approving writes is `pm-schedule-change-proposal.test.ts`.
 * The day is fixed: Monday 2027-02-22.
 */
import type { PrismaClient } from '@prisma/client';
import { NextRequest } from 'next/server';

jest.mock('@/app-layer/jobs/queue', () => ({ ...jest.requireActual('@/app-layer/jobs/queue'), enqueue: jest.fn(async () => ({ id: 'job' })) }));
jest.mock('@/lib/pm/clock', () => {
    const actual = jest.requireActual<typeof import('@/lib/pm/clock')>('@/lib/pm/clock');
    return { ...actual, todayClock: (timeZone: string) => actual.noonIn('2027-02-22', timeZone) };
});

import { POST } from '@/app/api/mcp/route';
import { _resetForTesting as forgetEarlierQuestions } from '@/app-layer/ai/risk-assessment/rate-limiter';
import { getAgentBuilder } from '@/app-layer/usecases/agent-builder';
import { approveAgentProposal } from '@/app-layer/usecases/agent-proposals';
import { listAgentTools } from '@/app-layer/usecases/agent-tool-exposure';
import { createApiKey } from '@/app-layer/usecases/api-keys';
import { askAssistant } from '@/app-layer/usecases/assistant';
import { PM_SCHEDULE_CHANGE_OUTDATED } from '@/app-layer/usecases/pm/schedule-change';
import { createWorkItem, updateWorkItem } from '@/app-layer/usecases/pm/work-item';
import { addWorkItemRelation } from '@/app-layer/usecases/pm/work-item-relations';
import { moduleProposalAction } from '@/lib/modules/agent-proposals';

import { prismaTestClient } from '../helpers/db';
import { moduleSkillDirectory } from '../helpers/module-skill-fixture';
import { PmAgentWorld } from '../helpers/pm-agent-world';
import { RIGHT_CHANGES as RECORD, SCHEDULE_SKILL } from '../helpers/pm-schedule-change-cases';
import { call, resultsIn, ScriptedModel, type Turn } from '../helpers/scripted-model';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(240_000);

const world = new PmAgentWorld(prisma, 'pm-newdates');
const model = new ScriptedModel();
const { olive, max } = world;

const TOOL = 'pm_propose_schedule_change';
const READS = ['pm_get_setup', 'pm_list_work_items', 'pm_get_work_item'];
const ENV: Record<string, string> = {
    AGENT_PROFILES: '1',
    AGENT_DRIVER_TOOL_RUNNER: '1',
    ANTHROPIC_API_KEY: 'sk-ant-newdates-faux', // pragma: allowlist secret -- a placeholder; the script answers every request
};
const saved = Object.fromEntries(Object.keys(ENV).map((k) => [k, process.env[k]]));
let pm: ReturnType<typeof moduleSkillDirectory>;

type Item = { id: string; key: string };
interface Constraint {
    workItem: string;
    fixed?: boolean;
    notBefore?: string;
    finishBy?: string;
}

/** One item that has started, and three after one another, each with somebody who does it. */
async function plan() {
    const made = (title: string, startDate: string, dueDate: string) => world.item(title, { startDate, dueDate, assigneeId: world.users.max });
    const going = await made('Clear the site', '2027-02-15', '2027-02-26');
    const { id: startedId } = await prisma.workflowState.findFirstOrThrow({ where: { tenantId: world.a.tenantId, teamId: world.a.teamId, category: 'STARTED' }, select: { id: true } });
    await prisma.workItem.update({ where: { id: going.id }, data: { stateId: startedId, stateCategory: 'STARTED', startedAt: new Date('2027-02-15T08:00:00Z') } });
    const [first, second, third] = [await made('Lay the floor', '2027-03-01', '2027-03-02'), await made('Paint the walls', '2027-03-03', '2027-03-04'), await made('Hand over the keys', '2027-03-15', '2027-03-15')];
    for (const [from, to] of [[first, second], [second, third]] as const) await addWorkItemRelation(olive(), from.id, { type: 'BLOCKS', toId: to.id });
    return { going, first, second, third };
}
/** The dates of these items and who does them. */
async function standing(...items: Item[]) {
    const rows = await prisma.workItem.findMany({ where: { id: { in: items.map((i) => i.id) } }, select: { id: true, startDate: true, dueDate: true, assigneeId: true } });
    return items.map(({ id }) => {
        const row = rows.find((r) => r.id === id)!;
        return [row.startDate?.toISOString().slice(0, 10), row.dueDate?.toISOString().slice(0, 10), row.assigneeId];
    });
}

const queued = () => prisma.agentProposal.count({ where: { tenantId: { in: [world.a.tenantId, world.b.tenantId] } } });
const newest = () => prisma.agentProposal.findFirstOrThrow({ where: { tenantId: world.a.tenantId }, orderBy: { createdAt: 'desc' }, select: { id: true, status: true, agentId: true, moduleAction: true } });
const toolsOffered = () => (model.bodies[0]?.tools ?? []).map((t) => t.name);
/** What the model was told of one of its calls, as text. */
const told = (id: string): string => {
    const content = model.bodies.flatMap((b) => resultsIn(b)).find((r) => r.tool_use_id === id)?.content;
    return typeof content === 'string' ? content : ((content as Array<{ text?: string }> | undefined) ?? []).map((c) => c.text ?? '').join('\n');
};
/** What is wrong with the form of a call, out of the refusal that lists it. */
const faultsOfForm = (refusal: string) => JSON.parse(refusal.slice(refusal.indexOf('['), refusal.lastIndexOf(']') + 1)) as unknown;
const propose = (id: string, constraints: unknown[]) => call(id, TOOL, { items: [{ constraints }] });

/**
 * What a caller that knows nothing but the refusal sends next: the items it says
 * to leave out are gone, and a day that has passed is today, which it names too.
 */
function mended(sent: readonly Constraint[], refusal: string): Constraint[] {
    const out = [...refusal.matchAll(/((?:[A-Z]+-\d+(?:, )?)+): [^:]*?Leave it out\./g)].flatMap(([, keys]) => keys!.split(', '));
    return sent
        .filter((c) => !out.includes(c.workItem))
        .map((c) => {
            const [, field, today] = new RegExp(`${c.workItem}: (notBefore|finishBy) has passed: today is (\\d{4}-\\d{2}-\\d{2})`).exec(refusal) ?? [];
            return field ? { ...c, [field]: today } : c;
        });
}

type Door = 'an agent' | 'the assistant';
const DOORS: Door[] = ['an agent', 'the assistant'];
/** Asks the assistant as Max, or lets the agent that was handed the item run; what either said at the end. */
async function work(door: Door, item: Item, turns: Turn[], last = 'I proposed it. It waits for a person.'): Promise<string> {
    if (door === 'an agent') {
        const runId = await world.handOver(item.id, 'The floor cannot be laid before 8 March. Suggest new dates.');
        model.play(turns, last);
        expect(await world.work(runId)).toBe('COMPLETED');
        return (await world.session(item.id)).entries.at(-1)!.text;
    }
    forgetEarlierQuestions();
    model.play(turns, last);
    return (await askAssistant(max(), { question: `${item.key} cannot start before 8 March. Suggest new dates.`, pageContext: { route: `/t/${world.a.tenantId}/pm/work-items` } })).message;
}

interface Answered {
    result?: { isError?: boolean; content?: Array<{ text: string }>; structuredContent?: Record<string, unknown>; tools?: Array<{ name: string; description: string }> };
    error?: { code: number; message: string };
}
/** The client outside: one JSON-RPC call with an agent's key. */
async function rpc(token: string, method: string, params?: unknown): Promise<Answered> {
    const req = new NextRequest('http://localhost/api/mcp', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, ...(params ? { params } : {}) }),
    });
    return (await (await POST(req, { params: Promise.resolve({}) } as never)).json()) as Answered;
}
const keyFor = async (scopes: string[]) => (await createApiKey(olive(), { name: `helper with ${scopes.length}`, scopes, agentId: world.agentId } as never)).plaintext;
const SCOPES = ['mcp:read', 'mcp:propose', 'pm:read', 'pm_work_items:read'];
const send = (token: string, constraints: unknown[]) => rpc(token, 'tools/call', { name: TOOL, arguments: { items: [{ constraints }] } });
const listed = async (token: string) => (await rpc(token, 'tools/list')).result?.tools ?? [];
const wordsOf = ({ result, error }: Answered) => error?.message ?? (result?.content ?? []).map((c) => c.text).join('\n');

describeFn('an agent suggests a change of a project’s dates', () => {
    beforeAll(async () => {
        Object.assign(process.env, ENV);
        pm = moduleSkillDirectory('PM');
        pm.ship(SCHEDULE_SKILL, RECORD);
        await world.open({ tools: [...READS, TOOL] });
    });

    afterAll(async () => {
        model.restore();
        pm.restore();
        for (const [key, value] of Object.entries(saved)) {
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
        }
        await prisma.tenantApiKey.deleteMany({ where: { tenantId: world.a.tenantId } });
        await world.close();
    });

    beforeEach(() => pm.ship(SCHEDULE_SKILL, RECORD));

    describe('1. as the repository ships the skill, without a record', () => {
        const everywhere = async (token: string) => ({
            grantable: (await listAgentTools(olive(), world.agentId)).available.includes(TOOL),
            builder: (await getAgentBuilder(olive())).tools.some((t) => t.name === TOOL),
            'tools/list': (await listed(token)).some((t) => t.name === TOOL),
        });

        it('the tool is on no list and answers no call, though the agent was granted it; with one that passes, on every list', async () => {
            const { first } = await plan();
            const token = await keyFor(SCOPES);
            const sent = [{ workItem: first.key, notBefore: '2027-03-08' }];
            const before = await queued();

            pm.ship(SCHEDULE_SKILL);
            expect(await everywhere(token)).toEqual({ grantable: false, builder: false, 'tools/list': false });
            const [closed, unknown] = [await send(token, sent), await rpc(token, 'tools/call', { name: 'pm_propose_nothing', arguments: { items: [{ constraints: sent }] } })];
            expect(closed.result).toBeUndefined();
            expect(closed.error!.message.replace(TOOL, 'X')).toBe(unknown.error!.message.replace('pm_propose_nothing', 'X'));
            expect(await queued()).toBe(before);

            pm.ship(SCHEDULE_SKILL, RECORD);
            // Granted already, so no longer to be granted.
            await prisma.registeredAgentTool.deleteMany({ where: { agentId: world.agentId, toolName: TOOL } });
            expect(await everywhere(token)).toEqual({ grantable: true, builder: true, 'tools/list': false });
            await prisma.registeredAgentTool.create({ data: { tenantId: world.a.tenantId, agentId: world.agentId, toolName: TOOL, grantedByUserId: world.users.olive } });
            expect(await everywhere(token)).toMatchObject({ 'tools/list': true });
        });

        it.each(DOORS)('%s is not offered it, and what it says is all that comes of it', async (door) => {
            pm.ship(SCHEDULE_SKILL);
            const { first } = await plan();
            const before = await queued();
            await work(door, first, [[call('t_item', 'pm_get_work_item', { workItem: first.key })]], 'It has to start on 8 March.');
            expect(toolsOffered()).toContain('pm_get_work_item');
            expect(toolsOffered()).not.toContain(TOOL);
            // The assistant is told how only where it may: its rules do not name a tool that is not there.
            expect(JSON.stringify(model.bodies[0])).not.toContain(TOOL);
            expect(await queued()).toBe(before);
        });
    });

    describe('2. from the request to the changed plan', () => {
        it.each(DOORS)('%s reads first, is refused by the item, the constraint and why, mends it from that alone, and a person approves it', async (door) => {
            const { going, first, second, third } = await plan();
            const was = await standing(first, second, third);
            const before = await queued();
            const sent: Constraint[] = [{ workItem: going.key, notBefore: '2027-03-08' }, { workItem: first.key, notBefore: '2027-03-08' }, { workItem: third.key, fixed: true }];
            const said = await work(door, first, [
                [call('t_item', 'pm_get_work_item', { workItem: first.key }), ...(door === 'the assistant' ? [call('t_why', 'pm_explain_dates', { about: 'work_item', id: first.key })] : [])],
                [propose('t_first', sent)],
                () => [propose('t_second', mended(sent, told('t_first')))],
            ]);
            // What it has to read first says what the constraint rests on.
            expect(told('t_item')).toMatch(/"startDate": "2027-03-01"/);
            expect(told('t_item')).toContain(second.key);
            if (door === 'the assistant') expect(told('t_why')).not.toBe('');
            expect(toolsOffered().includes('pm_explain_dates')).toBe(door === 'the assistant');

            expect(told('t_first')).toContain(`${going.key}: it has started, so its dates stay as they are. Leave it out.`);
            expect(told('t_first')).not.toContain(`${first.key}:`);
            expect(await queued()).toBe(before + 1);
            const proposal = await newest();
            expect(proposal).toMatchObject({ status: 'PENDING', moduleAction: 'schedule_change', agentId: door === 'an agent' ? world.agentId : null });
            // The answer is ours: it names no item and says what to know while it waits.
            expect(told('t_second')).toContain(moduleProposalAction('PM', 'schedule_change')!.whileItWaits!);
            for (const word of [first.key, 'Lay the floor', '2027-03-08']) expect(told('t_second')).not.toContain(word);
            expect(said).toContain(door === 'an agent' ? 'It waits for a person.' : 'as a proposal');
            expect(await standing(first, second, third)).toEqual(was);

            // The tool may close again meanwhile: what waits is a person's to decide.
            pm.ship(SCHEDULE_SKILL);
            await approveAgentProposal(olive(), proposal.id);
            expect(await standing(first, second, third)).toEqual([
                ['2027-03-08', '2027-03-09', world.users.max],
                ['2027-03-10', '2027-03-11', world.users.max],
                ['2027-03-15', '2027-03-15', world.users.max],
            ]);
        });

        it.each(DOORS)('%s that sends a date it worked out, or a person, hears which constraint and that both are left out', async (door) => {
            const { first, second } = await plan();
            const before = await queued();
            await work(door, first, [[propose('t_dates', [{ workItem: first.key, notBefore: '2027-03-08' }, { workItem: second.key, startDate: '2027-03-10', assigneeId: world.users.olive }])]], 'I could not propose it.');
            expect(faultsOfForm(told('t_dates'))).toEqual([expect.objectContaining({ path: ['constraints', 1], keys: ['startDate', 'assigneeId'], message: expect.stringContaining('new dates are computed, and nobody is reassigned') })]);
            expect(await queued()).toBe(before);
        });

        it('an agent taught by the skill has its text, and the run says which skill it had', async () => {
            await world.teach({ tools: [...READS, TOOL], skills: [SCHEDULE_SKILL] });
            const { first } = await plan();
            await work('an agent', first, [[call('t_skill', 'activate_skill', { name: SCHEDULE_SKILL })]], 'Which day do you mean?');
            expect(JSON.stringify(model.bodies[0]!.system)).toContain(`${SCHEDULE_SKILL}: `);
            expect(told('t_skill')).toContain('Never write a date you worked out for a work item');
            const run = await prisma.workflowRun.findFirstOrThrow({ where: { tenantId: world.a.tenantId }, orderBy: { startedAt: 'desc' }, select: { mountedSkills: true } });
            expect(run.mountedSkills).toEqual([expect.objectContaining({ name: SCHEDULE_SKILL, version: '1' })]);
        });
    });

    describe('3. from outside, with an agent’s key', () => {
        it('a client that knows only what the server tells it finds the tool, reads, is refused, mends its call and proposes', async () => {
            const { going, first, second, third } = await plan();
            const was = await standing(first, second, third);
            const token = await keyFor(SCOPES);
            const tools = await listed(token);
            // It is told to read first, and is not offered what a person alone may ask.
            expect(tools.find((t) => t.name === TOOL)!.description).toContain('First read with pm_get_work_item');
            expect(tools.map((t) => t.name)).not.toContain('pm_explain_dates');

            const read = await rpc(token, 'tools/call', { name: 'pm_get_work_item', arguments: { workItem: third.key } });
            expect(JSON.parse(read.result!.content![0]!.text)).toMatchObject({ relations: [{ type: 'BLOCKS', direction: 'incoming', workItem: { key: second.key } }] });

            const before = await queued();
            const sent: Constraint[] = [{ workItem: going.key, fixed: true }, { workItem: first.key, notBefore: '2027-02-01' }, { workItem: third.key, finishBy: '2027-03-10' }];
            const refused = wordsOf(await send(token, sent));
            expect(refused).toContain(`${first.key}: notBefore has passed: today is 2027-02-22.`);
            expect(await queued()).toBe(before);

            const { result } = await send(token, mended(sent, refused));
            expect(result?.isError).not.toBe(true);
            expect(result?.structuredContent).toMatchObject({ proposed: 1, quarantined: 0, kind: 'MODULE', message: expect.stringContaining('grows old when somebody edits a work item') });
            const [proposalId] = result!.structuredContent!.proposalIds as string[];
            expect(await newest()).toMatchObject({ id: proposalId, agentId: world.agentId, status: 'PENDING' });
            expect(await standing(first, second, third)).toEqual(was);
            await approveAgentProposal(olive(), proposalId!);
            expect((await standing(third))[0]).toEqual(['2027-03-10', '2027-03-10', world.users.max]);
        });

        it('a key without a scope it needs is not served it, and no key is shown or served it once the module is withdrawn', async () => {
            const { first } = await plan();
            const sent = [{ workItem: first.key, notBefore: '2027-03-08' }];
            const served = async (token: string) => {
                const { result } = await send(token, sent);
                return result !== undefined && result.isError !== true;
            };
            const full = await keyFor(SCOPES);
            const before = await queued();
            for (const missing of ['mcp:propose', 'pm_work_items:read']) expect([missing, await served(await keyFor(SCOPES.filter((s) => s !== missing)))]).toEqual([missing, false]);

            const { organizationId } = await prisma.tenant.findUniqueOrThrow({ where: { id: world.a.tenantId }, select: { organizationId: true } });
            await prisma.organizationModuleGrant.deleteMany({ where: { organizationId: organizationId! } });
            try {
                expect([(await listed(full)).map((t) => t.name), await served(full)]).toEqual([expect.not.arrayContaining([TOOL]), false]);
            } finally {
                await prisma.organizationModuleGrant.create({ data: { organizationId: organizationId!, module: 'PM' } });
            }
            expect(await queued()).toBe(before);
            expect(await served(full)).toBe(true);
        });

        it('hears of another workspace’s item what it hears of one that never was', async () => {
            const theirs = await createWorkItem(world.bea(), { projectId: world.b.projectId, typeId: world.b.typeId, title: 'The thylacine floor', startDate: '2027-03-01', dueDate: '2027-03-02' } as never);
            const token = await keyFor(SCOPES);
            const before = await queued();
            const nobody = `c${'0'.repeat(24)}`;
            const [of, none] = [wordsOf(await send(token, [{ workItem: theirs.id, notBefore: '2027-03-08' }])), wordsOf(await send(token, [{ workItem: nobody, notBefore: '2027-03-08' }]))];
            expect(of).toContain('is not a work item you can see');
            expect(of.replaceAll(theirs.id, 'X')).toBe(none.replaceAll(nobody, 'X'));
            expect(of).not.toContain('thylacine');
            expect(await queued()).toBe(before);
        });
    });

    describe('4. a proposal that grew old', () => {
        it('can no longer be approved once a title was edited, says which item, and one proposed anew stands', async () => {
            const { first, second } = await plan();
            const token = await keyFor(SCOPES);
            const sent = [{ workItem: first.key, notBefore: '2027-03-08' }];
            const idOf = ({ result }: Answered) => (result!.structuredContent!.proposalIds as string[])[0]!;
            const old = idOf(await send(token, sent));
            const { version } = await prisma.workItem.findUniqueOrThrow({ where: { id: second.id }, select: { version: true } });
            await updateWorkItem(max(), second.id, { title: 'Paint the walls white' }, version);
            await expect(approveAgentProposal(olive(), old)).rejects.toMatchObject({
                status: 409,
                message: `${second.key} changed since this was proposed. Reject the proposal and ask again.`,
                details: expect.objectContaining({ reason: PM_SCHEDULE_CHANGE_OUTDATED }),
            });
            expect(await standing(first)).toEqual([['2027-03-01', '2027-03-02', world.users.max]]);

            await approveAgentProposal(olive(), idOf(await send(token, sent)));
            expect(await standing(first, second)).toEqual([['2027-03-08', '2027-03-09', world.users.max], ['2027-03-10', '2027-03-11', world.users.max]]);
        });
    });
});
