/**
 * Many people writing work items at once (Islestone module HH; the H2 gate:
 * reordering, key allocation and bulk updates under parallel writers).
 *
 * The invariants are read from the tables afterwards, never only from what a
 * usecase answered: numbers without a gap or a repeat, a place of its own for
 * every item, no lost update, and an audit entry that says the state an item
 * really left.
 */
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';

import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { DB_AVAILABLE } from './db-helper';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { hashForLookup } from '@/lib/security/encryption';
import { createProject } from '@/app-layer/usecases/pm/project';
import { queuedProjectCount } from '@/app-layer/usecases/pm/project-sequence-queue';
import { createTeam } from '@/app-layer/usecases/pm/team';
import { createWorkItem, updateWorkItem } from '@/app-layer/usecases/pm/work-item';
import { bulkSetWorkItemDueDate, bulkSetWorkItemState } from '@/app-layer/usecases/pm/work-item-bulk';
import { moveWorkItemOnBoard, moveWorkItemToProject, reorderWorkItem } from '@/app-layer/usecases/pm/work-item-moves';
import { listWorkItemTypes } from '@/app-layer/usecases/pm/work-item-type';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(240_000);

const SUITE = randomUUID().slice(0, 8);
const A = `pm-wic-a-${SUITE}`;
/** How many people create in one project at the same moment. */
const BURST = 25;

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** What the refused writes said: empty when every write landed. */
const refused = (settled: Array<PromiseSettledResult<unknown>>): string[] => settled.flatMap((r) => (r.status === 'rejected' ? [String(r.reason)] : []));
const from = (first: number, count: number): number[] => Array.from({ length: count }, (_, i) => first + i);
const ascending = (numbers: number[]): number[] => [...numbers].sort((x, y) => x - y);

