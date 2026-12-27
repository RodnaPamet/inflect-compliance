/**
 * The rows a module's use of AI is counted from (Islestone module 8.1c), as the engine
 * and the door for questions leave them: an agent's run with the request that names its
 * module and group, a run no module asked for, and a row of the decision log. Dated by
 * hand, so a suite can stand at the edge of a month.
 */
import { randomUUID } from 'node:crypto';

import type { GrantedModule, PrismaClient, WorkflowRunStatus } from '@prisma/client';

export class ModuleAiRows {
    private agentId: string | null = null;

    constructor(
        private readonly prisma: PrismaClient,
        readonly tenantId: string,
        private readonly ownerUserId: string,
    ) {}

    private async agent(): Promise<string> {
        if (this.agentId) return this.agentId;
        const { tenantId, ownerUserId } = this;
        const aiSystem = await this.prisma.aiSystem.create({ data: { tenantId, name: 'Host', ownerUserId } });
        const { id } = await this.prisma.registeredAgent.create({
            data: {
                tenantId, aiSystemId: aiSystem.id, name: 'Clerk', autonomyLevel: 1, dataAccessScope: 'READ_TENANT_DATA', reversibility: 'REVERSIBLE',
                provenance: 'FIRST_PARTY', ownerUserId, status: 'ACTIVE', riskTier: 'LOW', riskTierScoredAt: new Date(),
            },
        });
        return (this.agentId = id);
    }

    /** A run that a module started for `group`, asked for a moment before it began. */
    async run(at: Date, tokens: number, { module = 'PM', group = null, status = 'COMPLETED' }: { module?: GrantedModule; group?: string | null; status?: WorkflowRunStatus } = {}): Promise<string> {
        const { tenantId } = this;
        const agentId = await this.agent();
        const id = await this.alone(at, tokens, status);
        await this.prisma.moduleAgentRun.create({
            data: { id: randomUUID(), tenantId, module, subjectId: randomUUID(), agentId, asUserId: this.ownerUserId, runId: id, createdAt: new Date(at.getTime() - 1_000), groupId: group, runEndedAt: at, deliveredAt: at, closedAt: at, closedAs: 'DELIVERED' },
        });
        return id;
    }

    /** A run started on the agents' own pages, or by a schedule: no module asked for it. */
    async alone(at: Date, tokens: number, status: WorkflowRunStatus = 'COMPLETED'): Promise<string> {
        const { id } = await this.prisma.workflowRun.create({ data: { tenantId: this.tenantId, workflowKey: 'made-up', agentId: await this.agent(), status, costTokens: tokens, startedAt: at } });
        return id;
    }

    /** A row of the decision log: a module's question, or any other feature's. */
    async answer(at: Date, tokensIn: number | null, tokensOut: number | null, feature = 'module-answer:pm-status-report'): Promise<void> {
        await this.prisma.aiDecisionLog.create({ data: { tenantId: this.tenantId, feature, provider: 'anthropic', inputDigest: 'made-up', tokensIn, tokensOut, createdAt: at } });
    }

    async clear(): Promise<void> {
        const mine = { where: { tenantId: this.tenantId } };
        await this.prisma.moduleAgentRun.deleteMany(mine);
        await this.prisma.workflowRun.deleteMany(mine);
        await this.prisma.aiDecisionLog.deleteMany(mine);
    }

    async close(): Promise<void> {
        await this.clear();
        await this.prisma.registeredAgent.deleteMany({ where: { tenantId: this.tenantId } });
        await this.prisma.aiSystem.deleteMany({ where: { tenantId: this.tenantId } });
    }
}
