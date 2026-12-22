/**
 * The workspace's "Electrical design" setting (Islestone module A34b;
 * Islestone's
 * `src/app-layer/repositories/ElectricalDesignSettingsRepository.ts`, sub-phase
 * 4.6a, same licensor; its owner decision 411; its `docs/electrical.md`, "The
 * setting"). One row per workspace, no row off. Every query filters by
 * `tenantId` (row-level security scopes it too).
 */
import type { PrismaTx } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';

type Ctx = Pick<RequestContext, 'tenantId'>;

export interface ElectricalDesignSettingsRow {
    enabled: boolean;
    version: number;
}

const select = { enabled: true, version: true } as const;

export class ElectricalDesignSettingsRepository {
    static async get(db: PrismaTx, ctx: Ctx): Promise<ElectricalDesignSettingsRow | null> {
        return db.tenantElectricalDesignSettings.findUnique({ where: { tenantId: ctx.tenantId }, select });
    }

    /** Whether the setting is on (no row: off). */
    static async enabled(db: PrismaTx, ctx: Ctx): Promise<boolean> {
        return (await ElectricalDesignSettingsRepository.get(db, ctx))?.enabled === true;
    }

    /**
     * Serialise every change of the workspace's setting, the first one too
     * (no row to lock yet): a transaction-scoped advisory lock on the
     * workspace's own key, so two first saves cannot both insert.
     */
    static async lock(db: PrismaTx, ctx: Ctx): Promise<void> {
        await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`pm-electrical-design-settings:${ctx.tenantId}`}))`;
    }

    static async create(db: PrismaTx, ctx: Ctx, enabled: boolean): Promise<ElectricalDesignSettingsRow> {
        return db.tenantElectricalDesignSettings.create({ data: { tenantId: ctx.tenantId, enabled }, select });
    }

    /** One `updateMany` naming the version read: 0 rows when it moved. */
    static async updateVersioned(db: PrismaTx, ctx: Ctx, version: number, enabled: boolean): Promise<number> {
        const r = await db.tenantElectricalDesignSettings.updateMany({
            where: { tenantId: ctx.tenantId, version },
            data: { enabled, version: { increment: 1 } },
        });
        return r.count;
    }
}
