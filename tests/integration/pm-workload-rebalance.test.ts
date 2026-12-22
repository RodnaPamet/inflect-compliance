/**
 * The ways to rebalance in the PM module (Islestone module A21b), through
 * `getWorkloadCell` against a real database, as `app_user`:
 *
 *   - an over-capacity week lists its largest items with "Assign to" naming only
 *     ACTIVE people already on the item's project who stay within capacity, "Move
 *     dates" later dates that fit, and the items due on a whole day off (never a
 *     type);
 *   - offered only to a signed-in person who reads work items and holds
 *     `pm_work_items.assign` or `pm_work_items.edit`: a Viewer, a custom role with
 *     neither, an API key and a job get none; a role with one key gets that kind
 *     only;
 *   - nothing is written by reading them (no audit entry, no item version);
 *   - a week within capacity has none, a week further than 52 weeks ahead says so;
 *     the existing assign write then moves the hours.
 *
 * Islestone's `tests/integration/workload-rebalance.test.ts` (3.5c; its owner
 * decisions 283 and 299), same licensor, on the module's tables, keys and contexts.
 */
import { PrismaClient, type Role } from '@prisma/client';
import { randomUUID } from 'crypto';

import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { DB_AVAILABLE } from './db-helper';
import type { RequestContext } from '@/app-layer/types';
import { createProject } from '@/app-layer/usecases/pm/project';
import { createTeam, updateTeam } from '@/app-layer/usecases/pm/team';
import { setTimeOffDays } from '@/app-layer/usecases/pm/time-off';
import { assignWorkItem, createWorkItem } from '@/app-layer/usecases/pm/work-item';
import { listWorkItemTypes } from '@/app-layer/usecases/pm/work-item-type';
import { getWorkloadCell } from '@/app-layer/usecases/pm/workload';
import { getPermissionsForRole, withModuleRoles, type PermissionSet } from '@/lib/permissions';
import { hashForLookup } from '@/lib/security/encryption';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const T = `pm-wkr-${SUITE}`;
const users: Record<string, string> = {};
let orgId = '';
const savedFlag = process.env.MODULE_PREVIEW_PM_TENANTS;
/** Each PM role with the inflect role its member holds here. */
const INFLECT_ROLE = { OWNER: 'OWNER', MEMBER: 'EDITOR', VIEWER: 'READER' } as const satisfies Record<string, Role>;
type PmRole = keyof typeof INFLECT_ROLE;

/** A member's context, each a request of its own; `tweak` changes the module's permissions (a custom role's). */
function ctxOf(who: string, role: PmRole, extra: Partial<RequestContext> = {}, tweak?: (p: PermissionSet) => void): RequestContext {
    const moduleRoles = { PM: role };
    const appPermissions = structuredClone(withModuleRoles(getPermissionsForRole(INFLECT_ROLE[role]), moduleRoles as never));
    tweak?.(appPermissions);
    return makeRequestContext(INFLECT_ROLE[role], { tenantId: T, tenantSlug: T, userId: users[who], requestId: `${SUITE}-${randomUUID()}`, heldModules: ['PM'], moduleRoles, appPermissions, ...extra });
}

/** This week's Monday in UTC (the tests' workspace counts on the default calendar in UTC), plus `n` days. */
function fromThisMonday(n: number): string {
    const now = new Date();
    const back = (now.getUTCDay() + 6) % 7;
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - back + n)).toISOString().slice(0, 10);
}
const NEXT = (n: number) => fromThisMonday(7 + n);

