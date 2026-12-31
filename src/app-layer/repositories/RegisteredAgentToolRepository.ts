/**
 * Agent tool exposure — repository.
 *
 * Every query filters by `tenantId` (defence in depth on top of RLS). All calls
 * run inside `runInTenantContext` at the usecase layer, so `db` here is always
 * the tenant-bound client.
 *
 * There is no soft-delete rail: revoking a tool DELETES the row. A grant is
 * authority, not history — an authority record kept "for the trail" with a
 * `revokedAt` on it is one `WHERE` clause away from granting again, and the
 * trail already exists as the hash-chained audit entries the usecase writes.
 */
import { PrismaTx } from '@/lib/db-context';
import { RequestContext } from '../types';

export class RegisteredAgentToolRepository {
    /** Every tool granted to one agent, oldest first. */
    static async listForAgent(db: PrismaTx, ctx: RequestContext, agentId: string) {
        return db.registeredAgentTool.findMany({
            where: { tenantId: ctx.tenantId, agentId },
            select: {
                id: true,
                toolName: true,
                grantedByUserId: true,
                createdAt: true,
                automaticByUserId: true,
                automaticAt: true,
            },
            orderBy: [{ createdAt: 'asc' }],
            // The catalogue is a handful of tools; more rows than this means a
            // bug worth noticing rather than a page worth loading.
            take: 200,
        });
    }

    /**
     * Grant a tool. Idempotent by the `(tenantId, agentId, toolName)` unique —
     * a repeat grant updates the grantor rather than throwing, because "grant
     * this tool" is a statement about the desired state and a caller retrying
     * after a network timeout should not get a 409.
     */
    static async grant(
        db: PrismaTx,
        ctx: RequestContext,
        agentId: string,
        toolName: string,
    ) {
        return db.registeredAgentTool.upsert({
            where: {
                tenantId_agentId_toolName: { tenantId: ctx.tenantId, agentId, toolName },
            },
            create: {
                tenantId: ctx.tenantId,
                agentId,
                toolName,
                grantedByUserId: ctx.userId,
            },
            update: { grantedByUserId: ctx.userId },
            select: { id: true, toolName: true, createdAt: true },
        });
    }

    /** One grant, by the agent and the tool. */
    static async find(db: PrismaTx, ctx: RequestContext, agentId: string, toolName: string) {
        return db.registeredAgentTool.findUnique({
            where: { tenantId_agentId_toolName: { tenantId: ctx.tenantId, agentId, toolName } },
            select: { id: true, automaticByUserId: true, automaticAt: true },
        });
    }

    /**
     * Whether an Owner lets the agent use the tool without an approval, with the
     * grant's row held until the caller's transaction ends. The caller claims the
     * proposal in it and writes the record in another, after it: turning the switch
     * off stops every proposal claimed from then on, not one that was claimed the
     * instant before. It also puts an agent's own calls one after the other.
     */
    static async holdAutomatic(db: PrismaTx, ctx: RequestContext, agentId: string, toolName: string): Promise<{ byUserId: string } | null> {
        const rows = await db.$queryRaw<Array<{ automaticByUserId: string | null }>>`
            SELECT "automaticByUserId" FROM "RegisteredAgentTool"
             WHERE "tenantId" = ${ctx.tenantId} AND "agentId" = ${agentId} AND "toolName" = ${toolName}
               FOR UPDATE`;
        const byUserId = rows[0]?.automaticByUserId ?? null;
        return byUserId === null ? null : { byUserId };
    }

    /**
     * Turn a grant's "without an approval" on, in the name of whoever does, or
     * off. Conditional on the state it changes, so a repeat changes nothing and
     * the first Owner's name and time stay. False when nothing changed.
     */
    static async setAutomatic(db: PrismaTx, ctx: RequestContext, agentId: string, toolName: string, on: boolean, now: Date): Promise<boolean> {
        const res = await db.registeredAgentTool.updateMany({
            where: { tenantId: ctx.tenantId, agentId, toolName, automaticByUserId: on ? null : { not: null } },
            data: on ? { automaticByUserId: ctx.userId, automaticAt: now } : { automaticByUserId: null, automaticAt: null },
        });
        return res.count > 0;
    }

    /**
     * Revoke a tool. Conditional delete — the `tenantId` predicate is part of
     * the WHERE, so a caller naming another tenant's agent deletes ZERO rows
     * rather than throwing, and the count is the caller's evidence.
     */
    static async revoke(
        db: PrismaTx,
        ctx: RequestContext,
        agentId: string,
        toolName: string,
    ): Promise<number> {
        const res = await db.registeredAgentTool.deleteMany({
            where: { tenantId: ctx.tenantId, agentId, toolName },
        });
        return res.count;
    }

    /**
     * Revoke ONE grant, by its id and its tool name — an accepted narrowing of
     * an AGENT access review (#3674).
     *
     * By id, not by `(agentId, toolName)` like `revoke`: the narrowing was
     * proposed from evidence about that grant row, so a grant revoked and
     * re-issued since — a new row, a new human decision — is not the one it
     * deletes. Zero rows is the caller's evidence that the grant had already
     * gone.
     */
    static async revokeGrant(
        db: PrismaTx,
        ctx: RequestContext,
        grant: { grantId: string; agentId: string; toolName: string },
    ): Promise<number> {
        const res = await db.registeredAgentTool.deleteMany({
            where: {
                id: grant.grantId,
                tenantId: ctx.tenantId,
                agentId: grant.agentId,
                toolName: grant.toolName,
            },
        });
        return res.count;
    }

    /**
     * Revoke EVERY tool the agent holds — retirement's grant effect (#3698).
     *
     * Unbounded on purpose: "a retired agent holds zero grants" has to be true
     * of the table, not of the first page of it. The count is the evidence the
     * cascade's audit row reports, and the same `tenantId` predicate makes a
     * foreign agent id delete nothing.
     */
    static async revokeAllForAgent(
        db: PrismaTx,
        ctx: RequestContext,
        agentId: string,
    ): Promise<number> {
        const res = await db.registeredAgentTool.deleteMany({
            where: { tenantId: ctx.tenantId, agentId },
        });
        return res.count;
    }
}
