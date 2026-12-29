/**
 * What the assistant remembers about a person: the ONLY writer of
 * `AssistantMemory` (`tests/guards/assistant-memory-single-write-seam.test.ts`).
 *
 * Every query runs in `runInTenantContext`, where the database shows a row to
 * its person alone, and names the person as well. `rememberedFact` is
 * ciphertext at rest, so it is never in a `where` or an `orderBy`.
 */
import type { Prisma } from '@prisma/client';

import type { PrismaTx } from '@/lib/db-context';
import type { RequestContext } from '../types';
import { ASSISTANT_MEMORY_MAX_FACTS } from '../ai/assistant/limits';

const mine = (ctx: RequestContext) => ({ tenantId: ctx.tenantId, userId: ctx.userId });

const MEMORY_SELECT = { id: true, rememberedFact: true, learned: true, updatedAt: true } as const satisfies Prisma.AssistantMemorySelect;

export type AssistantMemoryRow = Prisma.AssistantMemoryGetPayload<{ select: typeof MEMORY_SELECT }>;

export class AssistantMemoryRepository {
    /** Writes that count what is there first take turns, so two windows cannot both take the last place. */
    static async takeTurns(db: PrismaTx, ctx: RequestContext): Promise<void> {
        await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`assistant-memory:${ctx.tenantId}:${ctx.userId}`}))`;
    }

    /** All of them, oldest first. */
    static async list(db: PrismaTx, ctx: RequestContext): Promise<AssistantMemoryRow[]> {
        return db.assistantMemory.findMany({
            where: mine(ctx),
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            take: ASSISTANT_MEMORY_MAX_FACTS,
            select: MEMORY_SELECT,
        });
    }

    static async hasAny(db: PrismaTx, ctx: RequestContext): Promise<boolean> {
        return (await db.assistantMemory.findFirst({ where: mine(ctx), select: { id: true } })) !== null;
    }

    static async add(db: PrismaTx, ctx: RequestContext, text: string, learned: boolean): Promise<AssistantMemoryRow> {
        return db.assistantMemory.create({ data: { ...mine(ctx), rememberedFact: text, learned }, select: MEMORY_SELECT });
    }

    /** In the person's words from now on, whoever wrote it before. */
    static async rewrite(db: PrismaTx, ctx: RequestContext, id: string, text: string): Promise<number> {
        return (await db.assistantMemory.updateMany({ where: { id, ...mine(ctx) }, data: { rememberedFact: text, learned: false } })).count;
    }

    static async delete(db: PrismaTx, ctx: RequestContext, id: string): Promise<number> {
        return (await db.assistantMemory.deleteMany({ where: { id, ...mine(ctx) } })).count;
    }

    static async deleteAll(db: PrismaTx, ctx: RequestContext): Promise<number> {
        return (await db.assistantMemory.deleteMany({ where: mine(ctx) })).count;
    }
}
