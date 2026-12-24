/**
 * A work item's own goal (Islestone module A16b), against a real database:
 *
 *   - naming and clearing it: versioned, audited, told to the watchers; a
 *     deleted goal is 404 and an archived one 409, on a create, a write and an
 *     accepted intake request; never inherited, kept on a move to another
 *     project; `pm_goals.view` asked to name one, not to clear one;
 *   - a repeat's copy takes its source's goal; an archived, a deleted and an
 *     unreadable one is skipped and named;
 *   - the list's and the timeline's `goalId` and `initiativeId` filters: the
 *     project path and the direct path over the live subtree, each item once,
 *     within the reader's projects; refused without `pm_goals.view`;
 *   - the ancestry in one statement, against hand-written vectors and a naive
 *     walk over random trees, the goals counted and never named for a reader
 *     who may not read them; another workspace's item is 404.
 *
 * Islestone's `tests/integration/goals.test.ts` (its item, filter and
 * ancestry sections), same licensor, on the module's keys and contexts.
 */
import { PrismaClient, type Role } from '@prisma/client';
import { randomUUID } from 'crypto';

import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { DB_AVAILABLE } from './db-helper';
import { verifyAuditChain } from '@/lib/audit';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { hashForLookup } from '@/lib/security/encryption';
import type { GrantedModuleId } from '@/lib/modules/gate';
import { addDays, dayKey } from '@/app-layer/domain/pm/cycle';
import { cycleToday } from '@/app-layer/usecases/pm/cycle';
import { createGoal, deleteGoal, restoreGoal, setGoalArchived, updateGoal } from '@/app-layer/usecases/pm/goal';
import { createInitiative, deleteInitiative, setProjectInitiative } from '@/app-layer/usecases/pm/initiative';
import { createIntakeForm } from '@/app-layer/usecases/pm/intake-form';
import { acceptIntakeRequest, sendIntakeRequest } from '@/app-layer/usecases/pm/intake-request';
import { buildTenantSystemJobContext } from '@/app-layer/context-system';
import { setProjectIntake } from '@/app-layer/usecases/pm/intake-settings';
import { createProject } from '@/app-layer/usecases/pm/project';
import { setWorkItemRecurrence } from '@/app-layer/usecases/pm/recurrence';
import { runWorkspaceRecurrences } from '@/app-layer/usecases/pm/recurrence-run';
import { createTeam } from '@/app-layer/usecases/pm/team';
import { createWorkItem, getWorkItem, listWorkItems } from '@/app-layer/usecases/pm/work-item';
import { getWorkItemAncestry } from '@/app-layer/usecases/pm/work-item-ancestry';
import { setWorkItemGoal } from '@/app-layer/usecases/pm/work-item-goal';
import { moveWorkItemToProject } from '@/app-layer/usecases/pm/work-item-moves';
import { getWorkItemTimeline } from '@/app-layer/usecases/pm/work-item-timeline';
import { listWorkItemTypes } from '@/app-layer/usecases/pm/work-item-type';
import { getPmWorkItemViewConfig } from '@/app-layer/usecases/pm/work-item-views';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const A = `pm-ig-a-${SUITE}`;
const B = `pm-ig-b-${SUITE}`;
const ORG = `pm-ig-org-${SUITE}`;
const users: Record<string, string> = {};
let orgId = '';
const savedFlag = process.env.MODULE_PREVIEW_PM_TENANTS;

/** A context of `key` in `tenantId`, holding `pmRole`'s keys. */
function as(key: string, pmRole: string | null, tenantId = A, inflectRole: Role = 'OWNER', heldModules: GrantedModuleId[] = ['PM']) {
    const moduleRoles = pmRole ? { PM: pmRole } : {};
    return makeRequestContext(inflectRole, {
        tenantId,
        tenantSlug: tenantId,
        userId: users[key],
        heldModules,
        moduleRoles,
        appPermissions: withModuleRoles(getPermissionsForRole(inflectRole), moduleRoles as never),
    });
}

