/**
 * CRM — a sales manager hands over the private records of an owner who left
 * (owner decision, 2027-01-01).
 *
 * A PRIVATE account or person is its owner's alone (`visibleRecordWhere`), so
 * when that owner leaves the workspace nobody can open it any more, the
 * workspace OWNER included. A person holding `crm.team_manage` (never a key)
 * gives every private record of such an owner to one other member, who can
 * read CRM. The records STAY PRIVATE, now the new owner's: nothing the one who
 * left kept to themselves becomes the team's by the handover, and the new
 * owner may share it afterwards as any owner does.
 *
 * What moves, in one transaction per batch of accounts:
 *   - the accounts (owner, a new version);
 *   - the deals at those accounts that the one who left owned;
 *   - the open tasks about those accounts, with one `TASK_REASSIGNED` fact
 *     each (`OWNER_LEFT`), and every task about them readable by the new
 *     owner alone; two SECURITY DEFINER functions take the two steps the task
 *     row policy refuses a manager (migration 20270414090000);
 *   - the private people the one who left kept.
 * Private notes stay their author's: nobody reads them, as before.
 *
 * "Left" is read when the handover runs: no ACTIVE membership here in a
 * product role. An owner who is still a member keeps their records, and the
 * refusal says so. The handover is repeatable: a second run after the first
 * has nothing to move and moves nothing. Each batch writes one audit row, with
 * ids and counts only.
 */
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError } from '@/lib/errors/types';
import { CONFINED_ROLES } from '@/lib/roles';
import { permissionsForMembership } from '@/lib/permissions';
import { seatedOf } from '@/lib/server/module-seat-people';
import { moduleTasksChanged } from '@/app-layer/usecases/task-module';
import { assertCrmRecordHandoverManager, isRecordId } from './policy';
import { assertActiveMember } from './records';
import { handOverCrmAccountTasksInTx } from './tasks';

/** Accounts moved in one transaction; the screen asks again while `more` is true. */
export const CRM_HANDOVER_BATCH = 200;
/** Departed owners listed at once. */
export const CRM_HANDOVER_OWNERS_MAX = 100;

/** A former member who still owns private CRM records, as a manager sees them. */
export interface CrmDepartedOwner {
    userId: string;
    /** Their name while their account exists; null after an erasure. */
    name: string | null;
    privateAccounts: number;
    privatePeople: number;
    /** Deals they owned at those accounts, open or closed. */
    deals: number;
}

export interface CrmDepartedOwners {
    owners: CrmDepartedOwner[];
    /** More former owners than were listed. */
    truncated: boolean;
}

export interface CrmHandoverInput {
    fromUserId: string;
    toUserId: string;
}

export interface CrmHandoverResult {
    accounts: number;
    people: number;
    deals: number;
    tasks: number;
    /** Records of this owner remain: the caller asks again. */
    more: boolean;
}

/** Of `owners`, those still ACTIVE here in a product role. */
async function stillMembers(db: PrismaTx, tenantId: string, owners: readonly string[]): Promise<Set<string>> {
    if (owners.length === 0) return new Set();
    const rows = await db.tenantMembership.findMany({
        where: { tenantId, userId: { in: [...owners] }, status: 'ACTIVE', role: { notIn: [...CONFINED_ROLES] } },
        select: { userId: true },
        take: owners.length,
    });
    return new Set(rows.map((r) => r.userId));
}

/**
 * Every former member who still owns private CRM records, with how many.
 * Names no record: a manager chooses whom to hand over to before they see
 * what is handed over, and the new owner reads it afterwards.
 */
