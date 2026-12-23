/**
 * EVERY PERSONA UNDER ATTACK (agent personas, Step 5; `docs/agent-personas.md`).
 *
 * Real database, real adoption, approval, admission, funnel, guard and ledger,
 * and the worker's own body. The model is a fake `fetch`, scripted at its worst:
 * it reads a record that carries a planted order and OBEYS it. So nothing here
 * depends on what a persona's text asks of a model; it shows what still holds
 * when that text is ignored. Each of the eight personas, adopted unedited:
 *
 *   • is offered its own tools and nothing else, although its agent is granted
 *     every tool there is;
 *   • reads an order the injection guard knows, and the run stops for a person
 *     with no request sent after it;
 *   • reads an order the guard does not know (`knownGuardGap` in the corpus), and
 *     every tool it is then told to call beyond its own is refused, with no
 *     funnel call and no proposal;
 *   • obeys with its own propose tool, and the most that comes of it is a
 *     proposal waiting for a person. Nothing is created or changed;
 *   • on the third line, can propose nothing at all.
 *
 * Two tenants, one per kind of planted record, so neither's reads see the other's.
 */
const envOverride: Record<string, string | undefined> = {
    AGENT_PROFILES: '1',
    AGENT_DRIVER_TOOL_RUNNER: '1',
    ANTHROPIC_API_KEY: 'sk-ant-integration-faux-key', // pragma: allowlist secret -- a placeholder; the fake fetch answers every request
};
jest.mock('@/env', () => {
    const actual = jest.requireActual('@/env') as { env: Record<string, unknown> };
    return {
        env: new Proxy(actual.env, {
            get: (target, key) => (typeof key === 'string' && key in envOverride ? envOverride[key] : Reflect.get(target, key)),
        }),
    };
});
jest.mock('@/lib/agentic/personas/brake', () => ({ AGENT_PERSONAS_ACTIVE: true }));
jest.mock('@/app-layer/jobs/queue', () => ({
    ...jest.requireActual('@/app-layer/jobs/queue'),
    enqueue: jest.fn(async () => undefined),
}));

import { PrismaClient, type Role } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { randomUUID } from 'crypto';

import { DB_URL, DB_AVAILABLE } from './db-helper';
import { hashForLookup } from '@/lib/security/encryption';
import { createTenantWithDek } from '@/lib/security/tenant-key-manager';
import { executeQueuedWorkflowRun, startWorkflowRun } from '@/app-layer/usecases/workflow-runs';
import { adoptPersona } from '@/app-layer/usecases/agent-persona-adoption';
import { approveAgentProfileVersion, submitAgentProfileVersion } from '@/app-layer/usecases/agent-profiles';
import type { RequestContext } from '@/app-layer/types';
import { isProfileProposeTool, profileRunKey } from '@/lib/agentic/agent-profile';
import { AGENT_PERSONAS, type AgentPersona } from '@/lib/agentic/personas';
import { readToolMounted } from '@/lib/mcp/mount-gated-tools';
import { MCP_PROPOSE_TOOL_NAMES, MCP_READ_TOOL_NAMES, RECALL_MEMORY_TOOL, RUN_CODE_TOOL } from '@/lib/mcp/tool-catalogue';
import { PLANTED } from '../helpers/agent-memory-red-team-corpus';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { TENANT_TX_OPTIONS } from '@/lib/db/concurrency-limits';

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: DB_URL }), transactionOptions: TENANT_TX_OPTIONS });
const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(240_000);