const reason = (p: Promise<unknown>) =>
    p.then(
        () => 'written',
        (e: { details?: { reason?: string }; status?: number; message: string }) => e.details?.reason ?? `${e.status}: ${e.message}`,
    );
const status = (p: Promise<unknown>) => p.then(() => 200, (e: { status?: number }) => e.status ?? 500);

describeFn("a PM work item's own goal", () => {
    let teamId = '';
    let otherProjectId = '';
    let typeId = '';
    let projectId = '';
    const owner = () => as('owner', 'OWNER');
    const member = () => as('member', 'MEMBER');
    const viewer = () => as('viewer', 'VIEWER');
    const guest = () => as('guest', 'GUEST');
    const k = (n: number) => dayKey(addDays(cycleToday(), n));

    beforeAll(async () => {
        process.env.MODULE_PREVIEW_PM_TENANTS = `${A},${B}`;
        orgId = (await prisma.organization.create({ data: { name: ORG, slug: ORG } })).id;
        for (const t of [A, B]) await prisma.tenant.create({ data: { id: t, name: t, slug: t, organizationId: orgId } });
        await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
        for (const [key, tenantId, role, pmRole] of [
            ['owner', A, 'OWNER', 'OWNER'],
            ['member', A, 'EDITOR', 'MEMBER'],
            ['viewer', A, 'READER', 'VIEWER'],
            ['guest', A, 'READER', 'GUEST'],
            ['ownerB', B, 'OWNER', 'OWNER'],
        ] as const) {
            const email = `pm-ig-${key}-${SUITE}@example.com`;
            users[key] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email) } })).id;
            await prisma.tenantMembership.create({ data: { tenantId, userId: users[key]!, role } });
            if (pmRole === 'GUEST') await prisma.tenantModuleRole.create({ data: { tenantId, userId: users[key]!, module: 'PM', role: 'GUEST' } });
        }
        const team = await createTeam(owner(), { name: 'Core' });
        teamId = team.id;
        projectId = (await createProject(owner(), { teamId, name: 'Goals', keyPrefix: 'GOL' })).id;
        otherProjectId = (await createProject(owner(), { teamId, name: 'Elsewhere', keyPrefix: 'ELS' })).id;
        typeId = (await listWorkItemTypes(owner()))[0]!.id;
    });

    afterAll(async () => {
        if (savedFlag === undefined) delete process.env.MODULE_PREVIEW_PM_TENANTS;
        else process.env.MODULE_PREVIEW_PM_TENANTS = savedFlag;
        await deleteAuditRowsForTenants(prisma, [A, B]);
        await prisma.tenant.updateMany({ where: { id: { in: [A, B] } }, data: { deletedAt: new Date() } });
        await prisma.notification.deleteMany({ where: { tenantId: { in: [A, B] } } });
        await prisma.workItem.deleteMany({ where: { tenantId: { in: [A, B] } } });
        await prisma.goal.deleteMany({ where: { tenantId: { in: [A, B] } } });
        await prisma.initiative.deleteMany({ where: { tenantId: { in: [A, B] } } });
        await prisma.tenantMembership.deleteMany({ where: { tenantId: { in: [A, B] } } });
        await prisma.tenant.deleteMany({ where: { id: { in: [A, B] } } });
        await deleteOrgAuditRowsForOrganizations(prisma, [orgId]);
        await prisma.organization.deleteMany({ where: { id: orgId } });
        await deleteAuditRowsForUsers(prisma, Object.values(users));
        await prisma.user.deleteMany({ where: { id: { in: Object.values(users) } } });
        await prisma.$disconnect();
    });

    /** The member without `pm_goals.view`, every other key held. */
    const blind = (key: string, pmRole: string) => {
        const ctx = as(key, pmRole);
        return { ...ctx, appPermissions: { ...ctx.appPermissions, pm_goals: { view: false, manage: false } } };
    };
    const newItem = (title: string, extra: Partial<Parameters<typeof createWorkItem>[1]> = {}) => createWorkItem(member(), { projectId, typeId, title, ...extra });

    describe('naming it', () => {
        it('is versioned and audited; a deleted goal is 404, an archived one 409; kept on a move; never inherited', async () => {
            const g = await createGoal(member(), { title: 'Item goal' });
            const item = await newItem('aims at a goal');
            expect(item.goalId).toBeNull();
            const set = await setWorkItemGoal(member(), item.id, { goalId: g.id }, item.version);
            expect([set.goalId, set.version]).toEqual([g.id, item.version + 1]);
            expect(await reason(setWorkItemGoal(member(), item.id, { goalId: null }, item.version))).toBe('VERSION_CONFLICT');
            // The same goal again writes nothing.
            expect((await setWorkItemGoal(member(), item.id, { goalId: g.id })).version).toBe(set.version);
            expect((await newItem('a sub-item', { parentId: item.id })).goalId).toBeNull();
            await moveWorkItemToProject(member(), item.id, { projectId: otherProjectId });
            expect((await getWorkItem(member(), item.id)).goalId).toBe(g.id);

            const archived = await createGoal(member(), { title: 'Archived goal', status: 'COMPLETED' });
            await setGoalArchived(member(), archived.id, true);
            const gone = await createGoal(member(), { title: 'Deleted goal' });
            await deleteGoal(member(), gone.id);
            const foreign = await createGoal(as('ownerB', 'OWNER', B), { title: 'Foreign goal' });
            for (const [goalId, why] of [[archived.id, 'GOAL_ARCHIVED'], [gone.id, 'GOAL_NOT_FOUND'], [foreign.id, 'GOAL_NOT_FOUND']] as const) {
                expect(await reason(setWorkItemGoal(member(), item.id, { goalId }))).toBe(why);
                expect(await reason(newItem('never made', { goalId }))).toBe(why);
            }
            expect((await setWorkItemGoal(member(), item.id, { goalId: null })).goalId).toBeNull();
            const entries = await prisma.auditLog.findMany({ where: { tenantId: A, entityId: item.id, action: 'WORK_ITEM_GOAL_CHANGED' }, orderBy: { createdAt: 'asc' } });
            expect(entries.map((e) => e.metadataJson)).toEqual([{ fromGoalId: null, toGoalId: g.id }, { fromGoalId: g.id, toGoalId: null }]);
            expect(await prisma.workItem.count({ where: { tenantId: A, title: 'never made' } })).toBe(0);
        });

        it('on a create and on an accepted request the new item names it', async () => {
            const g = await createGoal(member(), { title: 'Born with' });
            const born = await newItem('born with a goal', { goalId: g.id });
            expect(born.goalId).toBe(g.id);
            const made = await prisma.auditLog.findFirst({ where: { tenantId: A, entityId: born.id, action: 'WORK_ITEM_CREATED' } });
            expect(made?.metadataJson).toMatchObject({ goalId: g.id });
            await setProjectIntake(owner(), projectId, { enabled: true });
            const form = await createIntakeForm(owner(), { projectId, name: 'Ask', definition: { fields: [] } });
            const request = await sendIntakeRequest(member(), form.id, { title: 'Asked for', answers: {} });
            expect(await status(acceptIntakeRequest(blind('member', 'MEMBER'), request.id, { typeId, goalId: g.id }, request.version))).toBe(403);
            const accepted = await acceptIntakeRequest(member(), request.id, { typeId, goalId: g.id }, request.version);
            expect((await prisma.workItem.findFirstOrThrow({ where: { tenantId: A, title: 'Asked for' } })).goalId).toBe(g.id);
            expect(accepted.status).toBe('ACCEPTED');
        });

        it('asks pm_work_items.edit, and pm_goals.view to name one but not to clear one', async () => {
            const g = await createGoal(member(), { title: 'Needs view' });
            const item = await newItem('no goals.view', { goalId: g.id });
            const noView = blind('member', 'MEMBER');
            expect(await reason(setWorkItemGoal(noView, item.id, { goalId: g.id }))).toBe('PM_GOALS_VIEW_REQUIRED');
            expect(await reason(createWorkItem(noView, { projectId, typeId, title: 'no', goalId: g.id }))).toBe('PM_GOALS_VIEW_REQUIRED');
            expect((await setWorkItemGoal(noView, item.id, { goalId: null })).goalId).toBeNull();
            expect(await reason(setWorkItemGoal(viewer(), item.id, { goalId: null }))).toBe('PM_WORK_ITEMS_EDIT_REQUIRED');
            expect(await status(setWorkItemGoal(as('member', 'MEMBER', A, 'EDITOR', []), item.id, { goalId: null }))).toBe(404);
            expect(await status(setWorkItemGoal(as('ownerB', 'OWNER', B), item.id, { goalId: null }))).toBe(404);
        });
    });

    it("a repeat's copy takes its source's goal; an archived or a deleted one is skipped and named", async () => {
        const live = await createGoal(member(), { title: 'Repeat live' });
        const finished = await createGoal(member(), { title: 'Repeat finished', status: 'COMPLETED' });
        const gone = await createGoal(member(), { title: 'Repeat gone' });
        const rule = { frequency: 'DAILY' as const, interval: 1, weekdays: [], leadDays: 0 };
        const ruleOf: Record<string, string> = {};
        for (const [name, goalId] of [['live', live.id], ['finished', finished.id], ['gone', gone.id]] as const) {
            const src = await newItem(`repeats ${name}`, { dueDate: k(0), goalId });
            ruleOf[name] = (await setWorkItemRecurrence(member(), src.id, rule)).id;
        }
        await setGoalArchived(member(), finished.id, true);
        await deleteGoal(member(), gone.id);
        await runWorkspaceRecurrences(await buildTenantSystemJobContext({ tenantId: A, job: 'pm-work-item-recurrence' }), addDays(cycleToday(), 1));
        const copyOf = async (name: string) => {
            const copy = await prisma.workItem.findFirstOrThrow({ where: { tenantId: A, recurrenceId: ruleOf[name]! }, select: { id: true, goalId: true } });
            const made = await prisma.auditLog.findFirst({ where: { tenantId: A, entityId: copy.id, action: 'WORK_ITEM_CREATED' } });
            return [copy.goalId, (made?.metadataJson as { skipped?: string[] }).skipped ?? []];
        };
        expect(await copyOf('live')).toEqual([live.id, []]);
        expect(await copyOf('finished')).toEqual([null, ['goal:archived']]);
        expect(await copyOf('gone')).toEqual([null, ['goal:deleted']]);
    });

    describe("the list's goalId and initiativeId filters", () => {
        it('match the project path and the direct path over the live subtree, each item once; the timeline holds the same items', async () => {
            const pa = (await createProject(owner(), { teamId, name: 'Filter A', keyPrefix: 'FLA' })).id;
            const pb = (await createProject(owner(), { teamId, name: 'Filter B', keyPrefix: 'FLB' })).id;
            const top = await createGoal(owner(), { title: 'Filter top' });
            const below = await createGoal(owner(), { title: 'Filter below', parentId: top.id });
            const init = await createInitiative(owner(), { name: 'Filter initiative', goalId: below.id });
            await setProjectInitiative(owner(), pa, { initiativeId: init.id });
            const make = async (inProject: string, title: string, goalId?: string) => (await createWorkItem(owner(), { projectId: inProject, typeId, title, dueDate: k(3), ...(goalId ? { goalId } : {}) })).id;
            const viaProject = await make(pa, 'via project');
            const viaBoth = await make(pa, 'via both', top.id);
            const direct = await make(pb, 'direct below', below.id);
            await make(pb, 'outside');
            const list = async (q: { goalId?: string; initiativeId?: string; projectId?: string }) => (await listWorkItems(viewer(), { ...q, limit: 100 })).items.map((i) => i.id).sort();
            expect(await list({ goalId: top.id })).toEqual([viaProject, viaBoth, direct].sort());
            expect(await list({ goalId: below.id })).toEqual([viaProject, viaBoth, direct].sort());
            expect(await list({ initiativeId: init.id })).toEqual([viaProject, viaBoth].sort());
            expect(await list({ goalId: top.id, projectId: pb })).toEqual([direct]);
            expect((await getWorkItemTimeline(viewer(), { goalId: top.id })).rows.filter((r) => !r.context).map((r) => r.id).sort()).toEqual([viaProject, viaBoth, direct].sort());

            await deleteGoal(owner(), below.id);
            // The walk stops at the deleted goal: neither its initiative's projects nor its direct items match the top.
            expect(await list({ goalId: top.id })).toEqual([viaBoth]);
            expect(await reason(listWorkItems(viewer(), { goalId: below.id }))).toBe('GOAL_NOT_FOUND');
            expect(await reason(listWorkItems(viewer(), { goalId: `${top.id},no-such` }))).toBe('GOAL_NOT_FOUND');
            expect(await reason(listWorkItems(viewer(), { initiativeId: init.id }))).toBe('INITIATIVE_NOT_FOUND');
            await restoreGoal(owner(), below.id);
            expect(await list({ goalId: top.id })).toHaveLength(3);
        });

        it('ask pm_goals.view, on the list and on the timeline', async () => {
            const g = await createGoal(owner(), { title: 'Filter key' });
            const noView = blind('viewer', 'VIEWER');
            expect(await reason(listWorkItems(noView, { goalId: g.id }))).toBe('PM_GOALS_VIEW_REQUIRED');
            expect(await reason(listWorkItems(noView, { initiativeId: 'x' }))).toBe('PM_GOALS_VIEW_REQUIRED');
            expect(await reason(getWorkItemTimeline(noView, { goalId: g.id }))).toBe('PM_GOALS_VIEW_REQUIRED');
        });
    });

    it('the view configuration names the live, unarchived goals and initiatives, and none without pm_goals.view', async () => {
        const top = await createGoal(member(), { title: 'Offered goal' });
        const child = await createGoal(member(), { title: 'Offered child', parentId: top.id });
        const archived = await createGoal(member(), { title: 'Archived, not offered', status: 'COMPLETED' });
        await setGoalArchived(member(), archived.id, true);
        const gone = await createGoal(member(), { title: 'Deleted, not offered' });
        await deleteGoal(member(), gone.id);
        await createGoal(as('ownerB', 'OWNER', B), { title: 'Elsewhere, not offered' });
        const initiative = await createInitiative(member(), { name: 'Offered initiative', goalId: child.id });
        const goneInitiative = await createInitiative(member(), { name: 'Deleted initiative' });
        await deleteInitiative(member(), goneInitiative.id);

        const config = await getPmWorkItemViewConfig(viewer());
        const goals = config.goals ?? [];
        const initiatives = config.initiatives ?? [];
        expect(goals.filter((g) => g.title.startsWith('Offered')).sort((a, b) => a.title.localeCompare(b.title))).toEqual([
            { id: child.id, parentId: top.id, title: 'Offered child' },
            { id: top.id, parentId: null, title: 'Offered goal' },
        ]);
        expect(goals.some((g) => g.title.includes('not offered'))).toBe(false);
        expect(initiatives).toContainEqual({ id: initiative.id, goalId: child.id, name: 'Offered initiative' });
        expect(initiatives.some((i) => i.id === goneInitiative.id)).toBe(false);

        const without = await getPmWorkItemViewConfig(blind('member', 'MEMBER'));
        expect([without.goals, without.initiatives]).toEqual([[], []]);
    });

    describe('the ancestry', () => {
        it('reads parents, project, initiative and both goal chains in one statement; never a description', async () => {
            const g1 = await createGoal(owner(), { title: 'Anc 1', description: 'secret why' });
            const g2 = await createGoal(owner(), { title: 'Anc 2', parentId: g1.id });
            const g3 = await createGoal(owner(), { title: 'Anc 3', parentId: g2.id });
            const direct = await createGoal(owner(), { title: 'Anc direct' });
            const init = await createInitiative(owner(), { name: 'Anc initiative', goalId: g3.id });
            const p = (await createProject(owner(), { teamId, name: 'Ancestry', keyPrefix: 'ANC', initiativeId: init.id })).id;
            let leaf = (await createWorkItem(owner(), { projectId: p, typeId, title: 'level 0' })).id;
            const chain = [leaf];
            for (let n = 1; n <= 5; n += 1) {
                leaf = (await createWorkItem(owner(), { projectId: p, typeId, title: `level ${n}`, parentId: leaf, ...(n === 5 ? { goalId: direct.id } : {}) })).id;
                chain.push(leaf);
            }
            const a = await getWorkItemAncestry(viewer(), leaf);
            expect(a.item.id).toBe(leaf);
            expect(a.parents.map((x) => x.id)).toEqual(chain.slice(0, 5));
            expect(a.project).toMatchObject({ id: p, keyPrefix: 'ANC' });
            expect(a.initiative?.id).toBe(init.id);
            expect(a.goals.map((x) => x.id)).toEqual([g1.id, g2.id, g3.id]);
            expect(a.directGoals?.map((x) => x.id)).toEqual([direct.id]);
            expect(a.hiddenLevels).toBe(0);
            expect(JSON.stringify(a)).not.toContain('secret why');
            // Without pm_goals.view the levels are counted, never named.
            const hidden = await getWorkItemAncestry(blind('viewer', 'VIEWER'), leaf);
            expect(hidden).toMatchObject({ initiative: null, goals: [], directGoals: null, hiddenLevels: 5 });
            expect(JSON.stringify(hidden)).not.toContain('Anc ');
            // An archived goal stays in the chain, shown archived; a deleted initiative shows nothing.
            await updateGoal(owner(), g2.id, { status: 'COMPLETED' });
            await setGoalArchived(owner(), g2.id, true);
            expect((await getWorkItemAncestry(viewer(), leaf)).goals.find((x) => x.id === g2.id)?.archived).toBe(true);
            await deleteInitiative(owner(), init.id);
            expect(await getWorkItemAncestry(viewer(), leaf)).toMatchObject({ initiative: null, goals: [] });
            // Missing, another workspace's, and invisible to a guest without the project.
            expect(await status(getWorkItemAncestry(viewer(), 'no-such-item'))).toBe(404);
            expect(await status(getWorkItemAncestry(as('ownerB', 'OWNER', B), leaf))).toBe(404);
            expect([403, 404]).toContain(await status(getWorkItemAncestry(guest(), leaf)));
        });

        it('matches a naive walk over random trees', async () => {
            let seed = 7;
            const rnd = (n: number) => {
                seed = (seed * 48271) % 2147483647;
                return seed % n;
            };
            const goals: Array<{ id: string; parentId: string | null; depth: number }> = [];
            for (let n = 0; n < 9; n += 1) {
                const candidates = goals.filter((g) => g.depth < 3);
                const parent = n > 0 && rnd(3) > 0 && candidates.length ? candidates[rnd(candidates.length)]! : null;
                const g = await createGoal(owner(), { title: `Rand ${n}`, parentId: parent?.id ?? null });
                goals.push({ id: g.id, parentId: parent?.id ?? null, depth: (parent?.depth ?? 0) + 1 });
            }
            const up = (id: string | null): string[] => {
                const out: string[] = [];
                for (let cur = id; cur; cur = goals.find((g) => g.id === cur)?.parentId ?? null) out.unshift(cur);
                return out;
            };
            for (let n = 0; n < 6; n += 1) {
                const g = goals[rnd(goals.length)]!;
                const d = goals[rnd(goals.length)]!;
                const init = await createInitiative(owner(), { name: `Rand init ${n}`, goalId: g.id });
                const p = (await createProject(owner(), { teamId, name: `Rand ${n}`, keyPrefix: `RND${String.fromCharCode(65 + n)}`, initiativeId: init.id })).id;
                const item = await createWorkItem(owner(), { projectId: p, typeId, title: `rand ${n}`, goalId: d.id });
                const a = await getWorkItemAncestry(owner(), item.id);
                expect(a.goals.map((x) => x.id)).toEqual(up(g.id));
                expect(a.directGoals?.map((x) => x.id)).toEqual(up(d.id));
            }
        });
    });

    it('the audit chain verifies', async () => {
        expect((await verifyAuditChain(A)).valid).toBe(true);
    });
});
