/**
 * Two workspaces of one organization that hold the PM module, the first with an
 * agent that runs here: registered, granted tools, with an approved version that
 * a hand-over may start. For the suites that let a run go all the way, from the
 * hand-over through the worker's own body to what the work item then says
 * (Islestone module 6.6a, H6).
 *
 * The caller mocks `@/env` (`AGENT_PROFILES`, `AGENT_DRIVER_TOOL_RUNNER`,
 * `ANTHROPIC_API_KEY`) and the queue: `jest.mock` belongs to a test file.
 */
import type { PrismaClient, Role } from '@prisma/client';
import { randomUUID } from 'crypto';

import type { RequestContext } from '@/app-layer/types';
import { approveAgentProfileVersion, createAgentProfile, createAgentProfileVersion, submitAgentProfileVersion } from '@/app-layer/usecases/agent-profiles';
import { deliverModuleAgentRunResults } from '@/app-layer/usecases/module-agent-run-results';
import { delegateWorkItem, getWorkItemDelegate } from '@/app-layer/usecases/pm/delegate';
import { createProject } from '@/app-layer/usecases/pm/project';
import { createTeam } from '@/app-layer/usecases/pm/team';
import { createWorkItem } from '@/app-layer/usecases/pm/work-item';
import { listWorkItemTypes } from '@/app-layer/usecases/pm/work-item-type';
import { executeQueuedWorkflowRun } from '@/app-layer/usecases/workflow-runs';
import { TURN_CAP_MAX } from '@/lib/agentic/turn-caps';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { hashForLookup } from '@/lib/security/encryption';
import { createTenantWithDek } from '@/lib/security/tenant-key-manager';

import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from './audit-cleanup';
import { makeRequestContext } from './make-context';

export interface AgentWorldSide {
    tenantId: string;
    teamId: string;
    projectId: string;
    typeId: string;
    typeName: string;
}
type Who = 'olive' | 'adam' | 'max' | 'bea';

/** Tables a run of an agent that was handed an item writes by design: its session, and what it said there. */
const SESSION_TABLES = ['DelegateSession', 'DelegateEntry'];

export class PmAgentWorld {
    readonly a: AgentWorldSide;
    readonly b: AgentWorldSide;
    readonly users: Record<Who, string> = { olive: '', adam: '', max: '', bea: '' };
    agentId = '';
    private orgId = '';
    private readonly savedFlag = process.env.MODULE_PREVIEW_PM_TENANTS;
    private tables: string[] = [];

    constructor(
        readonly prisma: PrismaClient,
        private readonly suite: string,
    ) {
        const run = randomUUID().slice(0, 8);
        const side = (letter: string): AgentWorldSide => ({ tenantId: `${suite}-${letter}-${run}`, teamId: '', projectId: '', typeId: '', typeName: '' });
        this.a = side('a');
        this.b = side('b');
    }

    private as(who: Who, side: AgentWorldSide, role: Role, pmRole: string): RequestContext {
        const moduleRoles = { PM: pmRole };
        return makeRequestContext(role, {
            requestId: randomUUID(),
            tenantId: side.tenantId,
            tenantSlug: side.tenantId,
            userId: this.users[who],
            heldModules: ['PM'],
            moduleRoles,
            appPermissions: withModuleRoles(getPermissionsForRole(role), moduleRoles as never),
        });
    }
    /** Owns the first workspace. */
    olive = () => this.as('olive', this.a, 'OWNER', 'OWNER');
    /** A member of the first workspace: hands the items over, and asks the assistant. */
    max = () => this.as('max', this.a, 'EDITOR', 'MEMBER');
    /** Owns the second workspace. */
    bea = () => this.as('bea', this.b, 'OWNER', 'OWNER');

