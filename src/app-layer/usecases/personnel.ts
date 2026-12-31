/**
 * personnel usecase (PR-4) — list + manual entry for the Employee hub.
 * Tenant-scoped via runInTenantContext; permission-gated by the caller
 * (personnel.view / personnel.manage).
 *
 * Two write functions live here and they are deliberately unequal:
 * `createEmployee` writes the whole row, `setEmployeeManager` writes ONE
 * column. The asymmetry is the point — see the block above
 * `setEmployeeManager` for why `status` is not reachable from the second.
 */
import { z } from 'zod';
import type { RequestContext } from '../types';
import { runInTenantContext } from '@/lib/db-context';
import { badRequest, conflict, forbidden, notFound } from '@/lib/errors/types';
import { logEvent } from '../events/audit';
import { appendAuditEntry } from '@/lib/audit';
import { emailKey } from '@/lib/identity/email-key';
import { sanitizePlainText } from '@/lib/security/sanitize';
import { PERSONNEL_ROSTER_CAP } from '@/lib/personnel-roster';
import type { Prisma } from '@prisma/client';
import { escapeLike } from '@/lib/db/like-text';

const EMPLOYEE_STATUSES = ['ACTIVE', 'ONBOARDING', 'OFFBOARDING', 'TERMINATED', 'LEAVE'] as const;

export const CreateEmployeeSchema = z.object({
    fullName: z.string().min(1).max(200),
    workEmail: z.string().email().max(320),
    status: z.enum(EMPLOYEE_STATUSES).default('ACTIVE'),
    department: z.string().max(200).optional(),
    jobTitle: z.string().max(200).optional(),
    startDate: z.string().datetime().optional(),
});

export interface EmployeeListRow {
    id: string;
    fullName: string;
    workEmail: string;
    status: string;
    department: string | null;
    jobTitle: string | null;
    managerEmployeeId: string | null;
    source: string;
    startDate: Date | null;
}

/**
 * One roster read: the people it returns, and whether that is all of them.
 *
 * The read takes one row past the cap, so `truncated` is something the read
 * observed rather than a guess from a full page. `total` is exact either way:
 * the row count when the read was not cut, a `count` of the same filter when
 * it was. Before #4470 the roster stopped at 500 with no sign, and the page's
 * "N people" header stopped with it.
 */
export interface EmployeeRoster {
    employees: EmployeeListRow[];
    truncated: boolean;
    total: number;
}

type EmployeeStatus = (typeof EMPLOYEE_STATUSES)[number];

/** The known statuses among `status`; unknown values are dropped, as before. */
function statusFilter(status: string | readonly string[] | undefined): EmployeeStatus[] {
    const given = typeof status === 'string' ? [status] : (status ?? []);
    return EMPLOYEE_STATUSES.filter((s) => given.includes(s));
}

/**
 * The roster read. Asserts `personnel.view` itself — the key its route
 * (`GET /personnel`) holds — so a caller that skips the route gate (the admin
 * personnel page renders it server-side) cannot read the roster without it.
 *
 * `status` takes one status or several (the page's filter is multi-select),
 * and `search` matches name or work email. Both run here, in the query, so a
 * filtered view reaches people past the cap; filtering the capped rows in the
 * browser could only hide some of them.
 */
export async function listEmployees(
    ctx: RequestContext,
    filters: { status?: string | readonly string[]; search?: string } = {},
): Promise<EmployeeRoster> {
    if (!ctx.appPermissions?.personnel?.view) {
        throw forbidden('You do not have permission to view personnel.');
    }
    return runInTenantContext(ctx, async (db) => {
        const where: Prisma.EmployeeWhereInput = { tenantId: ctx.tenantId };
        const statuses = statusFilter(filters.status);
        if (statuses.length > 0) {
            where.status = { in: statuses };
        }
        const search = filters.search?.trim();
        if (search) {
            where.OR = [
                { fullName: { contains: escapeLike(search), mode: 'insensitive' } },
                { workEmail: { contains: escapeLike(search), mode: 'insensitive' } },
            ];
        }
        const rows = await db.employee.findMany({
            where,
            select: { id: true, fullName: true, workEmail: true, status: true, department: true, jobTitle: true, managerEmployeeId: true, source: true, startDate: true },
            orderBy: [{ status: 'asc' }, { fullName: 'asc' }],
            take: PERSONNEL_ROSTER_CAP + 1,
        });
        if (rows.length <= PERSONNEL_ROSTER_CAP) {
            return { employees: rows, truncated: false, total: rows.length };
        }
        const counted = await db.employee.count({ where });
        return {
            employees: rows.slice(0, PERSONNEL_ROSTER_CAP),
            truncated: true,
            // A count is never below what the read itself saw.
            total: Math.max(counted, rows.length),
        };
    });
}

export async function getEmployee(ctx: RequestContext, id: string) {
    return runInTenantContext(ctx, (db) =>
        db.employee.findFirst({
            where: { id, tenantId: ctx.tenantId },
            select: { id: true, fullName: true, workEmail: true, status: true, department: true, jobTitle: true, managerEmployeeId: true, source: true, startDate: true, endDate: true, externalId: true, syncedAt: true },
        }),
    );
}

