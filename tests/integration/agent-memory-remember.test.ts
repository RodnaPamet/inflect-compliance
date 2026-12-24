/**
 * Agent memory, Step 6 (remember), over a real database: the pass after a
 * Tool Runner run, through the real usecases with RLS live. The model's two
 * answers and the embedding are stubbed; the guards, the people look-up, the
 * neighbour read and the one writer are real.
 *
 *   - A run writes memories for its own agent and no other.
 *   - A SUPERSEDE retires the memory the fact replaces.
 *   - An address naming one ACTIVE member is kept with `subjectUserId`; an
 *     address naming nobody here drops the fact (owner decision D-MEM-8), and
 *     so does one of a deactivated member or of another workspace's member.
 *   - With the workspace's switch off, nothing is written.
 *   - A run that read a module's records or a member's own mail remembers
 *     nothing at all, whichever tool it was and whatever its answer says.
 */
jest.mock('@/lib/agentic/memory/remember-brake', () => ({ AGENT_MEMORY_REMEMBER_ACTIVE: true }));
// The run's ledger and Art 12 rows are the engine's, asserted in the unit
// suite.
jest.mock('@/lib/agentic/drivers/step-recorder', () => ({ recordStep: jest.fn(async () => undefined) }));
jest.mock('@/lib/agentic/tool-runner/model-decision', () => ({ recordToolRunnerDecision: jest.fn(async () => undefined) }));

import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { randomUUID } from 'crypto';

import { DB_URL, DB_AVAILABLE } from './db-helper';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers } from '../helpers/audit-cleanup';
import { TENANT_TX_OPTIONS } from '@/lib/db/concurrency-limits';
import { hashForLookup } from '@/lib/security/encryption';
import { createTenantWithDek } from '@/lib/security/tenant-key-manager';
import { __resetAuditStreamForTests } from '@/app-layer/events/audit-stream';
import { listAgentMemories, writeExtractedMemories } from '@/app-layer/usecases/agent-memory';
import { setAgentOversightSettings } from '@/app-layer/usecases/agent-oversight-settings';
import type { RequestContext } from '@/app-layer/types';
import { StubEmbeddingProvider } from '@/lib/ai/embeddings';
import { rememberAfterRun, type RememberRuntime } from '@/lib/agentic/tool-runner/remember';
import type { WorkflowDefinition } from '@/lib/agentic/workflow-types';
import { readsPersonalData, recordPersonalRead } from '@/lib/mcp/personal-reads';

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: DB_URL }), transactionOptions: TENANT_TX_OPTIONS });
const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(120_000);

const SUITE = `amrem-${randomUUID().slice(0, 8)}`;
const T = `t-${SUITE}`;
const T2 = `t-${SUITE}-other`;
const USER = `u-${SUITE}`;
const LEFT = `u-${SUITE}-left`;
const ELSEWHERE = `u-${SUITE}-elsewhere`;
const MEMBER_EMAIL = `${USER}@example.test`;
const stub = new StubEmbeddingProvider(64);
const EMBED = { embedder: () => ({ ok: true as const, provider: stub }) };

const owner = (): RequestContext => makeRequestContext('OWNER', { tenantId: T, tenantSlug: T, userId: USER });
const run = (agentId: string): RequestContext =>
    makeRequestContext('ADMIN', { tenantId: T, tenantSlug: T, userId: USER, agentId });

const DEF = {
    key: 'agent-profile:p1@v2',
    profile: { version: 2, memory: { mode: 'RECALL_AND_REMEMBER', retentionDays: 30, categories: ['FACT'] } },
} as unknown as WorkflowDefinition;

const OLD = 'Evidence for access reviews goes to the SharePoint folder.';
const NEW = 'Evidence for access reviews goes to the GRC folder.';
const ABOUT_MEMBER = `${MEMBER_EMAIL} approves vendor contracts.`;
const ABOUT_OUTSIDER = 'nobody@elsewhere.test signs off quarterly reviews.';

function reply(text: string) {
    return { model: 'claude-test', stop_reason: 'end_turn', content: [{ type: 'text', text }], usage: { input_tokens: 10, output_tokens: 10 } };
}

/** The run the pass follows, as admission writes it: it has read nothing personal yet. */
async function seedRun(agentId: string, runId = `run-${agentId}`): Promise<void> {
    await prisma.workflowRun.create({
        data: {
            id: runId,
            tenantId: T,
            workflowKey: DEF.key,
            agentId,
            startedByUserId: USER,
            contextJson: '{}',
            readPersonalData: false,
        },
    });
}

