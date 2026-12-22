/**
 * The projects an API key is limited to (Islestone module A37a; Islestone's
 * `ApiKeyRepository`, its project half, same licensor; its owner decision 648).
 * The only module with queries against `ApiKeyProjectLimit`. Insert and read
 * only: a limit is never changed.
 */
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';

/** Keys whose limits one read answers, at most: the API keys page's list. */
export const API_KEY_LIMITS_READ_MAX = 5_000;

export class ApiKeyLimitRepository {
    static async insert(db: PrismaTx, ctx: RequestContext, apiKeyId: string, projectIds: readonly string[]): Promise<void> {
        await db.apiKeyProjectLimit.create({ data: { apiKeyId, tenantId: ctx.tenantId, projectIds: [...projectIds] }, select: { apiKeyId: true } });
    }

    /** One key's projects, or null when it has no limit. */
    static async projectsOf(db: PrismaTx, ctx: RequestContext, apiKeyId: string): Promise<string[] | null> {
        const row = await db.apiKeyProjectLimit.findFirst({ where: { apiKeyId, tenantId: ctx.tenantId }, select: { projectIds: true } });
        return row ? row.projectIds : null;
    }

    static async listFor(db: PrismaTx, ctx: RequestContext, apiKeyIds: readonly string[]): Promise<Array<{ apiKeyId: string; projectIds: string[] }>> {
        if (apiKeyIds.length === 0) return [];
        return db.apiKeyProjectLimit.findMany({
            where: { tenantId: ctx.tenantId, apiKeyId: { in: [...apiKeyIds] } },
            orderBy: { apiKeyId: 'asc' },
            take: API_KEY_LIMITS_READ_MAX,
            select: { apiKeyId: true, projectIds: true },
        });
    }

    /** The calling key and its workspace, as the public API names them to it (A37b). */
    static async callingKey(db: PrismaTx, ctx: RequestContext, apiKeyId: string) {
        return db.tenantApiKey.findFirst({
            where: { id: apiKeyId, tenantId: ctx.tenantId },
            select: { id: true, expiresAt: true, tenant: { select: { slug: true, name: true } } },
        });
    }
}
