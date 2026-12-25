/**
 * The workspace's equipment library (Islestone module A34b; Islestone's
 * `src/app-layer/repositories/ElectricalEquipmentRepository.ts`, sub-phase 4.6b,
 * same licensor; its owner decision 413; its `docs/electrical.md`, "The
 * equipment library"). The only module with queries against
 * `ElectricalEquipment`; every query filters by `tenantId` (row-level security
 * scopes it too) and every list is bounded by the library's cap.
 */
import type { Prisma } from '@prisma/client';

import type { PrismaTx } from '@/lib/db-context';
import { EQUIPMENT_LIBRARY_MAX, type EquipmentValues } from '@/lib/pm/electrical/equipment';
import type { EquipmentKind } from '@/lib/pm/electrical/spec';

import type { RequestContext } from '@/app-layer/types';

type Ctx = Pick<RequestContext, 'tenantId'>;

export interface EquipmentSummaryRow {
    id: string;
    kind: string;
    manufacturer: string;
    model: string;
    version: number;
    updatedAt: Date;
}
export interface EquipmentRow extends EquipmentSummaryRow {
    valuesJson: Prisma.JsonValue;
    /** Decrypted by the encryption extension (decision 567); never in a summary. */
    remark: string | null;
}

const summarySelect = { id: true, kind: true, manufacturer: true, model: true, version: true, updatedAt: true } as const;
const entrySelect = { ...summarySelect, valuesJson: true, remark: true } as const;

export interface EquipmentWrite {
    manufacturer: string;
    model: string;
    values: EquipmentValues;
    /** The remark, sanitised (`null` clears it; `undefined`, on a change, keeps it). Encrypted by the extension. */
    remark: string | null | undefined;
}

export class ElectricalEquipmentRepository {
    /**
     * Serialise the writes that count the library or match names in it (a
     * create, an import): a transaction-scoped advisory lock on the
     * workspace's own key, so the cap holds and two imports never both insert
     * one name.
     */
    static async lock(db: PrismaTx, ctx: Ctx): Promise<void> {
        await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`pm-electrical-equipment:${ctx.tenantId}`}))`;
    }

    /** The library's entries without their values, of the given kinds (every kind when none), by kind, manufacturer and model; at most the cap. */
    static async list(db: PrismaTx, ctx: Ctx, kinds?: readonly EquipmentKind[]): Promise<EquipmentSummaryRow[]> {
        return db.electricalEquipment.findMany({
            where: { tenantId: ctx.tenantId, ...(kinds && kinds.length > 0 ? { kind: { in: [...kinds] } } : {}) },
            select: summarySelect,
            orderBy: [{ kind: 'asc' }, { manufacturer: 'asc' }, { model: 'asc' }, { id: 'asc' }],
            take: EQUIPMENT_LIBRARY_MAX,
        });
    }

    static async get(db: PrismaTx, ctx: Ctx, id: string): Promise<EquipmentRow | null> {
        return db.electricalEquipment.findFirst({ where: { tenantId: ctx.tenantId, id }, select: entrySelect });
    }

    static async count(db: PrismaTx, ctx: Ctx): Promise<number> {
        return db.electricalEquipment.count({ where: { tenantId: ctx.tenantId } });
    }

    /** The entries of one kind, their names only, for a write or an import to match names against without regard to case (at most the cap). */
    static async namesOfKind(db: PrismaTx, ctx: Ctx, kind: EquipmentKind): Promise<Array<{ id: string; manufacturer: string; model: string }>> {
        return db.electricalEquipment.findMany({
            where: { tenantId: ctx.tenantId, kind },
            select: { id: true, manufacturer: true, model: true },
            orderBy: { id: 'asc' },
            take: EQUIPMENT_LIBRARY_MAX,
        });
    }

    static async create(db: PrismaTx, ctx: Ctx, kind: EquipmentKind, data: EquipmentWrite): Promise<EquipmentRow> {
        return db.electricalEquipment.create({
            data: { tenantId: ctx.tenantId, kind, manufacturer: data.manufacturer, model: data.model, valuesJson: data.values as Prisma.InputJsonObject, remark: data.remark ?? null },
            select: entrySelect,
        });
    }

    /** Many new entries at once (an import's), in one statement. */
    static async createMany(db: PrismaTx, ctx: Ctx, kind: EquipmentKind, rows: readonly EquipmentWrite[]): Promise<number> {
        if (rows.length === 0) return 0;
        const r = await db.electricalEquipment.createMany({
            data: rows.map((row) => ({ tenantId: ctx.tenantId, kind, manufacturer: row.manufacturer, model: row.model, valuesJson: row.values as Prisma.InputJsonObject, remark: row.remark ?? null })),
        });
        return r.count;
    }

    /** One `updateMany` naming the version read (or any version, `null`, for an import's replacement): 0 rows when it moved or is gone. */
    static async updateEntry(db: PrismaTx, ctx: Ctx, id: string, version: number | null, data: EquipmentWrite): Promise<number> {
        const r = await db.electricalEquipment.updateMany({
            where: { tenantId: ctx.tenantId, id, ...(version === null ? {} : { version }) },
            data: {
                manufacturer: data.manufacturer,
                model: data.model,
                valuesJson: data.values as Prisma.InputJsonObject,
                ...(data.remark === undefined ? {} : { remark: data.remark }),
                version: { increment: 1 },
            },
        });
        return r.count;
    }

    static async delete(db: PrismaTx, ctx: Ctx, id: string): Promise<number> {
        const r = await db.electricalEquipment.deleteMany({ where: { tenantId: ctx.tenantId, id } });
        return r.count;
    }
}
