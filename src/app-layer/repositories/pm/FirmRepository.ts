/**
 * The firms people of a workspace come from (Islestone module 8.4h): the records, who is
 * from which, and nothing else. An item that waits on a firm is `WorkItemRepository`'s.
 *
 * A name is stored encrypted, so no query sorts or searches by it: a list is read whole
 * (`FIRMS_PER_WORKSPACE`) and put in order here.
 */
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { FIRMS_PER_WORKSPACE, type FirmChoice } from '@/lib/pm/firms/firm';
import { firmNameHash } from '@/lib/pm/firms/name-hash';

type Tenant = Pick<RequestContext, 'tenantId'>;

/** The people a list of firms names: every member of a workspace at most (`PmMemberRepository`). */
const PEOPLE_TAKE = 5_000;

const choice = (row: { id: string; firmName: string; retiredAt: Date | null }): FirmChoice => ({ id: row.id, name: row.firmName, ...(row.retiredAt ? { retired: true as const } : {}) });
const CHOICE = { id: true, firmName: true, retiredAt: true } as const;

/** A person of a firm, as the row says it. */
export interface FirmMembership {
    readonly userId: string;
    readonly firmId: string;
}

export class FirmRepository {
    /** Every firm by name, the retired ones after the rest. */
    static async list(db: PrismaTx, ctx: Tenant): Promise<FirmChoice[]> {
        const rows = await db.firm.findMany({ where: { tenantId: ctx.tenantId }, orderBy: { id: 'asc' }, take: FIRMS_PER_WORKSPACE + 1, select: CHOICE });
        return rows.map(choice).sort((a, b) => Number(a.retired ?? false) - Number(b.retired ?? false) || a.name.localeCompare(b.name) || (a.id < b.id ? -1 : 1));
    }

    static async count(db: PrismaTx, ctx: Tenant): Promise<number> {
        return db.firm.count({ where: { tenantId: ctx.tenantId } });
    }

    static async get(db: PrismaTx, ctx: Tenant, firmId: string): Promise<FirmChoice | null> {
        const row = await db.firm.findFirst({ where: { id: firmId, tenantId: ctx.tenantId }, select: CHOICE });
        return row && choice(row);
    }

    /** The firm if it may be named now, held until the transaction ends: whoever retires it meanwhile waits, and then retires one that is named here. */
    static async holdOffered(db: PrismaTx, ctx: Tenant, firmId: string): Promise<FirmChoice | null> {
        await db.$executeRaw`SELECT 1 FROM "pm"."Firm" WHERE "id" = ${firmId} AND "tenantId" = ${ctx.tenantId} FOR SHARE`;
        const firm = await FirmRepository.get(db, ctx, firmId);
        return firm?.retired ? null : firm;
    }

    /** These firms' names, retired ones too: what already names a firm goes on saying which. */
    static async namesOf(db: PrismaTx, ctx: Tenant, firmIds: readonly string[]): Promise<Map<string, string>> {
        const unique = [...new Set(firmIds)];
        if (unique.length === 0) return new Map();
        const rows = await db.firm.findMany({ where: { tenantId: ctx.tenantId, id: { in: unique } }, take: unique.length, select: { id: true, firmName: true } });
        return new Map(rows.map((r) => [r.id, r.firmName]));
    }

    /** Whether another firm of the workspace has this name, retired or not. */
    static async nameTaken(db: PrismaTx, ctx: Tenant, name: string, butId?: string): Promise<{ retired: boolean } | null> {
        const row = await db.firm.findFirst({ where: { tenantId: ctx.tenantId, nameHash: firmNameHash(ctx.tenantId, name), ...(butId ? { id: { not: butId } } : {}) }, select: { retiredAt: true } });
        return row && { retired: row.retiredAt !== null };
    }

    /** The unique index on the hash refuses the second of two at once: a `P2002`, which the use case says in words. */
    static async create(db: PrismaTx, ctx: Pick<RequestContext, 'tenantId' | 'userId'>, name: string): Promise<FirmChoice> {
        return choice(await db.firm.create({ data: { tenantId: ctx.tenantId, firmName: name, nameHash: firmNameHash(ctx.tenantId, name), createdByUserId: ctx.userId }, select: CHOICE }));
    }

    static async rename(db: PrismaTx, ctx: Tenant, firmId: string, name: string): Promise<void> {
        await db.firm.updateMany({ where: { id: firmId, tenantId: ctx.tenantId }, data: { firmName: name, nameHash: firmNameHash(ctx.tenantId, name) } });
    }

    static async setRetired(db: PrismaTx, ctx: Tenant, firmId: string, retiredAt: Date | null): Promise<void> {
        await db.firm.updateMany({ where: { id: firmId, tenantId: ctx.tenantId }, data: { retiredAt } });
    }

    // ─── Who is from which ──────────────────────────────────────────────────

    /** Everybody who is from a firm, or only these people. */
    static async memberships(db: PrismaTx, ctx: Tenant, userIds?: readonly string[]): Promise<FirmMembership[]> {
        if (userIds?.length === 0) return [];
        return db.firmMember.findMany({
            where: { tenantId: ctx.tenantId, ...(userIds ? { userId: { in: [...new Set(userIds)] } } : {}) },
            orderBy: { userId: 'asc' },
            take: PEOPLE_TAKE,
            select: { userId: true, firmId: true },
        });
    }

    /** The name of each of these people's firm; somebody it does not name is from none. */
    static async firmNamesOfPeople(db: PrismaTx, ctx: Tenant, userIds?: readonly string[]): Promise<Map<string, string>> {
        const of = await FirmRepository.memberships(db, ctx, userIds);
        const names = await FirmRepository.namesOf(db, ctx, of.map((m) => m.firmId));
        return new Map(of.flatMap((m) => { const name = names.get(m.firmId); return name === undefined ? [] : [[m.userId, name] as const]; }));
    }

    /** Say which firm somebody is from, in place of the one they were from. */
    static async putIn(db: PrismaTx, ctx: Tenant, userId: string, firmId: string, addedById: string): Promise<void> {
        await db.firmMember.upsert({
            where: { tenantId_userId: { tenantId: ctx.tenantId, userId } },
            create: { tenantId: ctx.tenantId, userId, firmId, addedById },
            update: { firmId, addedById },
        });
    }

    static async takeOut(db: PrismaTx, ctx: Tenant, userId: string): Promise<void> {
        await db.firmMember.deleteMany({ where: { tenantId: ctx.tenantId, userId } });
    }
}