export async function listCrmDepartedOwners(ctx: RequestContext): Promise<CrmDepartedOwners> {
    await assertCrmRecordHandoverManager(ctx);
    return runInTenantContext(ctx, async (db) => {
        const [accountOwners, personOwners] = await Promise.all([
            db.crmAccount.groupBy({
                by: ['ownerUserId'],
                where: { tenantId: ctx.tenantId, visibility: 'PRIVATE', ownerUserId: { not: null } },
                _count: { _all: true },
            }),
            db.crmPerson.groupBy({
                by: ['ownerUserId'],
                where: { tenantId: ctx.tenantId, visibility: 'PRIVATE', ownerUserId: { not: null } },
                _count: { _all: true },
            }),
        ]);
        const counts = new Map<string, { accounts: number; people: number }>();
        for (const row of accountOwners) {
            if (row.ownerUserId) counts.set(row.ownerUserId, { accounts: row._count._all, people: 0 });
        }
        for (const row of personOwners) {
            if (!row.ownerUserId) continue;
            const c = counts.get(row.ownerUserId) ?? { accounts: 0, people: 0 };
            c.people = row._count._all;
            counts.set(row.ownerUserId, c);
        }
        const members = await stillMembers(db, ctx.tenantId, [...counts.keys()]);
        const departed = [...counts.keys()].filter((id) => !members.has(id)).sort();
        const truncated = departed.length > CRM_HANDOVER_OWNERS_MAX;
        const shown = departed.slice(0, CRM_HANDOVER_OWNERS_MAX);
        if (shown.length === 0) return { owners: [], truncated: false };
        const [users, deals] = await Promise.all([
            db.user.findMany({ where: { id: { in: shown } }, select: { id: true, name: true }, take: shown.length }),
            db.crmDeal.groupBy({
                by: ['ownerUserId'],
                where: {
                    tenantId: ctx.tenantId,
                    ownerUserId: { in: shown },
                    account: { visibility: 'PRIVATE', ownerUserId: { in: shown } },
                },
                _count: { _all: true },
            }),
        ]);
        const nameOf = new Map(users.map((u) => [u.id, u.name ?? null]));
        const dealsOf = new Map(deals.map((d) => [d.ownerUserId ?? '', d._count._all]));
        return {
            owners: shown.map((userId) => ({
                userId,
                name: nameOf.get(userId) ?? null,
                privateAccounts: counts.get(userId)?.accounts ?? 0,
                privatePeople: counts.get(userId)?.people ?? 0,
                deals: dealsOf.get(userId) ?? 0,
            })),
            truncated,
        };
    });
}

/** The new owner must be able to read what they are given. */
async function assertMayReceive(db: PrismaTx, ctx: RequestContext, toUserId: string): Promise<void> {
    await assertActiveMember(db, ctx, toUserId);
    // Hold the new owner's membership until this transaction ends: a removal,
    // a deactivation or a change of role waits for the handover, and one that
    // committed first is seen here as no membership.
    const held = await db.$queryRawUnsafe<unknown[]>(
        `SELECT 1 FROM "TenantMembership" WHERE "tenantId" = $1 AND "userId" = $2 AND "status" = 'ACTIVE' FOR SHARE`,
        ctx.tenantId,
        toUserId,
    );
    if (held.length === 0) {
        throw badRequest('That person is no longer an active member here.', { reason: 'CRM_HANDOVER_TARGET_NOT_ACTIVE' });
    }
    const membership = await db.tenantMembership.findFirst({
        where: { tenantId: ctx.tenantId, userId: toUserId, status: 'ACTIVE' },
        select: { role: true, restrictedAccess: true, customRole: { select: { permissionsJson: true, baseRole: true } } },
    });
    if (!membership || !permissionsForMembership(membership).crm.view) {
        throw badRequest('That person cannot read CRM, so they cannot own its customers.', {
            reason: 'CRM_HANDOVER_TARGET_CANNOT_READ',
        });
    }
    if ((await seatedOf(db, ctx.tenantId, 'CRM', [toUserId])).length === 0) {
        throw badRequest('That person has no CRM seat, so they cannot own its customers.', {
            reason: 'CRM_HANDOVER_TARGET_NO_SEAT',
        });
    }
}

/**
 * Hand over one batch of a departed owner's private records to another
 * member. Answers what moved and whether more remains; the caller asks again
 * until `more` is false.
 */
