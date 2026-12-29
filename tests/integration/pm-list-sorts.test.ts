/**
 * The PM work-item list's sorts and field filters (Islestone module A5b),
 * against a real database:
 *
 *   - `priorityRank`, written only by its trigger, follows the priority on
 *     every insert and update, and a hand-written rank is overwritten;
 *   - every named sort, in both directions, pages through the whole list
 *     with no row skipped or repeated, nulls last;
 *   - a custom field's sort puts the values in order, then the items with no
 *     value, across pages, and refuses a field that cannot be sorted;
 *   - `cf.<fieldId>` conditions filter by a field, a text as it was typed;
 *     an unknown field and an operator the type does not take are refused,
 *     and a one-project list's row carries its values (a list across
 *     projects reads none).
 *
 * Islestone's `tests/integration/list-sorts.test.ts` and its 2.4 cases,
 * same licensor, on the module's tables, keys and contexts.
 */
import { PrismaClient, type Role } from '@prisma/client';
import { randomUUID } from 'crypto';

import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { DB_AVAILABLE } from './db-helper';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { hashForLookup } from '@/lib/security/encryption';
import { createTeam } from '@/app-layer/usecases/pm/team';
import { createProject } from '@/app-layer/usecases/pm/project';
import { listWorkItemTypes } from '@/app-layer/usecases/pm/work-item-type';
import { createWorkItem, listWorkItems, updateWorkItem, type ListWorkItemsQuery } from '@/app-layer/usecases/pm/work-item';
import { createCustomField, setWorkItemCustomFieldValue } from '@/app-layer/usecases/pm/custom-field';
import { LIST_SORTS, type ListSort } from '@/lib/pm/work-items/list-sorts';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const A = `pm-ls-a-${SUITE}`;
const ORG = `pm-ls-org-${SUITE}`;
let ownerId = '';
let orgId = '';
const savedFlag = process.env.MODULE_PREVIEW_PM_TENANTS;

function owner() {
    const moduleRoles = { PM: 'OWNER' };
    const role: Role = 'OWNER';
    return makeRequestContext(role, {
        tenantId: A,
        tenantSlug: A,
        userId: ownerId,
        heldModules: ['PM'],
        moduleRoles,
        appPermissions: withModuleRoles(getPermissionsForRole(role), moduleRoles as never),
    });
}

const reason = (p: Promise<unknown>) =>
    p.then(
        () => 'listed',
        (e: { details?: { reason?: string }; status?: number; message: string }) => e.details?.reason ?? `${e.status}: ${e.message}`,
    );

/** Every page of the list under `query`, by `limit`, as item ids in order. */
async function allPages(query: ListWorkItemsQuery, limit = 2): Promise<string[]> {
    const ids: string[] = [];
    let cursor: string | undefined;
    for (let guard = 0; guard < 50; guard++) {
        const page = await listWorkItems(owner(), { ...query, limit, cursor });
        ids.push(...page.items.map((i) => i.id));
        if (!page.pageInfo.hasNextPage) return ids;
        cursor = page.pageInfo.nextCursor;
    }
    throw new Error('the list did not end');
}