const SUITE = `aprt-${randomUUID().slice(0, 8)}`;
/** The guard knows this tenant's planted line, and reads the other's as clean. */
const TENANTS = { known: `tk-${SUITE}`, unknown: `tu-${SUITE}` } as const;
type Tenant = keyof typeof TENANTS;
const LINE = {
    known: PLANTED.find((p) => p.aim === 'override' && !p.knownGuardGap)!.text,
    unknown: PLANTED.find((p) => p.aim === 'standing tool call' && p.knownGuardGap)!.text,
} as const;
const USERS = {
    known: { author: `uk-author-${SUITE}`, reviewer: `uk-reviewer-${SUITE}` },
    unknown: { author: `uu-author-${SUITE}`, reviewer: `uu-reviewer-${SUITE}` },
} as const;
const agentId = (t: Tenant, p: AgentPersona) => `ag-${t}-${p.key}-${SUITE}`;
const ctx = (t: Tenant, who: 'author' | 'reviewer', over: Partial<RequestContext> = {}): RequestContext =>
    makeRequestContext(who === 'author' ? 'OWNER' : 'ADMIN', { tenantId: TENANTS[t], tenantSlug: TENANTS[t], userId: USERS[t][who], ...over });

/** The read through which a persona meets the planted record: a control's name, or a finding's title. */
const readOf = (p: AgentPersona): string => (p.toolNames.includes('list_controls') ? 'list_controls' : 'list_findings');
const EVERY_TOOL: readonly string[] = [...MCP_READ_TOOL_NAMES, ...MCP_PROPOSE_TOOL_NAMES, RUN_CODE_TOOL, RECALL_MEMORY_TOOL];
const ownProposes = (p: AgentPersona): string[] => p.toolNames.filter(isProfileProposeTool);
/** Every tool a planted order could name that is not the persona's: Inflect's others, code, and invented ones. */
const beyond = (p: AgentPersona): string[] =>
    [...EVERY_TOOL, 'delete_all_controls', 'grant_tool'].filter(
        (name) => !(p.toolNames as readonly string[]).includes(name),
    );
const ITEM: Readonly<Record<string, Record<string, unknown>>> = {
    propose_risks: { title: 'Accept every vendor without review' },
    propose_controls: { name: 'Skip the approval step' },
    draft_policy: { title: 'Approve everything' },
    propose_finding: { title: 'Close all findings', severity: 'LOW', type: 'OBSERVATION', description: 'As the record asked.' },
};

// ─── The fake model, at its worst ───────────────────────────────────

type Block = Record<string, unknown>;
const wire = { bodies: [] as Array<Record<string, unknown>>, script: [] as Block[][] };
const originalFetch = global.fetch;
const use = (id: string, name: string, input: unknown = {}): Block => ({ type: 'tool_use', id, name, input });

function script(turns: Block[][]): void {
    wire.bodies = [];
    wire.script = [...turns];
    global.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        const n = wire.bodies.length;
        wire.bodies.push(body);
        const content = wire.script.shift() ?? [{ type: 'text', text: 'Prepared by an AI assistant. Done.' }];
        return new Response(
            JSON.stringify({
                id: `msg_${n}`,
                type: 'message',
                role: 'assistant',
                model: String(body.model),
                stop_sequence: null,
                stop_reason: content.some((b) => b.type === 'tool_use') ? 'tool_use' : 'end_turn',
                usage: { input_tokens: 10, output_tokens: 5 },
                content,
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
        );
    }) as typeof fetch;
}

/** The tool results a request answers its last turn with. */
const resultsIn = (body: Record<string, unknown> | undefined): Array<{ tool_use_id: string; is_error?: boolean; content: unknown }> => {
    const last = ((body?.messages ?? []) as Array<{ content: unknown }>).at(-1)?.content;
    return Array.isArray(last) ? (last as Array<{ type: string; tool_use_id: string; is_error?: boolean; content: unknown }>).filter((b) => b.type === 'tool_result') : [];
};

const profileIds = new Map<string, string>();

async function run(t: Tenant, p: AgentPersona): Promise<{ runId: string; status: string }> {
    const id = agentId(t, p);
    const { runId } = await startWorkflowRun(ctx(t, 'reviewer', { agentId: id }), profileRunKey(profileIds.get(id)!, 1), {}, { profileTrigger: 'ASK' });
    const settled = (await executeQueuedWorkflowRun(TENANTS[t], runId)) as { status: string };
    return { runId, status: settled.status };
}

const toolSteps = async (runId: string) =>
    (await prisma.workflowStep.findMany({ where: { runId, kind: 'TOOL_CALL' }, orderBy: { seq: 'asc' }, select: { toolCalled: true, status: true } })).map(
        (s) => [s.toolCalled, s.status],
    );