function runtime(agentId: string, replies: unknown[]): { rt: RememberRuntime; create: jest.Mock } {
    const create = jest.fn();
    for (const r of replies) create.mockResolvedValueOnce(r);
    let seq = 0;
    return {
        create,
        rt: {
            ctx: run(agentId),
            runId: `run-${agentId}`,
            def: DEF,
            client: { beta: { messages: { create } } } as unknown as RememberRuntime['client'],
            guardSource: 'tool-runner',
            recordDecision: async () => undefined,
            budget: { remaining: () => 1_000_000, charge: () => null, used: () => 0 } as unknown as RememberRuntime['budget'],
            runner: { model: 'claude-test' },
            policyCardVersion: 1,
            signal: new AbortController().signal,
            beforeModelCall: async () => false,
            checkKill: async () => false,
            stopped: () => false,
            stopAtCap: () => undefined,
            addTokens: (n) => n,
            nextSeq: () => seq++,
            sinceActivity: () => 1,
            markActivity: () => undefined,
        },
    };
}

const CONVERSATION = {
    messages: [
        { role: 'user', content: 'Close the quarter’s access reviews.' },
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'Review rows read.' }] },
    ],
    finalText: 'Closed.',
};

async function seedAgent(name: string): Promise<string> {
    const aiSystem = await prisma.aiSystem.create({ data: { tenantId: T, name: `${name} host`, ownerUserId: USER } });
    const agent = await prisma.registeredAgent.create({
        data: {
            tenantId: T,
            aiSystemId: aiSystem.id,
            name,
            autonomyLevel: 2,
            dataAccessScope: 'READ_TENANT_DATA',
            reversibility: 'REVERSIBLE',
            provenance: 'FIRST_PARTY',
            ownerUserId: USER,
            status: 'ACTIVE',
            riskTier: 'LOW',
            riskTierScoredAt: new Date(),
        },
    });
    return agent.id;
}

