import { PrismaTx } from '@/lib/db-context';
import { RequestContext } from '../types';
import { Prisma, ChecklistResult } from '@prisma/client';

// PR-3 — tight SELECT shape for the Audits master/detail list. Master
// list renders id/title/status + the two _count badges; detail pane
// fetches the heavier shape via getById.
// The list page's columns and facets. Every field here is plaintext: the
// encrypted columns (scope, criteria, auditors, auditees, departments) are
// read only by the detail read, one audit at a time.
const auditListSelect = {
    id: true,
    title: true,
    status: true,
    frameworkKey: true,
    auditCycleId: true,
    schedule: true,
    createdAt: true,
    _count: { select: { checklist: true, findings: true } },
} as const;

export class AuditRepository {
    static async list(
        db: PrismaTx,
        ctx: RequestContext,
        options: { take?: number; auditCycleId?: string } = {},
    ) {
        return db.audit.findMany({
            where: {
                tenantId: ctx.tenantId,
                // feat/audit-cycle-unify — optional filter to the audits
                // that are fieldwork within a given cycle.
                ...(options.auditCycleId ? { auditCycleId: options.auditCycleId } : {}),
            },
            orderBy: { createdAt: 'desc' },
            select: auditListSelect,
            // Bounded by default — the legacy /api/audits route calls this
            // with no `take`, which would otherwise be an unbounded findMany.
            take: options.take ?? 500,
        });
    }

    static async getById(db: PrismaTx, ctx: RequestContext, id: string) {
        return db.audit.findFirst({
            where: { id, tenantId: ctx.tenantId },
            include: {
                checklist: { orderBy: { sortOrder: 'asc' } },
                findings: { orderBy: { createdAt: 'desc' } },
            },
        });
    }

    static async create(db: PrismaTx, ctx: RequestContext, data: Omit<Prisma.AuditUncheckedCreateInput, 'tenantId'>) {
        return db.audit.create({
            data: {
                ...data,
                tenantId: ctx.tenantId,
            },
        });
    }

    /**
     * The audit's status, locked so it holds until the update commits (#4531).
     * A plain read would let a concurrent cancel land between the read-only
     * check and the write, and the edit would then reach a cancelled audit.
     * Null when the audit is not this tenant's.
     *
     * `FOR NO KEY UPDATE`, never `FOR UPDATE` (#5063). A checklist FAIL
     * cascades into `createFinding`, which inserts a Finding referencing this
     * audit in a transaction of its own while this one waits for it. The
     * insert's foreign-key check takes `FOR KEY SHARE` on this row, which
     * `FOR UPDATE` blocks and `FOR NO KEY UPDATE` does not; Postgres cannot
     * see that wait as a deadlock, so it ran to the transaction timeout. A
     * concurrent cancel still waits: its UPDATE takes the same lock.
     */
    static async lockStatus(db: PrismaTx, ctx: RequestContext, id: string): Promise<{ status: string } | null> {
        const rows = await db.$queryRaw<Array<{ status: string }>>`
            SELECT "status"::text AS "status"
              FROM "Audit"
             WHERE "id" = ${id} AND "tenantId" = ${ctx.tenantId}
               FOR NO KEY UPDATE`;
        return rows[0] ?? null;
    }

    /**
     * The audit's status, held against a change of it and shared with everybody
     * else who only adds to it (Infleqt Audit 7b): people counting side by side do
     * not wait for each other, and completing the audit waits for them.
     */
    static async lockStatusShared(db: PrismaTx, ctx: RequestContext, id: string): Promise<{ status: string } | null> {
        const rows = await db.$queryRaw<Array<{ status: string }>>`
            SELECT "status"::text AS "status"
              FROM "Audit"
             WHERE "id" = ${id} AND "tenantId" = ${ctx.tenantId}
               FOR SHARE`;
        return rows[0] ?? null;
    }

    static async update(db: PrismaTx, ctx: RequestContext, id: string, data: Omit<Prisma.AuditUncheckedUpdateInput, 'tenantId'>) {
        const existing = await this.getById(db, ctx, id);
        if (!existing) return null;

        return db.audit.update({
            where: { id },
            data,
        });
    }

    static async createChecklistItem(db: PrismaTx, ctx: RequestContext, auditId: string, prompt: string, sortOrder: number) {
        return db.auditChecklistItem.create({
            data: {
                tenantId: ctx.tenantId,
                auditId,
                prompt,
                sortOrder,
            },
        });
    }


    static async updateChecklistItem(
        db: PrismaTx,
        ctx: RequestContext,
        itemId: string,
        auditId: string,
        data: { result?: string | null; notes?: string | null },
    ) {
        // Tenant + audit scoped write. AuditChecklistItem has no
        // @@unique([id, tenantId]) compound (only `id` is unique), so we
        // cannot narrow a `.update` where by tenant/audit — `updateMany`
        // is the only way to bind the write to (id, tenantId, auditId).
        // Without this, `where: { id }` alone let a caller update a
        // checklist item belonging to another audit (or tenant).
        const res = await db.auditChecklistItem.updateMany({
            where: { id: itemId, tenantId: ctx.tenantId, auditId },
            data: {
                // `result` maps to the non-null ChecklistResult enum column —
                // a null/absent input means "leave unchanged".
                result: data.result == null ? undefined : (data.result as ChecklistResult),
                notes: data.notes,
            },
        });
        // Exactly one row matches for a legitimate (tenant-owned, correct
        // audit) item; 0 means the id was foreign / mismatched and nothing
        // was written.
        return res.count === 1;
    }
}