describeFn('the PM list sorts and field filters', () => {
    let projectId = '';
    let typeId = '';
    /** The items, by title, with what each sort reads. */
    const items: Array<{ id: string; title: string; priority: string; dueDate: string | null; number: number; createdAt: Date }> = [];

    beforeAll(async () => {
        process.env.MODULE_PREVIEW_PM_TENANTS = A;
        orgId = (await prisma.organization.create({ data: { name: ORG, slug: ORG } })).id;
        await prisma.tenant.create({ data: { id: A, name: A, slug: A, organizationId: orgId } });
        await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
        const email = `pm-ls-owner-${SUITE}@example.com`;
        ownerId = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email) } })).id;
        await prisma.tenantMembership.create({ data: { tenantId: A, userId: ownerId, role: 'OWNER' } });
        const team = await createTeam(owner(), { name: 'Core' });
        typeId = (await listWorkItemTypes(owner()))[0]!.id;
        projectId = (await createProject(owner(), { teamId: team.id, name: 'Website', keyPrefix: 'WEB' })).id;
        const plan = [
            { title: 'a', priority: 'LOW', dueDate: '2026-12-10' },
            { title: 'b', priority: 'URGENT', dueDate: null },
            { title: 'c', priority: 'NONE', dueDate: '2026-12-01' },
            { title: 'd', priority: 'HIGH', dueDate: '2026-12-10' },
            { title: 'e', priority: 'MEDIUM', dueDate: null },
            { title: 'f', priority: 'URGENT', dueDate: '2026-11-20' },
        ] as const;
        for (const p of plan) {
            const item = await createWorkItem(owner(), { projectId, typeId, title: p.title, priority: p.priority, dueDate: p.dueDate });
            items.push({ id: item.id, title: p.title, priority: p.priority, dueDate: p.dueDate, number: item.number, createdAt: new Date(item.createdAt) });
        }
    });

    afterAll(async () => {
        if (savedFlag === undefined) delete process.env.MODULE_PREVIEW_PM_TENANTS;
        else process.env.MODULE_PREVIEW_PM_TENANTS = savedFlag;
        await deleteAuditRowsForTenants(prisma, [A]);
        await prisma.tenant.updateMany({ where: { id: A }, data: { deletedAt: new Date() } });
        await prisma.customFieldValue.deleteMany({ where: { tenantId: A } });
        // The bells the writes above rang (A12b).
        await prisma.notification.deleteMany({ where: { tenantId: A } });
        await prisma.notificationOutbox.deleteMany({ where: { tenantId: A } });
        await prisma.tenantMembership.deleteMany({ where: { tenantId: A } });
        await prisma.tenant.deleteMany({ where: { id: A } });
        await deleteOrgAuditRowsForOrganizations(prisma, [orgId]);
        await prisma.organization.deleteMany({ where: { id: orgId } });
        await deleteAuditRowsForUsers(prisma, [ownerId]);
        await prisma.user.deleteMany({ where: { id: ownerId } });
        await prisma.$disconnect();
    });

    const byTitle = (ids: string[]) => ids.map((id) => items.find((i) => i.id === id)?.title);

    it('writes the priority rank by trigger, overwriting a hand-written one', async () => {
        const rank = async (id: string) => (await prisma.workItem.findUniqueOrThrow({ where: { id }, select: { priorityRank: true } })).priorityRank;
        const ranks = Object.fromEntries(await Promise.all(items.map(async (i) => [i.title, await rank(i.id)])));
        expect(ranks).toEqual({ a: 4, b: 1, c: 5, d: 2, e: 3, f: 1 });
        await prisma.workItem.update({ where: { id: items[0]!.id }, data: { priorityRank: 1 } });
        expect(await rank(items[0]!.id)).toBe(4);
        await prisma.workItem.update({ where: { id: items[0]!.id }, data: { priority: 'HIGH' } });
        expect(await rank(items[0]!.id)).toBe(2);
        await prisma.workItem.update({ where: { id: items[0]!.id }, data: { priority: 'LOW' } });
    });

    it('pages every named sort in both directions with no row skipped or repeated', async () => {
        for (const order of LIST_SORTS) {
            for (const dir of ['asc', 'desc'] as const) {
                const paged = await allPages({ projectId, order, dir });
                const whole = (await listWorkItems(owner(), { projectId, order, dir, limit: 100 })).items.map((i) => i.id);
                expect({ order, dir, paged }).toEqual({ order, dir, paged: whole });
                expect({ order, dir, n: new Set(paged).size }).toEqual({ order, dir, n: items.length });
            }
        }
    });

    it('orders by priority urgent first, by due date nulls last, and by key', async () => {
        const order = async (o: ListSort, dir?: 'asc' | 'desc') => byTitle(await allPages({ projectId, order: o, dir }));
        const pri = await order('priority');
        expect(pri.slice(0, 2).sort()).toEqual(['b', 'f']);
        expect(pri.slice(2)).toEqual(['d', 'e', 'a', 'c']);
        const due = await order('due');
        expect(due.slice(0, 2)).toEqual(['f', 'c']);
        expect(due.slice(2, 4).sort()).toEqual(['a', 'd']);
        expect(due.slice(4).sort()).toEqual(['b', 'e']);
        // Nulls stay last when the dates read newest first.
        const dueDesc = await order('due', 'desc');
        expect(dueDesc.slice(4).sort()).toEqual(['b', 'e']);
        expect(dueDesc.slice(2, 4)).toEqual(['c', 'f']);
        expect(await order('key')).toEqual(['a', 'b', 'c', 'd', 'e', 'f']);
        expect(await order('key', 'desc')).toEqual(['f', 'e', 'd', 'c', 'b', 'a']);
    });

    it('sorts by a field: values in order, then the items with none, across pages', async () => {
        const points = await createCustomField(owner(), projectId, { name: 'Points', type: 'NUMBER' });
        const stage = await createCustomField(owner(), projectId, { name: 'Stage', type: 'SELECT', options: [{ name: 'Build' }, { name: 'Ship' }] });
        const [build, ship] = stage.options.map((o) => o.id);
        const set: Record<string, [string, string | null]> = { a: ['5', ship!], b: ['1', build!], c: ['3', null], d: ['13', ship!] };
        for (const [title, [n, opt]] of Object.entries(set)) {
            const id = items.find((i) => i.title === title)!.id;
            await setWorkItemCustomFieldValue(owner(), id, points.id, n);
            if (opt) await setWorkItemCustomFieldValue(owner(), id, stage.id, opt);
        }
        // Numbers in numeric order (1, 3, 5, 13), empty values last both ways.
        const asc = byTitle(await allPages({ projectId, order: `cf:${points.id}` }));
        expect(asc.slice(0, 4)).toEqual(['b', 'c', 'a', 'd']);
        expect(asc.slice(4).sort()).toEqual(['e', 'f']);
        const desc = byTitle(await allPages({ projectId, order: `cf:${points.id}`, dir: 'desc' }));
        expect(desc.slice(0, 4)).toEqual(['d', 'a', 'c', 'b']);
        expect(desc.slice(4).sort()).toEqual(['e', 'f']);
        // A select sorts by its option's order.
        const byStage = byTitle(await allPages({ projectId, order: `cf:${stage.id}` }));
        expect(byStage[0]).toBe('b');
        expect(byStage.slice(1, 3).sort()).toEqual(['a', 'd']);
        expect(byStage.slice(3).sort()).toEqual(['c', 'e', 'f']);
        // A one-project list's row carries its values; a list across projects reads none.
        const a = items.find((i) => i.title === 'a')!.id;
        const row = (await listWorkItems(owner(), { projectId, ids: a })).items[0]!;
        expect(row.customFields).toEqual({ [points.id]: 5, [stage.id]: ship });
        const wide = (await listWorkItems(owner(), { ids: a })).items[0]!;
        expect(wide.id).toBe(a);
        expect('customFields' in wide).toBe(false);
    });

    it('filters by a field, and refuses an unknown field, a wrong operator and an unsortable field', async () => {
        const reviewer = await createCustomField(owner(), projectId, { name: 'Reviewer', type: 'PERSON' });
        const checked = await createCustomField(owner(), projectId, { name: 'Shipped', type: 'CHECKBOX' });
        const a = items.find((i) => i.title === 'a')!.id;
        await setWorkItemCustomFieldValue(owner(), a, reviewer.id, ownerId);
        await setWorkItemCustomFieldValue(owner(), a, checked.id, true);
        const titles = async (customFields: Record<string, string>) => byTitle(await allPages({ projectId, order: 'key', customFields }, 100));
        expect(await titles({ [reviewer.id]: `any:${ownerId}` })).toEqual(['a']);
        expect(await titles({ [reviewer.id]: 'empty' })).toEqual(['b', 'c', 'd', 'e', 'f']);
        expect(await titles({ [checked.id]: 'is:true' })).toEqual(['a']);
        expect(await titles({ [checked.id]: 'is:false' })).toEqual(['b', 'c', 'd', 'e', 'f']);
        expect(await reason(listWorkItems(owner(), { projectId, customFields: { nope: 'set' } }))).toBe('UNKNOWN_FIELD');
        expect(await reason(listWorkItems(owner(), { projectId, customFields: { [checked.id]: 'contains:x' } }))).toMatch(/^400/);
        expect(await reason(listWorkItems(owner(), { projectId, order: `cf:${reviewer.id}` }))).toBe('FIELD_NOT_SORTABLE');
        expect(await reason(listWorkItems(owner(), { projectId, order: 'title' }))).toMatch(/^400/);
    });

    it('"contains" finds a percent sign, an underscore and a backslash as they were typed', async () => {
        const note = await createCustomField(owner(), projectId, { name: 'Note', type: 'TEXT' });
        const link = await createCustomField(owner(), projectId, { name: 'Link', type: 'URL' });
        const notes: Record<string, string> = { a: 'Paint 100% done', b: 'Paint 1000 done', c: 'plan a_b', d: 'plan axb', e: 'C:\\temp', f: 'C:temp' };
        for (const [title, text] of Object.entries(notes)) await setWorkItemCustomFieldValue(owner(), items.find((i) => i.title === title)!.id, note.id, text);
        for (const [title, url] of [['a', 'https://example.com/a_b'], ['b', 'https://example.com/a-b'], ['c', 'https://example.com/x%20y'], ['d', 'https://example.com/x/20y']] as const) {
            await setWorkItemCustomFieldValue(owner(), items.find((i) => i.title === title)!.id, link.id, url);
        }
        const found = async (fieldId: string, text: string) => byTitle(await allPages({ projectId, order: 'key', customFields: { [fieldId]: `contains:${text}` } }, 100));
        expect({
            percent: await found(note.id, '100% DONE'),
            underscore: await found(note.id, 'A_B'),
            backslash: await found(note.id, 'c:\\temp'),
            onlyPercent: await found(note.id, '%'),
            plain: await found(note.id, 'paint'),
            link: await found(link.id, 'a_b'),
            encoded: await found(link.id, 'x%20'),
        }).toEqual({ percent: ['a'], underscore: ['c'], backslash: ['e'], onlyPercent: ['a'], plain: ['a', 'b'], link: ['a'], encoded: ['c'] });
    });

    it('keeps the priority rank on an update through the usecase', async () => {
        const e = items.find((i) => i.title === 'e')!;
        const read = await updateWorkItem(owner(), e.id, { priority: 'URGENT' });
        expect(read.version).toBeGreaterThan(1);
        expect((await prisma.workItem.findUniqueOrThrow({ where: { id: e.id }, select: { priorityRank: true } })).priorityRank).toBe(1);
    });
});