/**
 * A TERMINATED row is what the leaver pass disables directory accounts for,
 * whatever the row's source, so recording one by hand takes the key every
 * leaver surface takes. The other statuses start no pass and stay with
 * `personnel.manage`.
 */
async function assertMayRecordTerminated(ctx: RequestContext): Promise<void> {
    if (ctx.appPermissions?.admin?.tenant_lifecycle) return;
    await appendAuditEntry({
        tenantId: ctx.tenantId,
        userId: ctx.userId,
        actorType: ctx.apiKeyId ? 'API_KEY' : 'USER',
        entity: 'Tenant',
        entityId: ctx.tenantId,
        action: 'AUTHZ_DENIED',
        requestId: ctx.requestId,
        detailsJson: {
            category: 'access',
            event: 'authz_denied',
            reason: 'terminated_employee_is_owner_tier',
            required: 'admin.tenant_lifecycle',
        },
    }).catch(() => undefined);
    throw forbidden('Only an owner can add a person as already terminated.', {
        reason: 'TERMINATED_EMPLOYEE_IS_OWNER_TIER',
    });
}

export async function createEmployee(ctx: RequestContext, data: z.infer<typeof CreateEmployeeSchema>) {
    if (!ctx.permissions?.canAdmin && !ctx.appPermissions?.personnel?.manage) {
        throw forbidden('You do not have permission to manage personnel.');
    }
    if (data.status === 'TERMINATED') await assertMayRecordTerminated(ctx);
    return runInTenantContext(ctx, async (db) => {
        // One address is one employee whatever its casing: the account link is
        // made on `emailKey`, and two rows on one key link to nothing, so the
        // leaver pass would act for neither. The unique index compares exactly.
        // The stored value stays as typed, because the HRIS upsert finds a row
        // by the feed's own spelling.
        const key = emailKey(data.workEmail);
        await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`employee-email:${ctx.tenantId}:${key}`}))`;
        const taken = await db.$queryRaw<Array<{ id: string }>>`
            SELECT "id" FROM "Employee"
            WHERE "tenantId" = ${ctx.tenantId} AND lower(btrim("workEmail")) = ${key}
            LIMIT 1`;
        if (taken.length > 0) {
            throw conflict('An employee with this work email is already on the roster.');
        }
        const employee = await db.employee.create({
            data: {
                tenantId: ctx.tenantId,
                fullName: sanitizePlainText(data.fullName),
                workEmail: data.workEmail,
                status: data.status,
                department: data.department ? sanitizePlainText(data.department) : null,
                jobTitle: data.jobTitle ? sanitizePlainText(data.jobTitle) : null,
                startDate: data.startDate ? new Date(data.startDate) : null,
                source: 'MANUAL',
            },
        });
        await logEvent(db, ctx, {
            action: 'CREATE',
            entityType: 'Employee',
            entityId: employee.id,
            // The employee by record id (`entityId`) only (#5950, owner
            // decision 2026-11-25): no name or work e-mail in the row. A reader
            // resolves the id while the record exists.
            details: 'Created employee',
            detailsJson: { category: 'entity_lifecycle', entityName: 'Employee', operation: 'created', after: { status: employee.status }, summary: 'Created employee' },
        });
        return employee;
    });
}

/**
 * The manager field's update path — and ONLY the manager field (#2492).
 *
 * ═══ WHY THIS EXISTS ═══
 *
 * `Employee.managerEmployeeId` had exactly one writer: `hris-sync.ts`, which
 * needs an ENABLED BambooHR/Workday connection, a feed carrying `managerEmail`,
 * and that manager present in the same roster. `createEmployee` cannot set it
 * and there was no update path at all. So at a tenant that onboards people by
 * hand — every tenant before it wires an HRIS — no employee has a manager,
 * nothing can give one, and the leaver mail #2488 raised to WARN has no
 * recipient on every single disable. This is the cause; #2488 logged the
 * symptom.
 *
 * ═══ `status` IS NOT REACHABLE FROM HERE, AND THAT IS THE WHOLE DESIGN ═══
 *
 * CLAUDE.md: "There is no update path for an employee's status outside HRIS
 * sync." `TERMINATED` is what makes a worker a candidate for a real directory
 * disable, so a second writer on that column is a second way to cause an
 * automated write to a customer's directory. A general `updateEmployee` would
 * have been one. Three independent things stop it:
 *
 *   1. `SetEmployeeManagerSchema` is `.strict()` and declares ONE key, so a
 *      body carrying `status` is a 400 — not a silently stripped field the
 *      caller believes was applied.
 *   2. The Prisma `data` literal below names one column. It is not spread
 *      from the parsed body, so widening the schema alone cannot widen the
 *      write.
 *   3. The route's URL is `.../personnel/[employeeId]/manager` — it names the
 *      field it writes, so adding a second field means moving the route,
 *      which is a diff a reviewer cannot miss.
 *
 * Which test pins which rail, because they are not all the same kind of claim:
 * rail 2 is structural and belongs to
 * `tests/guards/employee-status-single-write-seam.test.ts`, which fails if this
 * body writes anything but `managerEmployeeId` — a spread included — and also
 * if a third FILE starts writing an `Employee` row at all. Rail 1 is
 * behavioural and belongs to `tests/unit/personnel-manager-update.test.ts`,
 * which parses a body carrying `status` and requires it to throw. Rail 3 is
 * neither: it is a shape a reviewer reads, and its only mechanical trace is
 * that moving the route breaks the `ROUTE_PERMISSIONS` rule and the
 * `PRIVILEGED_ROOTS` leaf that name this path.
 *
 * ═══ PRECEDENCE: THE FEED WINS WHEN IT SPEAKS, THE MANUAL VALUE STANDS WHEN
 *     IT DOES NOT ═══
 *
 * This is the existing behaviour of the other writer, stated and tested rather
 * than introduced — `hris-sync.ts` needed no change for it. Its manager pass
 * writes `managerEmployeeId` only for roster rows whose `managerEmail`
 * RESOLVES to somebody in the same roster, and it never writes null. So:
 *
 *   • feed names a manager        → the feed's value replaces whatever is here;
 *   • feed is silent about it     → the value set here survives, indefinitely.
 *
 * The rejected alternative is a stickiness marker (a `managerSource` column)
 * making a manual value outlive the feed permanently. That buys the failure
 * nobody notices: a reorg moves somebody under a new manager, Workday says so
 * every night, and the row keeps pointing at whoever was correct on the day
 * somebody hand-fixed it — so the leaver mail goes to the wrong manager at the
 * one moment it matters, silently.
 *
 * The direction chosen fails the other way, and that way is visible: the
 * manager is on screen in the roster, and this function leaves an
 * `entity_lifecycle` audit row carrying BEFORE and AFTER, so "who last set
 * this, and to what" still has an answer and the correction can be re-applied.
 * It also only bites a tenant that has a feed AND hand-corrects it; the tenant
 * this issue is about has no second speaker at all.
 *
 * Tested both ways in `tests/unit/personnel-manager-update.test.ts`.
 */
export const SetEmployeeManagerSchema = z
    .object({
        /**
         * Null clears the manager — an explicit "reports to nobody", which is
         * a real answer for a founder and the only way to undo a mistake.
         */
        managerEmployeeId: z.string().cuid().nullable(),
    })
    // .strict(), not .strip(): an undeclared field is a 400, not a silent
    // drop. See CreateControlSchema in @/lib/schemas — same reasoning, and
    // here it is also the first of the three rails keeping `status` out.
    .strict();

export async function setEmployeeManager(
    ctx: RequestContext,
    employeeId: string,
    data: z.infer<typeof SetEmployeeManagerSchema>,
) {
    if (!ctx.permissions?.canAdmin && !ctx.appPermissions?.personnel?.manage) {
        throw forbidden('You do not have permission to manage personnel.');
    }
    return runInTenantContext(ctx, async (db) => {
        const employee = await db.employee.findFirst({
            where: { id: employeeId, tenantId: ctx.tenantId },
            select: { id: true, fullName: true, workEmail: true, managerEmployeeId: true },
        });
        if (!employee) throw notFound('Employee not found.');

        const managerEmployeeId = data.managerEmployeeId;
        if (managerEmployeeId !== null) {
            // Self-reference, refused for the reason leaver.ts already refuses
            // to USE one: some feeds encode "reports to nobody" that way, and a
            // worker who is their own manager is a leaver whose offboarding
            // mail is addressed to the mailbox the pass just disabled.
            if (managerEmployeeId === employee.id) {
                throw badRequest('An employee cannot be their own manager.');
            }
            // The FK `Employee.managerEmployeeId → Employee.id` is NOT
            // tenant-scoped — the database would happily accept another
            // tenant's employee id. RLS narrows this read to the caller's
            // tenant, so a foreign id resolves to nothing and is refused here
            // rather than linking an org chart across a tenant boundary.
            const manager = await db.employee.findFirst({
                where: { id: managerEmployeeId, tenantId: ctx.tenantId },
                select: { id: true },
            });
            if (!manager) throw notFound('Manager not found.');
        }

        const updated = await db.employee.update({
            where: { id: employee.id },
            // ONE column. Not a spread of `data` — see rail 2 above.
            data: { managerEmployeeId },
            select: { id: true, fullName: true, workEmail: true, managerEmployeeId: true },
        });

        await logEvent(db, ctx, {
            action: 'UPDATE',
            entityType: 'Employee',
            entityId: updated.id,
            // By record id only (#5950): `entityId` names the employee.
            details: 'Set manager for employee',
            detailsJson: {
                category: 'entity_lifecycle',
                entityName: 'Employee',
                operation: 'updated',
                changedFields: ['managerEmployeeId'],
                // BEFORE is what makes a later HRIS overwrite recoverable:
                // the precedence above lets the feed replace this value, and
                // this row is where the replaced one is still written down.
                before: { managerEmployeeId: employee.managerEmployeeId },
                after: { managerEmployeeId: updated.managerEmployeeId },
                summary: 'Set manager for employee',
            },
        });

        return updated;
    });
}