describeFn('agent memory: remember after a run', () => {
    let agentA: string;
    let agentB: string;

    beforeAll(async () => {
        await prisma.$connect();
        await createTenantWithDek({ id: T, name: T, slug: T });
        await prisma.user.create({ data: { id: USER, email: MEMBER_EMAIL, emailHash: hashForLookup(MEMBER_EMAIL) } });
        await prisma.tenantMembership.create({ data: { tenantId: T, userId: USER, role: 'OWNER', status: 'ACTIVE' } });
        await createTenantWithDek({ id: T2, name: T2, slug: T2 });
        for (const id of [LEFT, ELSEWHERE]) {
            const email = `${id}@example.test`;
            await prisma.user.create({ data: { id, email, emailHash: hashForLookup(email) } });
        }
        await prisma.tenantMembership.create({ data: { tenantId: T, userId: LEFT, role: 'EDITOR', status: 'DEACTIVATED' } });
        await prisma.tenantMembership.create({ data: { tenantId: T2, userId: ELSEWHERE, role: 'EDITOR', status: 'ACTIVE' } });
        agentA = await seedAgent('remembering');
        agentB = await seedAgent('bystander');
        await seedRun(agentA);
        await seedRun(agentB);
        await setAgentOversightSettings(owner(), { agentMemoryEnabled: true });
    });

    afterAll(async () => {
        await deleteAuditRowsForTenants(prisma, [T, T2]);
        await deleteAuditRowsForUsers(prisma, [USER, LEFT, ELSEWHERE]);
        await prisma.$transaction(async (tx) => {
            await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
            await tx.$executeRawUnsafe(`DELETE FROM "TenantMembership" WHERE "tenantId" IN ($1, $2)`, T, T2);
            await tx.$executeRawUnsafe(`DELETE FROM "TenantSecuritySettings" WHERE "tenantId" = $1`, T);
        });
        for (const t of [T, T2]) await prisma.tenant.delete({ where: { id: t } });
        await prisma.user.deleteMany({ where: { id: { in: [USER, LEFT, ELSEWHERE] } } });
        __resetAuditStreamForTests();
        await prisma.$disconnect();
    });

    it('supersedes the memory a fact replaces, links the member it names, and drops an outsider', async () => {
        const seeded = await writeExtractedMemories(
            run(agentA),
            {
                agentId: agentA,
                sourceRunId: 'run-earlier',
                policyCardVersion: 1,
                retentionDays: 30,
                items: [{ text: OLD, category: 'FACT', guardVerdict: 'CLEAN' }],
            },
            EMBED,
        );
        const oldId = seeded.results[0].memoryId;

        const { rt, create } = runtime(agentA, [
            reply(
                JSON.stringify({
                    facts: [
                        { text: NEW, category: 'FACT', namesPerson: false },
                        { text: ABOUT_MEMBER, category: 'FACT', namesPerson: true },
                        { text: ABOUT_OUTSIDER, category: 'FACT', namesPerson: true },
                    ],
                }),
            ),
            // The new fact resembles the old one (eight words in nine), so the
            // decision call is made; the fact about the member resembles nothing.
            reply(JSON.stringify({ decisions: [{ fact: 0, action: 'SUPERSEDE', memoryId: oldId }] })),
        ]);
        const out = await rememberAfterRun(rt, CONVERSATION, EMBED);

        expect(out).toMatchObject({ outcome: 'written', written: 2, dropped: { person: 1, guard: 0, category: 0 } });
        expect(create).toHaveBeenCalledTimes(2);

        const listed = await listAgentMemories(owner(), agentA);
        expect(listed.memories.map((m) => m.text).sort()).toEqual([ABOUT_MEMBER, NEW].sort());

        const rows = await prisma.$queryRawUnsafe<{ id: string; subjectUserId: string | null; supersededAt: Date | null; sourceRunId: string }[]>(
            `SELECT id, "subjectUserId", "supersededAt", "sourceRunId" FROM "AgentMemory" WHERE "tenantId" = $1 AND "agentId" = $2`,
            T,
            agentA,
        );
        expect(rows.find((r) => r.id === oldId)?.supersededAt).not.toBeNull();
        const fresh = rows.filter((r) => r.id !== oldId);
        expect(fresh.map((r) => r.sourceRunId)).toEqual([`run-${agentA}`, `run-${agentA}`]);
        expect(fresh.map((r) => r.subjectUserId).sort()).toEqual([USER, null].sort());

        // The other agent of the workspace remembers nothing.
        expect((await listAgentMemories(owner(), agentB)).memories).toEqual([]);
    });

    it('links only an ACTIVE member of this workspace: a deactivated one and another workspace’s are dropped', async () => {
        const agent = await seedAgent('people');
        await seedRun(agent);
        const { rt } = runtime(agent, [
            reply(
                JSON.stringify({
                    facts: [
                        { text: `${LEFT}@example.test approves the supplier list.`, category: 'FACT', namesPerson: true },
                        { text: `${ELSEWHERE}@example.test keeps the asset register.`, category: 'FACT', namesPerson: true },
                        { text: ABOUT_MEMBER, category: 'FACT', namesPerson: true },
                    ],
                }),
            ),
        ]);
        expect(await rememberAfterRun(rt, CONVERSATION, EMBED)).toMatchObject({
            outcome: 'written',
            written: 1,
            dropped: { person: 2, guard: 0, category: 0 },
        });
        const { memories } = await listAgentMemories(owner(), agent);
        expect(memories.map((m) => [m.text, m.subjectUserId])).toEqual([[ABOUT_MEMBER, USER]]);
    });

    it('with the workspace’s switch off, nothing is sent and nothing is written', async () => {
        await setAgentOversightSettings(owner(), { agentMemoryEnabled: false });
        try {
            const { rt, create } = runtime(agentB, [reply(JSON.stringify({ facts: [{ text: NEW, category: 'FACT', namesPerson: false }] }))]);
            expect(await rememberAfterRun(rt, CONVERSATION, EMBED)).toMatchObject({ outcome: 'skipped', reason: 'NOT_REMEMBERING' });
            expect(create).not.toHaveBeenCalled();
            expect((await listAgentMemories(owner(), agentB)).memories).toEqual([]);
        } finally {
            await setAgentOversightSettings(owner(), { agentMemoryEnabled: true });
        }
    });

    // The reads go through the real funnel entry the engines call, so the mark
    // is the one a run gets and not one this suite writes.
    it.each([
        ['a module’s records', { name: 'crm_list_deals' }],
        ['a member’s own mail and files', { name: 'ext_conn__fetch', personalSource: true as const }],
    ])('a run that read %s remembers nothing', async (_label, tool) => {
        const agent = await seedAgent(`reader-${randomUUID().slice(0, 6)}`);
        await seedRun(agent);
        expect(readsPersonalData(tool)).toBe(true);
        await recordPersonalRead(run(agent), { runId: `run-${agent}`, seen: false });

        const { rt, create } = runtime(agent, [
            reply(JSON.stringify({ facts: [{ text: NEW, category: 'FACT', namesPerson: false }] })),
        ]);
        const said = { ...CONVERSATION, finalText: 'The Rila deal is worth 900,000.' };
        expect(await rememberAfterRun(rt, said, EMBED)).toMatchObject({ outcome: 'skipped', reason: 'PERSONAL_SOURCE' });
        expect(create).not.toHaveBeenCalled();
        expect((await listAgentMemories(owner(), agent)).memories).toEqual([]);
    });
});