describeFn('the ways to rebalance', () => {
    let owner: RequestContext;
    const ids: Record<string, string> = {};

    async function mk(who: string, role: PmRole): Promise<RequestContext> {
        const email = `pm-wkr-${who}-${SUITE}@example.com`;
        users[who] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: who } })).id;
        await prisma.tenantMembership.create({ data: { tenantId: T, userId: users[who]!, role: INFLECT_ROLE[role] } });
        await prisma.tenantModuleRole.create({ data: { tenantId: T, userId: users[who]!, module: 'PM', role } });
        return ctxOf(who, role);
    }

    beforeAll(async () => {
        process.env.MODULE_PREVIEW_PM_TENANTS = T;
        orgId = (await prisma.organization.create({ data: { name: T, slug: T } })).id;
        await prisma.tenant.create({ data: { id: T, name: T, slug: T, organizationId: orgId } });
        await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
        owner = await mk('owner', 'OWNER');
        const ana = await mk('ana', 'MEMBER');
        await mk('bo', 'MEMBER');
        await mk('cy', 'MEMBER');
        await mk('dan', 'MEMBER');
        await mk('viewer', 'VIEWER');

        const hours = await createTeam(owner, { name: 'Hours' });
        await updateTeam(owner, hours.id, { estimateUnit: 'HOURS' });
        const web = (await createProject(owner, { teamId: hours.id, name: 'Website', keyPrefix: 'WEB' })).id;
        const ops = (await createProject(owner, { teamId: hours.id, name: 'Ops', keyPrefix: 'OPS' })).id;
        const typeId = (await listWorkItemTypes(owner))[0]!.id;
        const make = async (name: string, input: Record<string, unknown>) => {
            ids[name] = (await createWorkItem(owner, { projectId: web, typeId, title: name, ...input })).id;
        };
        // Ana next week: 30h and 20h on Website, 5h on Ops, all due on her day off: 55h against 32h.
        await make('big', { assigneeId: users.ana, startDate: NEXT(0), dueDate: NEXT(4), estimateMinutes: 1800 });
        await make('mid', { assigneeId: users.ana, startDate: NEXT(0), dueDate: NEXT(4), estimateMinutes: 1200 });
        await make('opsy', { projectId: ops, assigneeId: users.ana, dueDate: NEXT(4), estimateMinutes: 300 });
        // Bo on Website with 10h; Cy on Ops with 2h; Dan on Website but deactivated.
        await make('bo1', { assigneeId: users.bo, startDate: NEXT(0), dueDate: NEXT(4), estimateMinutes: 600 });
        await make('cy1', { projectId: ops, assigneeId: users.cy, dueDate: NEXT(2), estimateMinutes: 120 });
        await make('dan1', { assigneeId: users.dan, dueDate: NEXT(2), estimateMinutes: 60 });
        // Far ahead: a week over capacity 60 weeks from now.
        await make('far', { assigneeId: users.ana, startDate: fromThisMonday(7 * 60), dueDate: fromThisMonday(7 * 60 + 4), estimateMinutes: 3000 });
        await setTimeOffDays(ana, { days: [{ day: NEXT(4), minutes: null, type: 'SICK' }] });
        await prisma.tenantMembership.updateMany({ where: { tenantId: T, userId: users.dan }, data: { status: 'DEACTIVATED' } });
    });

    afterAll(async () => {
        if (savedFlag === undefined) delete process.env.MODULE_PREVIEW_PM_TENANTS;
        else process.env.MODULE_PREVIEW_PM_TENANTS = savedFlag;
        await deleteAuditRowsForTenants(prisma, [T]);
        await prisma.tenant.updateMany({ where: { id: T }, data: { deletedAt: new Date() } });
        await prisma.tenantModuleRole.deleteMany({ where: { tenantId: T } });
        await prisma.notification.deleteMany({ where: { tenantId: T } });
        await prisma.notificationOutbox.deleteMany({ where: { tenantId: T } });
        await prisma.workItem.updateMany({ where: { tenantId: T }, data: { assigneeId: null } });
        await prisma.tenantMembership.deleteMany({ where: { tenantId: T } });
        await prisma.tenant.deleteMany({ where: { id: T } });
        await deleteOrgAuditRowsForOrganizations(prisma, [orgId]);
        await prisma.organization.deleteMany({ where: { id: orgId } });
        await deleteAuditRowsForUsers(prisma, Object.values(users));
        await prisma.user.deleteMany({ where: { id: { in: Object.values(users) } } });
        await prisma.$disconnect();
    });

    it('names who on the project has room, the earliest later dates and what is due on a day off', async () => {
        const cell = await getWorkloadCell(ctxOf('owner', 'OWNER'), { userId: users.ana!, week: NEXT(0) });
        expect(cell.overMinutes).toBeGreaterThan(0);
        const r = cell.rebalance!;
        expect(r.offered).toEqual({ assign: true, moveDates: true });
        expect(r.assignUnavailable).toBe(false);
        expect(r.items.map((i) => [i.key, i.minutes])).toEqual([
            ['WEB-1', 1800],
            ['WEB-2', 1200],
            ['OPS-1', 300],
        ]);
        // Bo (30h free) takes either Website item; Dan is deactivated, Cy is not on Website.
        expect(r.items[0]!.assignTo).toEqual([{ userId: users.bo, name: 'bo', freeMinutes: 1800 }]);
        expect(r.items[1]!.assignTo.map((a) => a.userId)).toEqual([users.bo]);
        // Cy takes the Ops item; Bo is not on Ops.
        expect(r.items[2]!.assignTo.map((a) => a.userId)).toEqual([users.cy]);
        expect(r.items.filter((i) => !(i.moveTo && i.moveTo.dueDate! > NEXT(4)))).toEqual([]);
        // Every item due on Friday, her day off, is named, most minutes first.
        expect(r.dueDuringTimeOff).toEqual([
            { id: ids.big, key: 'WEB-1', title: 'big', dueDate: NEXT(4) },
            { id: ids.mid, key: 'WEB-2', title: 'mid', dueDate: NEXT(4) },
            { id: ids.opsy, key: 'OPS-1', title: 'opsy', dueDate: NEXT(4) },
        ]);
        expect(JSON.stringify(cell)).not.toContain('"type"');
        expect(JSON.stringify(cell)).not.toContain('SICK');
    });

    it('writes nothing when it is read', async () => {
        const before = await prisma.auditLog.count({ where: { tenantId: T } });
        const versions = await prisma.workItem.findMany({ where: { tenantId: T }, select: { id: true, version: true }, orderBy: { id: 'asc' } });
        await getWorkloadCell(ctxOf('owner', 'OWNER'), { userId: users.ana!, week: NEXT(0) });
        expect(await prisma.auditLog.count({ where: { tenantId: T } })).toBe(before);
        expect(await prisma.workItem.findMany({ where: { tenantId: T }, select: { id: true, version: true }, orderBy: { id: 'asc' } })).toEqual(versions);
    });

    it('is offered only to a person who could make the write', async () => {
        const viewer = await getWorkloadCell(ctxOf('viewer', 'VIEWER'), { userId: users.ana!, week: NEXT(0) });
        expect(viewer.overMinutes).toBeGreaterThan(0);
        expect(viewer.rebalance).toBeNull();
        expect(viewer.rebalanceNote).toBeNull();

        const key = await getWorkloadCell(ctxOf('owner', 'OWNER', { apiKeyId: 'key-1' }), { userId: users.ana!, week: NEXT(0) });
        expect(key.rebalance).toBeNull();
        const job = await getWorkloadCell(ctxOf('owner', 'OWNER', { actorType: 'JOB' }), { userId: users.ana!, week: NEXT(0) });
        expect(job.rebalance).toBeNull();

        const datesOnly = await getWorkloadCell(ctxOf('cy', 'MEMBER', {}, (p) => (p.pm_work_items.assign = false)), { userId: users.ana!, week: NEXT(0) });
        expect(datesOnly.rebalance!.offered).toEqual({ assign: false, moveDates: true });
        expect(datesOnly.rebalance!.items.every((i) => i.assignTo.length === 0 && i.moveTo !== null)).toBe(true);

        const neither = ctxOf('cy', 'MEMBER', {}, (p) => {
            p.pm_work_items.assign = false;
            p.pm_work_items.edit = false;
        });
        expect((await getWorkloadCell(neither, { userId: users.ana!, week: NEXT(0) })).rebalance).toBeNull();
    });

    it('has none for a week within capacity, and says when a week is too far ahead', async () => {
        const bo = await getWorkloadCell(ctxOf('owner', 'OWNER'), { userId: users.bo!, week: NEXT(0) });
        expect(bo.overMinutes).toBe(0);
        expect(bo.rebalance).toBeNull();
        const far = await getWorkloadCell(ctxOf('owner', 'OWNER'), { userId: users.ana!, week: fromThisMonday(7 * 60) });
        expect(far.overMinutes).toBeGreaterThan(0);
        expect(far.rebalance).toBeNull();
        expect(far.rebalanceNote).toBe('TOO_FAR_AHEAD');
    });

    it('lets the existing assign write move the hours', async () => {
        const item = await prisma.workItem.findUniqueOrThrow({ where: { id: ids.big! }, select: { version: true } });
        await assignWorkItem(owner, ids.big!, { assigneeId: users.bo! }, item.version);
        const ana = await getWorkloadCell(ctxOf('owner', 'OWNER'), { userId: users.ana!, week: NEXT(0) });
        expect(ana.items.map((i) => i.key)).not.toContain('WEB-1');
        const bo = await getWorkloadCell(ctxOf('owner', 'OWNER'), { userId: users.bo!, week: NEXT(0) });
        expect(bo.items.map((i) => i.key)).toContain('WEB-1');
        expect(bo.overMinutes).toBe(0);
    });
});