    /** `tools`: what the agent's version may use. `granted`: what its register grants it, which may be more. `instructions`: what the version tells it. */
    async open({ tools, granted = tools, instructions = 'Do the work you are handed.' }: { tools: readonly string[]; granted?: readonly string[]; instructions?: string }): Promise<void> {
        const { prisma, a, b } = this;
        process.env.MODULE_PREVIEW_PM_TENANTS = `${a.tenantId},${b.tenantId}`;
        // As many tool calls in one turn as an organization can allow: the loosest there is.
        this.orgId = (await prisma.organization.create({ data: { name: a.tenantId, slug: a.tenantId, agentMaxToolCallsPerTurn: TURN_CAP_MAX } })).id;
        await prisma.organizationModuleGrant.create({ data: { organizationId: this.orgId, module: 'PM' } });
        for (const { tenantId } of [a, b]) {
            await createTenantWithDek({ id: tenantId, name: tenantId, slug: tenantId, organization: { connect: { id: this.orgId } } });
            await prisma.tenantSecuritySettings.create({ data: { tenantId, agentDriver: 'TOOL_RUNNER' } });
        }
        for (const [who, side, role] of [['olive', a, 'OWNER'], ['adam', a, 'ADMIN'], ['max', a, 'EDITOR'], ['bea', b, 'OWNER']] as const) {
            const email = `${who}-${a.tenantId}@example.com`;
            this.users[who] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: who } })).id;
            await prisma.tenantMembership.create({ data: { tenantId: side.tenantId, userId: this.users[who], role } });
        }
        for (const [side, owner, prefix] of [[a, this.olive(), 'OUR'], [b, this.bea(), 'THR']] as const) {
            side.teamId = (await createTeam(owner, { name: 'Core' })).id;
            side.projectId = (await createProject(owner, { teamId: side.teamId, name: `Site ${prefix}`, keyPrefix: prefix })).id;
            const [type] = await listWorkItemTypes(owner);
            Object.assign(side, { typeId: type!.id, typeName: type!.name });
        }
        await this.agent(tools, granted, instructions);
        const named = await prisma.$queryRaw<Array<{ table_name: string }>>`
            SELECT table_name FROM information_schema.columns WHERE table_schema = 'pm' AND column_name = 'tenantId' ORDER BY 1`;
        this.tables = named.map((t) => t.table_name);
    }

    private async agent(tools: readonly string[], granted: readonly string[], instructions: string): Promise<void> {
        const { prisma, users } = this;
        const { tenantId } = this.a;
        const system = await prisma.aiSystem.create({ data: { tenantId, name: 'Host', ownerUserId: users.olive } });
        this.agentId = (
            await prisma.registeredAgent.create({
                data: {
                    tenantId, aiSystemId: system.id, name: 'Helper', autonomyLevel: 2, dataAccessScope: 'WRITE_TENANT_DATA', reversibility: 'REVERSIBLE',
                    provenance: 'FIRST_PARTY', ownerUserId: users.olive, status: 'ACTIVE', riskTier: 'LOW', riskTierScoredAt: new Date(),
                },
            })
        ).id;
        await prisma.registeredAgentTool.createMany({ data: granted.map((toolName) => ({ tenantId, agentId: this.agentId, toolName, grantedByUserId: users.olive })) });
        await this.inForce(1, await createAgentProfile(this.olive(), this.agentId, this.version(tools, instructions)));
    }
    private version = (tools: readonly string[], instructions: string, skills: readonly string[] = []) => ({
        instructions, toolNames: [...tools], skillRefs: skills.map((name) => ({ origin: 'repository' as const, name })), modelTier: 'balanced' as const, effort: 'medium' as const, maxTurns: 10,
        outputKind: 'ANSWER_AND_PROPOSALS' as const, allowedTriggers: ['ASK' as const, 'DELEGATION' as const],
    });
    private async inForce(version: number, { instructionsHash }: { instructionsHash: string }): Promise<void> {
        await submitAgentProfileVersion(this.olive(), this.agentId, version);
        await approveAgentProfileVersion(this.as('adam', this.a, 'ADMIN', 'ADMIN'), this.agentId, version, { instructionsHash });
    }

    /** The agent's second version: the same work, by these skills of the module. */
    async teach({ tools, skills, instructions = 'Do the work you are handed, by the skills you have.' }: { tools: readonly string[]; skills: readonly string[]; instructions?: string }): Promise<void> {
        await this.inForce(2, await createAgentProfileVersion(this.olive(), this.agentId, this.version(tools, instructions, skills)));
    }

    /** An item of the first workspace. */
    async item(title: string, over: Record<string, unknown> = {}): Promise<{ id: string; key: string }> {
        const { projectId, typeId } = this.a;
        return createWorkItem(this.olive(), { projectId, typeId, title, ...over } as never);
    }

    /** Max hands the item over, and gets the run that starts, still queued. */
    async handOver(itemId: string, text?: string): Promise<string> {
        const handed = await delegateWorkItem(this.max(), itemId, { agentId: this.agentId, ...(text === undefined ? {} : { text }) });
        const session = handed.sessions[0]!;
        const row = await this.prisma.delegateSession.findUniqueOrThrow({ where: { id: session.id }, select: { runRequestId: true, startRefusal: true } });
        const run = row.runRequestId && (await this.prisma.moduleAgentRun.findUnique({ where: { id: row.runRequestId }, select: { runId: true } }))?.runId;
        if (!run) throw new Error(`no run was started: ${row.startRefusal}`);
        return run;
    }

    /** The worker's own body for a queued run, then the job that tells the module how it ended. */
    async work(runId: string): Promise<string> {
        const { tenantId } = this.a;
        const settled = (await executeQueuedWorkflowRun(tenantId, runId)) as { status?: string; skipped?: string };
        await deliverModuleAgentRunResults({ tenantId });
        return settled.status ?? `skipped: ${settled.skipped}`;
    }
    session = async (itemId: string) => (await getWorkItemDelegate(this.max(), itemId)).sessions[0]!;

    /** One hash per PM table of both workspaces, each over whole rows: equal before and after means that no row was made, changed or deleted. */
    async rows(): Promise<Record<string, string>> {
        const both = [this.a.tenantId, this.b.tenantId];
        const one = (table: string) => `SELECT '${table}' AS name, count(*) || ':' || coalesce(md5(string_agg(md5(t::text), '' ORDER BY md5(t::text))), '') AS hash FROM pm."${table}" t WHERE "tenantId" = ANY($1::text[])`;
        const hashes = await this.prisma.$queryRawUnsafe<Array<{ name: string; hash: string }>>(this.tables.filter((t) => !SESSION_TABLES.includes(t)).map(one).join(' UNION ALL '), both);
        return Object.fromEntries(hashes.map(({ name, hash }) => [name, hash]));
    }

    async close(): Promise<void> {
        const { prisma } = this;
        if (this.savedFlag === undefined) delete process.env.MODULE_PREVIEW_PM_TENANTS;
        else process.env.MODULE_PREVIEW_PM_TENANTS = this.savedFlag;
        const tenants = [this.a.tenantId, this.b.tenantId];
        const mine = { where: { tenantId: { in: tenants } } };
        const userIds = Object.values(this.users);
        await prisma.knowledgeChunk.deleteMany(mine);
        await prisma.moduleAgentRun.deleteMany(mine);
        await prisma.agentProposal.deleteMany(mine);
        await prisma.agentKillSwitch.deleteMany(mine);
        await prisma.$transaction(async (tx) => {
            await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
            for (const table of ['WorkflowStep', 'WorkflowRunCheckpoint', 'AiDecisionLog', 'WorkflowRun', 'AgentProfileVersion', 'AgentProfile']) {
                await tx.$executeRawUnsafe(`DELETE FROM "${table}" WHERE "tenantId" = ANY($1::text[])`, tenants);
            }
        });
        await prisma.registeredAgentTool.deleteMany(mine);
        await prisma.registeredAgent.deleteMany(mine);
        await prisma.aiSystem.deleteMany(mine);
        await prisma.tenantSecuritySettings.deleteMany(mine);
        await deleteAuditRowsForTenants(prisma, tenants);
        await prisma.tenant.updateMany({ where: { id: { in: tenants } }, data: { deletedAt: new Date() } });
        await prisma.notification.deleteMany(mine);
        await prisma.notificationOutbox.deleteMany(mine);
        await prisma.workItem.updateMany({ ...mine, data: { assigneeId: null } });
        await prisma.tenantMembership.deleteMany(mine);
        await prisma.tenant.deleteMany({ where: { id: { in: tenants } } });
        await deleteOrgAuditRowsForOrganizations(prisma, [this.orgId]);
        await prisma.organization.deleteMany({ where: { id: this.orgId } });
        await deleteAuditRowsForUsers(prisma, userIds);
        await prisma.user.deleteMany({ where: { id: { in: userIds } } });
        await prisma.$disconnect();
    }
}
