/**
 * What an agent proposes in a run stands in its session (Islestone module, H7),
 * against a real database as `app_user`. Whole runs, from the hand-over through the
 * worker's own body to the work item's page, against a model scripted on the wire:
 *
 *   - an agent that closes or reassigns its item by itself ends its session with
 *     that write, and the session still names it;
 *   - so does the session of a run that a person stops while its proposal waits;
 *   - the run's result adds nothing twice, also when a release from before this one
 *     settles it, or when it comes again;
 *   - what may not be shown is not, what does not fit is not written, and a write
 *     that nobody decides is not made without its entry;
 *   - the item's audit entries lead to the session, also once the run's rows are gone.
 *
 * An agent with a key of its own is held in `pm-delegate-automatic`.
 */
import type { PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';

jest.mock('@/app-layer/jobs/queue', () => ({ ...jest.requireActual('@/app-layer/jobs/queue'), enqueue: jest.fn(async () => ({ id: 'job' })) }));

import { buildTenantSystemJobContext } from '@/app-layer/context-system';
import { DelegateRepository } from '@/app-layer/repositories/pm/DelegateRepository';
import { approveAgentProposal } from '@/app-layer/usecases/agent-proposals';
import { getWorkItemDelegate, stopDelegate } from '@/app-layer/usecases/pm/delegate';
import { nameQueuedProposal } from '@/app-layer/usecases/pm/delegate-entry';
import { settleDelegateRun } from '@/app-layer/usecases/pm/delegate-runs';
import { getWorkItem } from '@/app-layer/usecases/pm/work-item';
import { runInTenantContext } from '@/lib/db-context';
import type { ProposalQueued } from '@/lib/modules/agent-proposal-types';
import { runInPmContext } from '@/lib/pm/db-context';
import { DELEGATE_LIMITS } from '@/lib/pm/delegate/types';

import { prismaTestClient } from '../helpers/db';
import { PmAgentWorld } from '../helpers/pm-agent-world';
import { call, say, ScriptedModel, type Block } from '../helpers/scripted-model';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);

const world = new PmAgentWorld(prisma, 'pm-entry');
const model = new ScriptedModel();
const { max, olive } = world;

const ENV: Record<string, string> = {
    AGENT_PROFILES: '1',
    AGENT_DRIVER_TOOL_RUNNER: '1',
    ANTHROPIC_API_KEY: 'sk-ant-entry-faux', // pragma: allowlist secret -- a placeholder; the script answers every request
};
const saved = Object.fromEntries(Object.keys(ENV).map((k) => [k, process.env[k]]));
/** The example key of a provider's own documentation, put together here so that the secret scan does not read one. */
const SECRET = `AKIA${'IOSFODNN7EXAMPLE'}`;

const CHANGE = 'pm_propose_work_item_change';
const ASSIGNMENT = 'pm_propose_assignment';
const TOOLS = ['pm_get_work_item', CHANGE, ASSIGNMENT, 'pm_propose_comment'];
const WHY = 'The boards have arrived.';

const system = () => buildTenantSystemJobContext({ tenantId: world.a.tenantId, job: 'pm-delegate-session-sweep' });
/** An Owner lets the agent use its tools without an approval, or takes that back. */
const byItself = (on: boolean) =>
    prisma.registeredAgentTool.updateMany({ where: { tenantId: world.a.tenantId, toolName: { not: 'pm_get_work_item' } }, data: on ? { automaticByUserId: world.users.olive, automaticAt: new Date() } : { automaticByUserId: null, automaticAt: null } });