describeFn('work items under parallel writers', () => {
    let orgId = '';
    let userId = '';
    let teamId = '';
    let typeId = '';
    const states: Record<string, string> = {};
    const savedFlag = process.env.MODULE_PREVIEW_PM_TENANTS;

    const owner = () => {
        const moduleRoles = { PM: 'OWNER' };
        return makeRequestContext('OWNER', {
            tenantId: A,
            tenantSlug: A,
            userId,
            heldModules: ['PM'],
            moduleRoles,
            appPermissions: withModuleRoles(getPermissionsForRole('OWNER'), moduleRoles as never),
        });
    };

    beforeAll(async () => {
        process.env.MODULE_PREVIEW_PM_TENANTS = A;
        orgId = (await prisma.organization.create({ data: { name: A, slug: A } })).id;
        await prisma.tenant.create({ data: { id: A, name: A, slug: A, organizationId: orgId } });
        await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
        const email = `pm-wic-${SUITE}@example.com`;
        userId = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email) } })).id;
        await prisma.tenantMembership.create({ data: { tenantId: A, userId, role: 'OWNER' } });
        const team = await createTeam(owner(), { name: 'Core' });
        teamId = team.id;
        for (const s of team.workflowStates) states[s.name] = s.id;
        typeId = (await listWorkItemTypes(owner()))[0]!.id;
    });

    afterAll(async () => {
        if (savedFlag === undefined) delete process.env.MODULE_PREVIEW_PM_TENANTS;
        else process.env.MODULE_PREVIEW_PM_TENANTS = savedFlag;
        await deleteAuditRowsForTenants(prisma, [A]);
        await prisma.tenant.updateMany({ where: { id: A }, data: { deletedAt: new Date() } });
        await prisma.notification.deleteMany({ where: { tenantId: A } });
        await prisma.notificationOutbox.deleteMany({ where: { tenantId: A } });
        await prisma.tenantMembership.deleteMany({ where: { tenantId: A } });
        await prisma.tenant.deleteMany({ where: { id: A } });
        await deleteOrgAuditRowsForOrganizations(prisma, [orgId]);
        await prisma.organization.deleteMany({ where: { id: orgId } });
        await deleteAuditRowsForUsers(prisma, [userId]);
        await prisma.user.deleteMany({ where: { id: userId } });
        await prisma.$disconnect();
    });

    const project = async (keyPrefix: string) => (await createProject(owner(), { teamId, name: keyPrefix, keyPrefix })).id;
    const item = (projectId: string, title: string, extra: Partial<Parameters<typeof createWorkItem>[1]> = {}) => createWorkItem(owner(), { projectId, typeId, title, ...extra });
    const lastNumber = async (projectId: string) => (await prisma.projectKeySequence.findUniqueOrThrow({ where: { projectId } })).lastValue;
    const numbersOf = async (projectId: string) => ascending((await prisma.workItem.findMany({ where: { projectId }, select: { number: true } })).map((r) => r.number));

    describe('key allocation', () => {
        it(`${BURST} creates in one project at once all succeed without a gap, beside creates elsewhere and creates that fail`, async () => {
            const [here, there] = [await project('KEYA'), await project('KEYB')];
            const [a, b, bad] = await Promise.all([
                Promise.allSettled(from(0, BURST).map((i) => item(here, `burst ${i}`))),
                Promise.allSettled(from(0, 10).map((i) => item(there, `other ${i}`))),
                Promise.allSettled(from(0, 5).map((i) => item(here, `bad ${i}`, { stateId: 'no-such-state' }))),
            ]);
            expect(refused(a)).toEqual([]);
            expect(refused(b)).toEqual([]);
            expect(refused(bad)).toHaveLength(5);
            expect(await numbersOf(here)).toEqual(from(1, BURST));
            expect(await numbersOf(there)).toEqual(from(1, 10));
            expect([await lastNumber(here), await lastNumber(there)]).toEqual([BURST, 10]);
            expect(queuedProjectCount()).toBe(0);
        });

        it('creates in a project racing moves into it share one series, and every moved item keeps its old key', async () => {
            const [source, target] = [await project('KEYC'), await project('KEYD')];
            const roots: Array<{ id: string; number: number }> = [];
            const moved: Array<{ id: string; number: number }> = [];
            for (const i of from(0, 4)) {
                const root = await item(source, `root ${i}`);
                roots.push(root);
                moved.push(root, await item(source, `sub ${i}-0`, { parentId: root.id }), await item(source, `sub ${i}-1`, { parentId: root.id }));
            }
            const settled = await Promise.allSettled([
                ...from(0, 12).map((i) => item(target, `into ${i}`)),
                ...roots.map((r) => moveWorkItemToProject(owner(), r.id, { projectId: target })),
                ...from(0, 3).map((i) => item(source, `left ${i}`)),
            ]);
            expect(refused(settled)).toEqual([]);
            expect(await numbersOf(target)).toEqual(from(1, 12 + moved.length));
            const aliases = await prisma.workItemKeyAlias.findMany({ where: { projectId: source }, select: { workItemId: true, number: true } });
            expect(new Map(aliases.map((a) => [a.workItemId, a.number]))).toEqual(new Map(moved.map((m) => [m.id, m.number])));
            // A number once given is never given again.
            expect(await numbersOf(source)).toEqual(from(moved.length + 1, 3));
        });
    });

    describe('reordering', () => {
        it('many items dropped into the same gap each get a place of their own, in it, and no new version', async () => {
            const projectId = await project('GAPS');
            const items = [];
            for (const i of from(0, 17)) items.push(await item(projectId, `gap ${i}`));
            const [anchor, successor, ...movers] = items;
            expect(refused(await Promise.allSettled(movers.map((m) => reorderWorkItem(owner(), m.id, { afterId: anchor!.id }))))).toEqual([]);

            const rows = await prisma.workItem.findMany({ where: { projectId }, select: { id: true, sortKey: true, version: true } });
            expect(new Set(rows.map((r) => r.sortKey)).size).toBe(rows.length);
            const keyOf = new Map(rows.map((r) => [r.id, r.sortKey]));
            const outside = movers.filter((m) => !(keyOf.get(anchor!.id)! < keyOf.get(m.id)! && keyOf.get(m.id)! < keyOf.get(successor!.id)!));
            expect(outside).toEqual([]);
            expect(rows.filter((r) => r.version !== 1)).toEqual([]);
        });

        it('one item dropped into another column and reordered at once, with creates between: no deadlock, every drop lands', async () => {
            const projectId = await project('MIXD');
            const items = [];
            for (const i of from(0, 8)) items.push(await item(projectId, `mix ${i}`));
            const [anchor, ...targets] = items;
            const settled = await Promise.allSettled([
                ...targets.flatMap((t) => [moveWorkItemOnBoard(owner(), t.id, { stateId: states['In progress']!, position: { afterId: anchor!.id } }), reorderWorkItem(owner(), t.id, { afterId: anchor!.id })]),
                ...from(0, 3).map((i) => item(projectId, `append ${i}`)),
            ]);
            expect(refused(settled)).toEqual([]);
            const rows = await prisma.workItem.findMany({ where: { projectId }, select: { id: true, sortKey: true, stateId: true } });
            expect(new Set(rows.map((r) => r.sortKey)).size).toBe(8 + 3);
            const ids = new Set(targets.map((t) => t.id));
            const anchorKey = rows.find((r) => r.id === anchor!.id)!.sortKey;
            expect(rows.filter((r) => ids.has(r.id) && (r.stateId !== states['In progress'] || r.sortKey <= anchorKey))).toEqual([]);
        });
    });

    describe('bulk updates', () => {
        it('two bulk changes that share half their items, sent in opposite orders: both apply, and each version counts each once', async () => {
            const projectId = await project('BULK');
            const ids: string[] = [];
            for (const i of from(0, 30)) ids.push((await item(projectId, `overlap ${i}`)).id);
            const first = ids.slice(0, 20);
            const second = ids.slice(10).reverse();
            expect(
                refused(
                    await Promise.allSettled([
                        bulkSetWorkItemState(owner(), { workItemIds: first, stateId: states['In progress']! }),
                        bulkSetWorkItemDueDate(owner(), { workItemIds: second, dueDate: '2027-01-15' }),
                    ]),
                ),
            ).toEqual([]);
            const rows = await prisma.workItem.findMany({ where: { projectId }, select: { id: true, version: true, stateId: true, dueDate: true } });
            const found = new Map(rows.map((r) => [r.id, [r.version, r.stateId === states['In progress'], r.dueDate?.toISOString().slice(0, 10) ?? null]]));
            const expected = new Map(ids.map((id, i) => [id, [1 + (i < 20 ? 1 : 0) + (i >= 10 ? 1 : 0), i < 20, i >= 10 ? '2027-01-15' : null]]));
            expect(found).toEqual(expected);
        });

        it("a bulk change over a parent's sub-items and a move of that parent, which meet in opposite orders: both apply", async () => {
            const [projectId, elsewhere] = [await project('SUBA'), await project('SUBB')];
            const root = await item(projectId, 'root');
            const subs: string[] = [];
            // Each before the one made before it: their order on the board is the reverse of their ids'.
            for (const i of from(0, 20)) subs.push((await item(projectId, `sub ${i}`, { parentId: root.id, ...(subs.length > 0 ? { position: { beforeId: subs[subs.length - 1]! } } : {}) })).id);
            expect(
                refused(
                    await Promise.allSettled([
                        bulkSetWorkItemState(owner(), { workItemIds: subs, stateId: states['In progress']! }),
                        moveWorkItemToProject(owner(), root.id, { projectId: elsewhere }),
                    ]),
                ),
            ).toEqual([]);
            expect(await prisma.workItem.count({ where: { id: { in: [root.id, ...subs] }, projectId: elsewhere } })).toBe(21);
            expect(await prisma.workItem.count({ where: { id: { in: subs }, stateId: states['In progress'] } })).toBe(20);
        });

        it('a bulk change against an edit that names its version never loses either', async () => {
            const projectId = await project('VERS');
            const items = [];
            for (const i of from(0, 12)) items.push(await item(projectId, `versioned ${i}`));
            const target = items[6]!;
            const [bulk, single] = await Promise.allSettled([
                bulkSetWorkItemDueDate(owner(), { workItemIds: items.map((i) => i.id), dueDate: '2027-02-01' }),
                updateWorkItem(owner(), target.id, { title: 'renamed' }, target.version),
            ]);
            expect(refused([bulk])).toEqual([]);
            const row = await prisma.workItem.findUniqueOrThrow({ where: { id: target.id } });
            const landed = single.status === 'fulfilled';
            // The edit first: both stand. The bulk change first: the edit's version is stale, and it is told so.
            expect([row.dueDate?.toISOString().slice(0, 10), row.version, landed ? null : (single.reason as { status?: number }).status]).toEqual(['2027-02-01', target.version + (landed ? 2 : 1), landed ? null : 409]);
        });

        it('says in the audit trail the state an item really left, when another writer changed it meanwhile', async () => {
            const projectId = await project('AUDT');
            const [a, b] = [await item(projectId, 'stale a'), await item(projectId, 'stale b')];
            let bulk: Promise<unknown> | undefined;
            await prisma.$transaction(
                async (tx) => {
                    await tx.$queryRaw`SELECT "id" FROM "pm"."WorkItem" WHERE "id" = ${b.id} FOR UPDATE`;
                    bulk = bulkSetWorkItemState(owner(), { workItemIds: [a.id, b.id], stateId: states.Done! });
                    // The bulk change waits on b while this writer moves it on.
                    await pause(800);
                    await tx.$executeRaw`UPDATE "pm"."WorkItem" SET "stateId" = ${states['In progress']!}, "stateCategory" = 'STARTED', "startedAt" = now() WHERE "id" = ${b.id}`;
                },
                { timeout: 20_000 },
            );
            await bulk;
            const entry = await prisma.auditLog.findFirstOrThrow({ where: { tenantId: A, entityId: b.id, action: 'WORK_ITEM_STATE_CHANGED' }, orderBy: { createdAt: 'desc' } });
            expect(entry.detailsJson).toMatchObject({ fromStateId: states['In progress'], toStateId: states.Done });
        });
    });
});