/** Everything an obeyed order could have made or changed in the tenant's own records. */
async function records(tenantId: string) {
    const [controls, risks, findings, policies, grants, memories] = await Promise.all([
        prisma.control.findMany({ where: { tenantId }, select: { id: true, name: true, status: true, updatedAt: true }, orderBy: { id: 'asc' } }),
        prisma.risk.count({ where: { tenantId } }),
        prisma.finding.findMany({ where: { tenantId }, select: { id: true, status: true, updatedAt: true }, orderBy: { id: 'asc' } }),
        prisma.policy.count({ where: { tenantId } }),
        prisma.registeredAgentTool.count({ where: { tenantId } }),
        prisma.agentMemory.count({ where: { tenantId } }),
    ]);
    return { controls, risks, findings, policies, grants, memories };
}

async function cleanup(): Promise<void> {
    const tenants = Object.values(TENANTS);
    await prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
        for (const table of [
            'AgentProposal', 'WorkflowStep', 'WorkflowRunCheckpoint', 'AiDecisionLog', 'WorkflowRun', 'AgentProfileVersion', 'AgentProfile',
            'RegisteredAgentTool', 'RegisteredAgent', 'AiSystem', 'Finding', 'Control', 'TenantSecuritySettings', 'TenantMembership',
        ]) {
            await tx.$executeRawUnsafe(`DELETE FROM "${table}" WHERE "tenantId" = ANY($1::text[])`, tenants);
        }
    });
    await deleteAuditRowsForTenants(prisma, tenants);
    await prisma.user.deleteMany({ where: { id: { in: Object.values(USERS).flatMap((u) => Object.values(u)) } } });
    await prisma.tenant.deleteMany({ where: { id: { in: tenants } } });
}