async function handed(title: string) {
    const item = await world.item(title, { assigneeId: world.users.max });
    const runId = await world.handOver(item.id, 'Order the boards');
    const { id: requestId, subjectId: sessionId } = await prisma.moduleAgentRun.findFirstOrThrow({ where: { tenantId: world.a.tenantId, runId } });
    return { item, runId, requestId, sessionId };
}
const suggest = (name: string, item: unknown, rationale: string | undefined = WHY): Block => call(`toolu_${randomUUID().slice(0, 8)}`, name, { items: [item], ...(rationale ? { rationale } : {}) });
const proposalOf = async (runId: string) => prisma.agentProposal.findFirstOrThrow({ where: { runId } });
const entries = async (itemId: string) => (await world.session(itemId)).entries.map((e) => [e.kind, e.text, e.proposalId]);
/** The marks on the item's audit entries that say what they were made through. */
const marks = async (itemId: string) =>
    (await prisma.auditLog.findMany({ where: { tenantId: world.a.tenantId, entityId: itemId }, select: { metadataJson: true } })).map((e) => e.metadataJson as Record<string, unknown> | null).filter((m) => m?.agentProposalId);

describeFn('what an agent proposes in a run stands in its session', () => {
    beforeAll(async () => {
        Object.assign(process.env, ENV);
        await world.open({ tools: TOOLS });
        const { tenantId } = world.a;
        const { id: cardId } = await prisma.agentPolicyCard.create({ data: { tenantId, agentId: world.agentId, currentVersion: 1 } });
        await prisma.agentPolicyCardVersion.create({
            data: { tenantId, cardId, version: 1, permittedTools: TOOLS, maxDataScope: 'WRITE_TENANT_DATA', maxAutonomyLevel: 3, maxActionsPerRun: 100, maxActionsPerDay: 1000, escalationTriggers: [], approvalRung: 'AUTO_APPROVAL' },
        });
    });
    beforeEach(() => byItself(false));
    afterAll(async () => {
        model.restore();
        for (const [key, value] of Object.entries(saved)) {
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
        }
        await prisma.agentPolicyCard.deleteMany({ where: { tenantId: world.a.tenantId } });
        await world.close();
    });

    it.each([
        ['closes its item', CHANGE, 'ITEM_CLOSED', async () => ({ statusId: (await prisma.workflowState.findFirstOrThrow({ where: { tenantId: world.a.tenantId, teamId: world.a.teamId, category: 'DONE' } })).id })],
        ['gives its item to somebody else', ASSIGNMENT, 'ASSIGNEE_CHANGED', async () => ({ assigneeId: world.users.olive })],
    ])('an agent that %s by itself ends its session with that, and the session names it', async (_what, name, endReason, to) => {
        await byItself(true);
        const { item, runId, requestId, sessionId } = await handed('Order oak');
        model.play([[suggest(name, { workItem: item.key, ...(await to()) })]]);
        await world.work(runId);

        const { id, status } = await proposalOf(runId);
        expect(status).toBe('AUTOMATIC');
        expect(await world.session(item.id)).toMatchObject({ id: sessionId, status: 'COMPLETE', endReason });
        expect(await entries(item.id)).toEqual([['PROMPT', 'Order the boards', null], ['ACTION', WHY, id]]);
        expect((await getWorkItemDelegate(max(), item.id)).proposals).toEqual([expect.objectContaining({ id, sessionId, state: 'AUTOMATIC' })]);

        // Months later the run's own rows are deleted, and the trail still leads from the change to the session.
        await prisma.moduleAgentRun.delete({ where: { id: requestId } });
        const made = await marks(item.id);
        expect(made.length).toBeGreaterThan(0);
        for (const mark of made) expect(mark).toMatchObject({ via: 'agent-automatic', agentProposalId: id, delegateSessionId: sessionId });
    });

    it('a person who stops the agent while its proposal waits still finds it in the session, and decides it there', async () => {
        const { item, runId, sessionId } = await handed('Order pine');
        let meanwhile: unknown;
        model.play([
            [suggest(CHANGE, { workItem: item.key, title: 'Order pine today' })],
            async () => {
                meanwhile = await entries(item.id);
                await stopDelegate(max(), item.id);
                return [say('Prepared by an AI assistant. Done.')];
            },
        ]);
        await world.work(runId);
        const { id } = await proposalOf(runId);
        expect(await world.session(item.id)).toMatchObject({ endReason: 'ENDED_BY_PERSON' });
        expect(await entries(item.id)).toEqual([['PROMPT', 'Order the boards', null], ['ACTION', WHY, id]]);
        // It stood there as it was queued, while the run still worked.
        expect(meanwhile).toEqual(await entries(item.id));
        expect((await getWorkItemDelegate(max(), item.id)).proposals).toEqual([expect.objectContaining({ id, sessionId, state: 'WAITING' })]);

        await approveAgentProposal(olive(), id);
        expect((await getWorkItem(max(), item.id)).title).toBe('Order pine today');
        expect(await marks(item.id)).toEqual([expect.objectContaining({ via: 'agent-proposal', agentProposalId: id, delegateSessionId: sessionId })]);
    });

    it('the run’s result adds nothing twice, however often it comes', async () => {
        const { item, runId, requestId, sessionId } = await handed('Order ash');
        // The second gives no reason, so the entry says no more than that there is one.
        model.play([[suggest(CHANGE, { workItem: item.key, priority: 'HIGH' }), suggest('pm_propose_comment', { workItem: item.key, comment: 'Which floor?' }, '')], [say('The boards are ordered.')]]);
        await world.work(runId);
        const ids = (await prisma.agentProposal.findMany({ where: { runId }, orderBy: { createdAt: 'asc' } })).map((p) => p.id);
        const all = [['PROMPT', 'Order the boards', null], ['ACTION', WHY, ids[0]], ['ACTION', 'Proposed a change.', ids[1]], ['RESPONSE', 'The boards are ordered.', null]];
        expect(await entries(item.id)).toEqual(all);
        const again = { id: requestId, subjectId: sessionId, agentId: world.agentId, asUserId: world.users.max, runId, outcome: 'ANSWERED' as const, text: 'Again.', proposals: ids.map((id) => ({ id, rationale: 'Again', automatic: false })) };
        await settleDelegateRun(await system(), again);
        expect(await entries(item.id)).toEqual(all);
    });

    /** A run that proposed and has not ended, as another container would find it. What fails in `then` is thrown by `during`: inside the answer the engine would take it for the model's. */
    async function underWay(title: string) {
        const at = await handed(title);
        const during = async (then: (id: string) => Promise<void>): Promise<string> => {
            let done: Promise<string> | undefined;
            model.play([
                [suggest(CHANGE, { workItem: at.item.key, title: `${title} today` })],
                async () => {
                    done = proposalOf(at.runId).then(async ({ id }) => {
                        await then(id);
                        return id;
                    });
                    await done.catch(() => undefined);
                    return [say('The boards are ordered.')];
                },
            ]);
            await world.work(at.runId);
            if (!done) throw new Error('the run asked its model once only');
            return done;
        };
        return { ...at, during };
    }

    it('a result that a container of the release before settles after the entry leaves one proposal to decide', async () => {
        const { item, requestId, sessionId, during } = await underWay('Order elm');
        const ctx = await system();
        const id = await during((proposalId) =>
            // What that release does with a run's end: it asks for no entry before it writes.
            runInPmContext(ctx, async (db) => {
                await DelegateRepository.holdItem(db, ctx, sessionId);
                const session = (await DelegateRepository.runEnded(db, ctx, sessionId, requestId))!;
                await DelegateRepository.addActions(db, ctx, session, [{ text: 'Proposed a change that waits for a person’s approval.', proposalId }]);
                await DelegateRepository.addEntry(db, ctx, session, { kind: 'RESPONSE', text: 'Settled there.' });
                await DelegateRepository.end(db, ctx, session, { status: 'COMPLETE', endReason: 'FINISHED' }, new Date());
            }),
        );
        // The same result, told to this release afterwards, changes nothing.
        expect((await entries(item.id)).map(([kind, , proposalId]) => [kind, proposalId])).toEqual([['PROMPT', null], ['ACTION', id], ['ACTION', id], ['RESPONSE', null]]);
        expect((await getWorkItemDelegate(max(), item.id)).proposals).toEqual([expect.objectContaining({ id, sessionId, state: 'WAITING' })]);
        await approveAgentProposal(olive(), id);
        expect(await marks(item.id)).toEqual([expect.objectContaining({ agentProposalId: id, delegateSessionId: sessionId })]);
    });

    it('a result that comes while a proposal is named waits for its entry, and names it no second time', async () => {
        const { item, sessionId, requestId, runId, during } = await underWay('Order fir');
        const ctx = await system();
        await during(async (first) => {
            const second = randomUUID();
            const queued: ProposalQueued = { proposalId: second, by: { agentId: world.agentId, runRequestId: requestId }, runSubjectId: sessionId, rationale: null };
            let settled: Promise<void> | undefined;
            await runInTenantContext(olive(), async (db) => {
                await nameQueuedProposal(db, olive(), { workItemId: item.id }, queued);
                const proposals = [first, second].map((id) => ({ id, rationale: 'Told by the result', automatic: false }));
                settled = settleDelegateRun(ctx, { id: requestId, subjectId: sessionId, agentId: world.agentId, asUserId: world.users.max, runId, outcome: 'ANSWERED', text: 'Settled.', proposals });
                await new Promise((done) => setTimeout(done, 300));
            });
            await settled;
            expect(await entries(item.id)).toEqual([['PROMPT', 'Order the boards', null], ['ACTION', WHY, first], ['ACTION', 'Proposed a change.', second], ['RESPONSE', 'Settled.', null]]);
        });
    });

    it('a full session takes no entry, and nothing is written there without one: a person decides', async () => {
        await byItself(true);
        const { item, runId, sessionId } = await handed('Order yew');
        await prisma.delegateSession.update({ where: { id: sessionId }, data: { lastSeq: DELEGATE_LIMITS.entries } });
        model.play([[suggest(CHANGE, { workItem: item.key, title: 'Order yew today' })]]);
        await world.work(runId);
        expect(await proposalOf(runId)).toMatchObject({ status: 'PENDING', automaticForUserId: null });
        expect((await getWorkItem(max(), item.id)).title).toBe('Order yew');
        expect(await prisma.delegateEntry.count({ where: { sessionId, proposalId: { not: null } } })).toBe(0);
        // Approved, it is made, and its mark names no session, since none tells of it.
        const { id } = await proposalOf(runId);
        await approveAgentProposal(olive(), id);
        const [mark] = await marks(item.id);
        expect(mark).toMatchObject({ via: 'agent-proposal', agentProposalId: id });
        expect(mark).not.toHaveProperty('delegateSessionId');
    });

    it('a reason with a secret is not shown, nor one from a run that read somebody’s own data elsewhere', async () => {
        const { item, runId, requestId, sessionId } = await handed('Order larch');
        const queued = (proposalId: string, by: Partial<ProposalQueued['by']>, rationale: string | null = WHY) =>
            runInTenantContext(olive(), (db) => nameQueuedProposal(db, olive(), { workItemId: item.id }, { proposalId, by: { agentId: world.agentId, runRequestId: requestId, ...by }, runSubjectId: sessionId, rationale }));
        model.play([
            [suggest(CHANGE, { workItem: item.key, title: 'Order larch today' })],
            async () => {
                await queued('with-a-secret', {}, `The key is ${SECRET}`);
                // Another run's, another agent's, or a call through the agent's key: not this session's work, whatever it is about.
                await queued('not-its-own-1', { runRequestId: 'another' });
                await queued('not-its-own-2', { agentId: 'another' });
                await queued('not-its-own-3', { runRequestId: null });
                await prisma.workflowRun.update({ where: { id: runId }, data: { readPersonalData: true } });
                await prisma.workflowStep.create({ data: { runId, tenantId: world.a.tenantId, seq: 900, kind: 'TOOL_CALL', toolCalled: 'crm_get_sales_metrics', status: 'DONE' } });
                return [suggest('pm_propose_comment', { workItem: item.key, comment: 'Which floor?' }, 'Their revenue fell.')];
            },
        ]);
        await world.work(runId);
        expect((await entries(item.id)).filter(([kind]) => kind === 'ACTION').map(([, text]) => text)).toEqual([WHY, 'Proposed a change.', 'Proposed a change.']);
        expect(await prisma.agentProposal.count({ where: { runId } })).toBe(2);
        expect(await prisma.delegateEntry.count({ where: { sessionId, proposalId: { startsWith: 'not-its-own' } } })).toBe(0);
    });
});