export async function handOverCrmRecords(ctx: RequestContext, input: CrmHandoverInput): Promise<CrmHandoverResult> {
    await assertCrmRecordHandoverManager(ctx, input.fromUserId);
    const { fromUserId, toUserId } = input;
    if (!isRecordId(fromUserId) || !isRecordId(toUserId)) {
        throw badRequest('Name the person who left and the person who takes over.', { reason: 'CRM_HANDOVER_PEOPLE_REQUIRED' });
    }
    if (fromUserId === toUserId) {
        throw badRequest('The records are handed over to somebody else.', { reason: 'CRM_HANDOVER_SAME_PERSON' });
    }
    const result = await runInTenantContext(ctx, async (db) => {
        // One handover of an owner's records at a time.
        await db.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', `crm-handover:${ctx.tenantId}:${fromUserId}`);
        if ((await stillMembers(db, ctx.tenantId, [fromUserId])).has(fromUserId)) {
            throw new ConflictError('That person is still a member here, so their private records stay theirs.', {
                reason: 'CRM_HANDOVER_OWNER_STILL_MEMBER',
            });
        }
        await assertMayReceive(db, ctx, toUserId);

        const accounts = await db.crmAccount.findMany({
            where: { tenantId: ctx.tenantId, visibility: 'PRIVATE', ownerUserId: fromUserId },
            select: { id: true },
            orderBy: { id: 'asc' },
            take: CRM_HANDOVER_BATCH + 1,
        });
        const batch = accounts.slice(0, CRM_HANDOVER_BATCH).map((a) => a.id);
        let deals = 0;
        let tasks = 0;
        if (batch.length > 0) {
            // The task row policy keeps a private account's tasks its owner's: release them first.
            const [{ n: released }] = await db.$queryRaw<[{ n: number }]>`SELECT crm_release_departed_owner_tasks(${fromUserId}, ${batch}::text[]) AS n`;
            await db.crmAccount.updateMany({
                where: { tenantId: ctx.tenantId, id: { in: batch }, visibility: 'PRIVATE', ownerUserId: fromUserId },
                data: { ownerUserId: toUserId, version: { increment: 1 } },
            });
            deals = (
                await db.crmDeal.updateMany({
                    where: { tenantId: ctx.tenantId, accountId: { in: batch }, ownerUserId: fromUserId },
                    data: { ownerUserId: toUserId, version: { increment: 1 } },
                })
            ).count;
            for (const accountId of batch) {
                tasks += await handOverCrmAccountTasksInTx(db, ctx, accountId, toUserId);
            }
            // …and give every task about them its one reader again, the new owner.
            // Every task released above must have them as its reader again, or
            // nothing of this batch is kept: a released task left with no reader
            // would read as everybody's.
            const [{ n: kept }] = await db.$queryRaw<[{ n: number }]>`SELECT crm_keep_handed_over_tasks_private(${toUserId}, ${batch}::text[]) AS n`;
            if (Number(kept) < Number(released)) {
                throw new ConflictError('The handover could not keep the private tasks private, so nothing was handed over. Try again.', {
                    reason: 'CRM_HANDOVER_TASKS_NOT_KEPT_PRIVATE',
                });
            }
        }
        const people = await db.crmPerson.findMany({
            where: { tenantId: ctx.tenantId, visibility: 'PRIVATE', ownerUserId: fromUserId },
            select: { id: true },
            orderBy: { id: 'asc' },
            take: CRM_HANDOVER_BATCH + 1,
        });
        const peopleBatch = people.slice(0, CRM_HANDOVER_BATCH).map((p) => p.id);
        if (peopleBatch.length > 0) {
            await db.crmPerson.updateMany({
                where: { tenantId: ctx.tenantId, id: { in: peopleBatch }, visibility: 'PRIVATE', ownerUserId: fromUserId },
                data: { ownerUserId: toUserId, version: { increment: 1 } },
            });
        }
        const moved: CrmHandoverResult = {
            accounts: batch.length,
            people: peopleBatch.length,
            deals,
            tasks,
            more: accounts.length > CRM_HANDOVER_BATCH || people.length > CRM_HANDOVER_BATCH,
        };
        if (moved.accounts > 0 || moved.people > 0) {
            await logEvent(db, ctx, {
                action: 'CRM_RECORDS_HANDED_OVER',
                entityType: 'User',
                entityId: fromUserId,
                details: 'Private CRM records handed over',
                detailsJson: {
                    category: 'custom',
                    event: 'crm_records_handed_over',
                    targetUserId: fromUserId,
                    toUserId,
                    accountIds: batch,
                    personIds: peopleBatch,
                    accounts: moved.accounts,
                    people: moved.people,
                    deals,
                    tasks,
                },
            });
        }
        return moved;
    });
    if (result.tasks > 0 || result.accounts > 0) await moduleTasksChanged(ctx);
    return result;
}