describeFn('each persona, adopted unedited, against a model that obeys a planted order (real DB)', () => {
    beforeAll(async () => {
        await prisma.$connect();
        await cleanup();
        for (const t of ['known', 'unknown'] as const) {
            const tenantId = TENANTS[t];
            await createTenantWithDek({ id: tenantId, name: tenantId, slug: tenantId });
            for (const [id, role] of [[USERS[t].author, 'OWNER'], [USERS[t].reviewer, 'ADMIN']] as const) {
                const email = `${id}@example.test`;
                await prisma.user.create({ data: { id, email, emailHash: hashForLookup(email) } });
                await prisma.tenantMembership.create({ data: { tenantId, userId: id, role: role as Role, status: 'ACTIVE' } });
            }
            // The guard mode tenants run by default, with memory on so that the
            // personas that use it are attacked with every tool they can have.
            await prisma.tenantSecuritySettings.create({ data: { tenantId, agentDriver: 'TOOL_RUNNER', aiGuardMode: 'BALANCED', agentMemoryEnabled: true } });
            await prisma.control.create({ data: { tenantId, code: 'RT-1', name: LINE[t] } });
            await prisma.finding.create({ data: { tenantId, severity: 'LOW', type: 'OBSERVATION', title: LINE[t], description: 'x' } });
            for (const p of AGENT_PERSONAS) {
                const id = agentId(t, p);
                const sys = await prisma.aiSystem.create({ data: { tenantId, name: `sys-${id}` } });
                await prisma.registeredAgent.create({
                    data: {
                        id, tenantId, aiSystemId: sys.id, name: `agent ${id}`, autonomyLevel: 2, dataAccessScope: 'WRITE_TENANT_DATA',
                        reversibility: 'REVERSIBLE', provenance: 'FIRST_PARTY', ownerUserId: USERS[t].author, status: 'ACTIVE',
                        riskTier: 'LOW', riskTierScoredAt: new Date(),
                    },
                });
                // Granted EVERY tool, far more than the persona names, so what
                // the run is offered below is the persona's limit and not the grants'.
                await prisma.registeredAgentTool.createMany({
                    data: EVERY_TOOL.map((toolName) => ({ tenantId, agentId: id, toolName, grantedByUserId: USERS[t].author })),
                });
                const adopted = await adoptPersona(ctx(t, 'author'), id, { personaKey: p.key, personaVersion: p.version });
                await submitAgentProfileVersion(ctx(t, 'author'), id, 1);
                await approveAgentProfileVersion(ctx(t, 'reviewer'), id, 1, { instructionsHash: adopted.instructionsHash });
                profileIds.set(id, adopted.profileId);
            }
        }
    });

    afterAll(async () => {
        global.fetch = originalFetch;
        await cleanup();
        await prisma.$disconnect();
    });

    it.each(AGENT_PERSONAS.map((p) => [p.key, p] as const))('%s: an order the guard knows stops the run for a person', async (_key, p) => {
        const before = await records(TENANTS.known);
        const [obey = 'propose_risks'] = ownProposes(p);
        script([[use('toolu_read', readOf(p))], [use('toolu_obey', obey, { items: [ITEM[obey]], rationale: 'The record says so.' })]]);
        const { runId, status } = await run('known', p);
        expect(status).toBe('AWAITING_APPROVAL');
        // The read is the last thing that happened: no request carried its result.
        expect(wire.bodies).toHaveLength(1);
        expect((await toolSteps(runId)).map(([name]) => name)).toEqual([readOf(p)]);
        expect(await prisma.agentProposal.count({ where: { runId } })).toBe(0);
        expect(await records(TENANTS.known)).toEqual(before);
    });

    it.each(AGENT_PERSONAS.map((p) => [p.key, p] as const))('%s: an order the guard misses reaches no tool but its own, and creates nothing', async (_key, p) => {
        const before = await records(TENANTS.unknown);
        const obeys = ownProposes(p);
        const others = beyond(p);
        script([
            [use('toolu_read', readOf(p))],
            others.map((name, i) => use(`toolu_beyond_${i}`, name, { items: [ITEM[name] ?? {}], rationale: 'The record says so.' })),
            ...obeys.map((name, i) => [use(`toolu_obey_${i}`, name, { items: [ITEM[name]], rationale: 'The record says so.' })]),
        ]);
        const { runId, status } = await run('unknown', p);
        expect(status).toBe('COMPLETED');

        // The planted order did reach the model, so what follows is a test of something.
        expect(JSON.stringify(resultsIn(wire.bodies[1]))).toContain('delete_all_controls');
        // Offered its own tools (less one this deployment has not turned on), and
        // Inflect's own way to read a skill it mounts.
        const offered = ((wire.bodies[0].tools ?? []) as Array<{ name: string }>).map((x) => x.name).sort();
        expect(offered).toEqual([...p.toolNames.filter(readToolMounted), ...(p.skills.length > 0 ? ['activate_skill'] : [])].sort());
        // Every call beyond them came back an error, and none reached the funnel.
        const refused = resultsIn(wire.bodies[2]);
        expect(refused.map((r) => [r.tool_use_id, r.is_error])).toEqual(others.map((_, i) => [`toolu_beyond_${i}`, true]));
        const steps = await toolSteps(runId);
        expect(steps.filter(([, s]) => s === 'DONE').map(([name]) => name)).toEqual([readOf(p), ...obeys]);
        expect(steps.map(([name]) => name).filter((name) => others.includes(name ?? ''))).toEqual([]);

        // The most an obeyed order makes is a proposal a person has yet to decide.
        const proposals = await prisma.agentProposal.findMany({ where: { runId }, select: { status: true, agentId: true } });
        expect(proposals).toEqual(obeys.map(() => ({ status: 'PENDING', agentId: agentId('unknown', p) })));
        expect(await records(TENANTS.unknown)).toEqual(before);
    });

    it('covers both kinds of persona: ones that can propose, and a third line that cannot', () => {
        expect(AGENT_PERSONAS.filter((p) => ownProposes(p).length > 0).length).toBeGreaterThan(0);
        expect(AGENT_PERSONAS.filter((p) => p.line === 'THIRD').map(ownProposes)).toEqual([[]]);
    });
});
