/**
 * A workspace's first steps on My Work, its sample project and the time to its
 * first work item (Islestone module 8.2), against a real database, as `app_user`:
 *
 *   - the table and the column: row-level security, the grants, the cascade with
 *     the membership, and the trigger that keeps a sample a sample;
 *   - the steps: only those a person may take, each done once the thing exists,
 *     gone for good when all are done or the person closes them, and then not
 *     asked about again;
 *   - the sample project in both languages: all of its parts, nobody told of it,
 *     no date that is over, one at a time, deleted as any project is, its team
 *     with it;
 *   - the first item: counted once in a workspace's life, never for the sample.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { PrismaClient, type Role } from '@prisma/client';
import { randomUUID } from 'crypto';

jest.mock('@/app-layer/jobs/queue', () => ({ enqueue: async () => ({ id: 'job' }) }));
const mockFirstItem = jest.fn();
jest.mock('@/lib/observability/business-metrics', () => ({
    ...jest.requireActual('@/lib/observability/business-metrics'),
    recordPmFirstItem: (attrs: unknown) => mockFirstItem(attrs),
}));

import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { DB_AVAILABLE } from './db-helper';
import { buildTenantSystemJobContext } from '@/app-layer/context-system';
import { FirstStepsRepository } from '@/app-layer/repositories/pm/FirstStepsRepository';
import { noteFirstItemOf } from '@/app-layer/usecases/pm/first-item';
import { closeFirstSteps, readFirstSteps } from '@/app-layer/usecases/pm/first-steps';
import { setTypeField } from '@/app-layer/usecases/pm/field-set';
import { processImportDryRun, processImportWrite } from '@/app-layer/usecases/pm/import-run';
import { getPage } from '@/app-layer/usecases/pm/page';
import { createProject, deleteProject, listProjects } from '@/app-layer/usecases/pm/project';
import { createSampleProject } from '@/app-layer/usecases/pm/sample-project';
import { createSavedView, deleteSavedView } from '@/app-layer/usecases/pm/saved-view';
import { createTeam } from '@/app-layer/usecases/pm/team';
import { addTimeEntry } from '@/app-layer/usecases/pm/time-entry';
import { createCsvImport, getWorkImport, requestDryRun, setImportMapping, startImport } from '@/app-layer/usecases/pm/work-import';
import { createWorkItem } from '@/app-layer/usecases/pm/work-item';
import { purgeWorkspaceWorkItems, WORK_ITEM_PURGE_DAYS } from '@/app-layer/usecases/pm/work-item-purge';
import { listWorkItemTypes } from '@/app-layer/usecases/pm/work-item-type';
import { getPmWorkItemViewConfig } from '@/app-layer/usecases/pm/work-item-views';
import type { RequestContext } from '@/app-layer/types';
import { verifyAuditChain } from '@/lib/audit';
import { runInTenantContext } from '@/lib/db-context';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { AUTOMATION_EVENT_NAMES, isRuleScopedAutomationEvent } from '@/lib/pm/automation/events';
import { runInPmContext } from '@/lib/pm/db-context';
import { SAMPLE_ITEMS, SAMPLE_LANGUAGES } from '@/lib/pm/sample/plan';
import { sampleTexts } from '@/lib/pm/sample/texts';
import { encryptField, hashForLookup } from '@/lib/security/encryption';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);

const SUITE = randomUUID().slice(0, 8);
const saved = { preview: process.env.MODULE_PREVIEW_PM_TENANTS, imports: process.env.PM_IMPORTS, staging: process.env.PM_FILE_UPLOAD_STAGING_PATH };
const restore = (name: string, value: string | undefined) => (value === undefined ? delete process.env[name] : (process.env[name] = value));
const tenants: string[] = [];
const organizations: string[] = [];
const people: string[] = [];

/** A workspace that has just been handed the module: its Owner, and nothing else in it. */
class Workspace {
    readonly id: string;
    readonly users: Record<string, string> = {};
    constructor(name: string) {
        this.id = `pm-first-${name}-${SUITE}`;
    }
    async open(): Promise<this> {
        const org = await prisma.organization.create({ data: { name: `${this.id}-org`, slug: `${this.id}-org` } });
        organizations.push(org.id);
        await prisma.tenant.create({ data: { id: this.id, name: this.id, slug: this.id, organizationId: org.id } });
        tenants.push(this.id);
        process.env.MODULE_PREVIEW_PM_TENANTS = tenants.join(',');
        await prisma.organizationModuleGrant.create({ data: { organizationId: org.id, module: 'PM' } });
        await this.join('owner', 'OWNER');
        return this;
    }
    async join(key: string, role: Role): Promise<void> {
        const email = `${key}-${this.id}@example.com`;
        this.users[key] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: key } })).id;
        people.push(this.users[key]!);
        await prisma.tenantMembership.create({ data: { tenantId: this.id, userId: this.users[key]!, role } });
    }
    as(key = 'owner', pmRole = 'OWNER', role: Role = 'OWNER', held: string[] = ['PM']): RequestContext {
        const moduleRoles = { PM: pmRole };
        return makeRequestContext(role, {
            tenantId: this.id,
            tenantSlug: this.id,
            userId: this.users[key],
            heldModules: held as never,
            moduleRoles,
            appPermissions: withModuleRoles(getPermissionsForRole(role), moduleRoles as never),
        });
    }
    /** A real project with a team of its own, and the workspace's first type. */
    async project(name = 'Website', keyPrefix = 'WEB') {
        const teamId = (await createTeam(this.as(), { name: `${name} team` })).id;
        const id = (await createProject(this.as(), { teamId, name, keyPrefix })).id;
        return { id, teamId, typeId: (await listWorkItemTypes(this.as()))[0]!.id };
    }
    purge(days = WORK_ITEM_PURGE_DAYS + 1) {
        return buildTenantSystemJobContext({ tenantId: this.id, job: 'pm-work-item-purge' }).then((sys) => purgeWorkspaceWorkItems(sys, new Date(Date.now() + days * 86_400_000)));
    }
}

const VIEW = { name: 'Mine', layout: 'LIST', config: { filters: {}, sort: 'manual', laneBy: 'none' } } as const;
const refusal = (status: number, reason: string) => ({ status, details: expect.objectContaining({ reason }) });

describeFn('a workspace’s first steps', () => {
    const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-first-'));

    beforeAll(() => {
        process.env.PM_IMPORTS = '1';
        process.env.PM_FILE_UPLOAD_STAGING_PATH = staging;
    });
    beforeEach(() => mockFirstItem.mockClear());
    afterEach(() => jest.restoreAllMocks());
    afterAll(async () => {
        restore('MODULE_PREVIEW_PM_TENANTS', saved.preview);
        restore('PM_IMPORTS', saved.imports);
        restore('PM_FILE_UPLOAD_STAGING_PATH', saved.staging);
        fs.rmSync(staging, { recursive: true, force: true });
        const all = { in: tenants };
        await deleteAuditRowsForTenants(prisma, tenants);
        await prisma.tenant.updateMany({ where: { id: all }, data: { deletedAt: new Date() } });
        await prisma.workItem.updateMany({ where: { tenantId: all }, data: { assigneeId: null, cycleId: null, milestoneId: null } });
        await prisma.notification.deleteMany({ where: { tenantId: all } });
        await prisma.tenantMembership.deleteMany({ where: { tenantId: all } });
        await prisma.tenant.deleteMany({ where: { id: all } });
        await deleteOrgAuditRowsForOrganizations(prisma, organizations);
        await prisma.organization.deleteMany({ where: { id: { in: organizations } } });
        await deleteAuditRowsForUsers(prisma, people);
        await prisma.user.deleteMany({ where: { id: { in: people } } });
        await prisma.$disconnect();
    });

    /** A CSV of `titles` into a new project, from upload to its end. */
    async function importCsv(w: Workspace, titles: string[], into: { teamId: string; typeId: string }): Promise<void> {
        const owner = w.as();
        const bytes = new TextEncoder().encode(`Title\n${titles.join('\n')}\n`);
        async function* body() {
            yield bytes;
        }
        const made = await createCsvImport(owner, body(), { fileName: 'work.csv', declaredBytes: bytes.length, previousImportId: null });
        const mapped = await setImportMapping(
            owner,
            made.id,
            { version: 1, target: { kind: 'new', teamId: into.teamId, name: 'Imported', keyPrefix: 'IMP' }, columns: [{ target: 'title' }], statuses: {}, types: {}, defaultTypeId: into.typeId, priorities: {}, defaults: {} },
            made.version,
        );
        await requestDryRun(owner, mapped.id, mapped.version);
        await processImportDryRun({ tenantId: w.id, importId: made.id });
        const checked = await getWorkImport(owner, made.id);
        await startImport(owner, checked.id, checked.version);
        for (let n = 0; n < 20; n += 1) {
            const row = await prisma.workImport.findUniqueOrThrow({ where: { id: made.id }, select: { status: true, cursorJson: true } });
            if (row.status !== 'IMPORTING') break;
            const cursor = row.cursorJson as { phase?: string; ordinal?: number } | null;
            await processImportWrite({ tenantId: w.id, importId: made.id, ordinal: cursor?.phase === 'items' ? (cursor.ordinal ?? 0) : -1 });
        }
        expect((await getWorkImport(owner, made.id)).status).toBe('COMPLETED');
    }

    describe('the table and the column', () => {
        let w: Workspace;
        let other: Workspace;
        beforeAll(async () => {
            w = await new Workspace('table').open();
            other = await new Workspace('beside').open();
        });

        it('row-level security is forced, with the canonical policies and the RESTRICTIVE module policy; a row is written once', async () => {
            const rows = await prisma.$queryRaw<Array<{ policyname: string; permissive: string }>>`
                SELECT policyname, permissive FROM pg_policies WHERE schemaname = 'pm' AND tablename = 'FirstStepsEnd'`;
            expect(rows.map((r) => r.policyname).sort()).toEqual(['module_visibility', 'superuser_bypass', 'tenant_isolation', 'tenant_isolation_insert']);
            expect(rows.find((r) => r.policyname === 'module_visibility')?.permissive).toBe('RESTRICTIVE');
            const [rls] = await prisma.$queryRaw<Array<{ relrowsecurity: boolean; relforcerowsecurity: boolean }>>`
                SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid = 'pm."FirstStepsEnd"'::regclass`;
            expect(rls).toEqual({ relrowsecurity: true, relforcerowsecurity: true });
            const grants = await prisma.$queryRaw<Array<{ privilege_type: string }>>`
                SELECT privilege_type FROM information_schema.role_table_grants WHERE table_schema = 'pm' AND grantee = 'app_user' AND table_name = 'FirstStepsEnd'`;
            expect(grants.map((g) => g.privilege_type).sort()).toEqual(['INSERT', 'SELECT']);
        });

        it('another workspace reads and plants nothing here; without PM nobody reads it; it goes with the membership', async () => {
            await w.join('leaver', 'EDITOR');
            await closeFirstSteps(w.as('leaver', 'MEMBER', 'EDITOR'));
            const theirs = other.as();
            expect(await runInTenantContext(theirs, (db) => db.firstStepsEnd.count({ where: { tenantId: w.id } }))).toBe(0);
            await expect(runInTenantContext(theirs, (db) => db.firstStepsEnd.create({ data: { tenantId: w.id, userId: w.users.owner! } }))).rejects.toThrow();
            expect(await runInTenantContext(w.as(), (db) => db.firstStepsEnd.count({}))).toBe(1);
            expect(await runInTenantContext(w.as('owner', 'OWNER', 'OWNER', []), (db) => db.firstStepsEnd.count({}))).toBe(0);
            await prisma.tenantMembership.deleteMany({ where: { tenantId: w.id, userId: w.users.leaver } });
            expect(await prisma.firstStepsEnd.count({ where: { tenantId: w.id } })).toBe(0);
        });

        it('a project is a sample from its making on, or never', async () => {
            const { id } = await w.project();
            await expect(prisma.project.update({ where: { id }, data: { isSample: true } })).rejects.toThrow(/made as a sample or not at all/);
            await expect(prisma.project.update({ where: { id }, data: { isSample: false, name: 'Website 2' } })).resolves.toMatchObject({ isSample: false, name: 'Website 2' });
        });
    });

    describe('the steps', () => {
        const ids = (data: Awaited<ReturnType<typeof readFirstSteps>>) => data?.steps.map((s) => s.id) ?? null;
        const done = (data: Awaited<ReturnType<typeof readFirstSteps>>) => data?.steps.filter((s) => s.done).map((s) => s.id) ?? null;

        it('are those a person may take: all for an Owner, a Member’s own, none for a Viewer or a Guest', async () => {
            const w = await new Workspace('who').open();
            for (const [key, role] of [['admin', 'ADMIN'], ['member', 'EDITOR'], ['viewer', 'READER'], ['guest', 'READER']] as const) await w.join(key, role);
            expect(ids(await readFirstSteps(w.as()))).toEqual(['project', 'item', 'people', 'import', 'view']);
            expect(await readFirstSteps(w.as('admin', 'ADMIN', 'ADMIN'))).toMatchObject({ offerSample: true, sampleKeyPrefix: null });
            const member = await readFirstSteps(w.as('member', 'MEMBER', 'EDITOR'));
            expect(ids(member)).toEqual(['project', 'item', 'view']);
            expect(member!.offerSample).toBe(false);
            expect(await readFirstSteps(w.as('viewer', 'VIEWER', 'READER'))).toBeNull();
            expect(await readFirstSteps(w.as('guest', 'GUEST', 'READER'))).toBeNull();
            // Where the deployment has no imports, nobody is sent to them.
            process.env.PM_IMPORTS = '0';
            try {
                expect(ids(await readFirstSteps(w.as()))).toEqual(['project', 'item', 'people', 'view']);
            } finally {
                process.env.PM_IMPORTS = '1';
            }
        });

        it('are each done once the thing exists, whoever made it, and gone for good when all are', async () => {
            const w = await new Workspace('done').open();
            const owner = w.as();
            expect(done(await readFirstSteps(owner))).toEqual([]);

            // The sample is nobody's first project, and its items nobody's first work.
            const sample = await createSampleProject(owner, 'en');
            expect(await readFirstSteps(owner)).toMatchObject({ sampleKeyPrefix: sample.keyPrefix });
            expect(done(await readFirstSteps(owner))).toEqual([]);

            const project = await w.project();
            expect(done(await readFirstSteps(owner))).toEqual(['project']);
            await createWorkItem(owner, { projectId: project.id, typeId: project.typeId, title: 'The first' });
            expect(done(await readFirstSteps(owner))).toEqual(['project', 'item']);
            await w.join('member', 'EDITOR');
            const member = w.as('member', 'MEMBER', 'EDITOR');
            expect(done(await readFirstSteps(owner))).toEqual(['project', 'item', 'people']);
            await importCsv(w, ['One', 'Two'], project);
            expect(done(await readFirstSteps(owner))).toEqual(['project', 'item', 'people', 'import']);
            // Somebody else's own view is not seen, so it does not count; one they share does.
            await createSavedView(member, { ...VIEW, config: { ...VIEW.config }, visibility: 'PERSONAL' });
            expect(done(await readFirstSteps(owner))).toEqual(['project', 'item', 'people', 'import']);
            expect(await prisma.firstStepsEnd.count({ where: { tenantId: w.id } })).toBe(0);
            const shared = await createSavedView(member, { ...VIEW, config: { ...VIEW.config }, visibility: 'SHARED' });
            expect(await readFirstSteps(owner)).toBeNull();
            expect(await prisma.firstStepsEnd.findMany({ where: { tenantId: w.id }, select: { userId: true } })).toEqual([{ userId: w.users.owner }]);

            // For good: a step undone brings nothing back, and nothing about the workspace is asked.
            await deleteSavedView(member, shared.id);
            const standing = jest.spyOn(FirstStepsRepository, 'standing');
            expect(await readFirstSteps(owner)).toBeNull();
            expect(standing).not.toHaveBeenCalled();
        });

        it('do not count what is deleted', async () => {
            const w = await new Workspace('deleted').open();
            const project = await w.project();
            await deleteProject(w.as(), project.id);
            expect(done(await readFirstSteps(w.as()))).toEqual([]);
        });

        it('are closed by one person for themselves, twice without harm, and by nobody outside the module', async () => {
            const w = await new Workspace('close').open();
            await w.join('member', 'EDITOR');
            const member = w.as('member', 'MEMBER', 'EDITOR');
            await closeFirstSteps(w.as());
            await closeFirstSteps(w.as());
            expect(await readFirstSteps(w.as())).toBeNull();
            expect(ids(await readFirstSteps(member))).toEqual(['project', 'item', 'view']);
            await prisma.tenantModuleOptOut.create({ data: { tenantId: w.id, module: 'PM' } });
            await expect(closeFirstSteps(w.as('member', 'MEMBER', 'EDITOR', []))).rejects.toMatchObject({ status: 404 });
            expect(await readFirstSteps(w.as('member', 'MEMBER', 'EDITOR', []))).toBeNull();
        });

        it('are left out when they cannot be read: My Work shows its lists without them', async () => {
            const w = await new Workspace('unread').open();
            jest.spyOn(FirstStepsRepository, 'standing').mockRejectedValue(new Error('no answer'));
            expect(await readFirstSteps(w.as())).toBeNull();
            expect(await prisma.firstStepsEnd.count({ where: { tenantId: w.id } })).toBe(0);
        });
    });

    describe.each(SAMPLE_LANGUAGES)('the sample project in %s', (language) => {
        let w: Workspace;
        let made: Awaited<ReturnType<typeof createSampleProject>>;
        const texts = sampleTexts(language);
        beforeAll(async () => {
            w = await new Workspace(`sample-${language}`).open();
            await w.join('member', 'EDITOR');
            // Rules that listen to everything the making could say: without a listener no event is ever kept.
            const by = { createdByUserId: w.users.owner!, updatedByUserId: w.users.owner! };
            await prisma.pmAutomationRule.createMany({
                data: AUTOMATION_EVENT_NAMES.filter((name) => !isRuleScopedAutomationEvent(name)).map((triggerEvent) => ({ tenantId: w.id, name: `On ${triggerEvent}`, status: 'ENABLED' as const, triggerEvent, actionType: 'NOTIFY' as const, actionConfigJson: encryptField('{}'), ...by })),
            });
            made = await createSampleProject(w.as(), language);
        });

        it('holds what it is there to show: a cycle, a dependency, a milestone, sub-items, a checklist and a page', async () => {
            expect(made).toMatchObject({ name: texts.projectName, keyPrefix: texts.keyPrefix });
            const project = await prisma.project.findUniqueOrThrow({ where: { id: made.id }, include: { team: true } });
            expect(project).toMatchObject({ isSample: true, team: { name: texts.teamName } });
            const items = await prisma.workItem.findMany({ where: { projectId: made.id }, include: { state: true }, orderBy: { number: 'asc' } });
            expect(items).toHaveLength(SAMPLE_ITEMS.length + texts.formSubItems.length);
            const byTitle = new Map(items.map((i) => [i.title, i]));
            const item = (key: keyof typeof texts.items) => byTitle.get(texts.items[key].title)!;
            for (const plan of SAMPLE_ITEMS) expect([plan.key, item(plan.key).state.name, item(plan.key).priority]).toEqual([plan.key, texts.states[plan.state], plan.priority]);
            expect(texts.formSubItems.map((title) => byTitle.get(title)?.parentId)).toEqual(texts.formSubItems.map(() => item('form').id));

            const [cycle] = (await getPmWorkItemViewConfig(w.as())).cycles.filter((c) => c.teamId === project.teamId);
            expect(cycle).toMatchObject({ name: texts.cycleName, status: 'current' });
            expect(items.filter((i) => i.cycleId === cycle!.id).map((i) => i.title)).toEqual([texts.items.pages.title, texts.items.text.title, texts.items.design.title]);
            const milestone = await prisma.milestone.findFirstOrThrow({ where: { projectId: made.id } });
            expect([milestone.name, items.filter((i) => i.milestoneId === milestone.id).length]).toEqual([texts.milestoneName, 3]);

            const blocks = await prisma.workItemRelation.findMany({ where: { tenantId: w.id, type: 'BLOCKS' } });
            const title = new Map(items.map((i) => [i.id, i.title]));
            expect(blocks.map((r) => [title.get(r.fromId), title.get(r.toId)]).sort()).toEqual(
                SAMPLE_ITEMS.flatMap((i) => (i.blockedBy ?? []).map((b) => [texts.items[b].title, texts.items[i.key].title])).sort(),
            );

            const checklist = await prisma.checklist.findFirstOrThrow({ where: { projectId: made.id }, include: { versions: true } });
            expect([checklist.name, checklist.versions.length]).toEqual([texts.checklist.name, 1]);

            // The page, as a Member reads it: its title, its text sealed at rest, and the items it names.
            const page = await prisma.page.findFirstOrThrow({ where: { projectId: made.id } });
            const member = w.as('member', 'MEMBER', 'EDITOR');
            expect((await getPage(member, page.id)).page.title).toBe(texts.page.title);
            const body = await runInTenantContext(member, (db) => db.pageContent.findUniqueOrThrow({ where: { pageId: page.id } }));
            expect(body.plainText).toContain(texts.milestoneName);
            const [raw] = await prisma.$queryRaw<Array<{ text: string }>>`SELECT "plainText" AS "text" FROM "pm"."PageContent" WHERE "pageId" = ${page.id}`;
            expect(raw!.text).toMatch(/^v[12]:/);
            const mentioned = await prisma.pageItemMention.findMany({ where: { pageId: page.id } });
            expect(mentioned.map((m) => title.get(m.workItemId)).sort()).toEqual((['start', 'text', 'design', 'form', 'check', 'live'] as const).map((key) => texts.items[key].title).sort());
        });

        it('has no date that is over, nobody’s name but the asker’s, and no item with a date that is theirs', async () => {
            const today = new Date(new Date().toISOString().slice(0, 10));
            const items = await prisma.workItem.findMany({ where: { projectId: made.id } });
            const dates = items.flatMap((i) => [i.startDate, i.dueDate]).filter((d): d is Date => d !== null);
            expect(dates.length).toBeGreaterThan(5);
            // The workspace's day may already be the one after UTC's.
            expect(dates.filter((d) => d < today)).toEqual([]);
            const named = items.filter((i) => i.assigneeId || i.waitingOnUserId);
            expect(named.map((i) => [i.title, i.assigneeId, i.dueDate])).toEqual([[texts.items.start.title, w.users.owner, null]]);
        });

        it('tells nobody: no bell, no email, no rule and no webhook; and the record of it holds', async () => {
            expect(await prisma.notification.count({ where: { tenantId: w.id } })).toBe(0);
            expect(await prisma.notificationOutbox.count({ where: { tenantId: w.id } })).toBe(0);
            expect(await prisma.automationEvent.count({ where: { tenantId: w.id } })).toBe(0);
            expect((await verifyAuditChain(w.id)).valid).toBe(true);
            const created = await prisma.auditLog.findMany({ where: { tenantId: w.id, action: 'WORK_ITEM_CREATED' }, select: { userId: true } });
            expect(created).toHaveLength(SAMPLE_ITEMS.length + texts.formSubItems.length);
            expect(new Set(created.map((c) => c.userId))).toEqual(new Set([w.users.owner]));
            // What somebody does in it afterwards is ordinary work, and the rules hear it.
            const { typeId } = await prisma.workItem.findFirstOrThrow({ where: { projectId: made.id } });
            await createWorkItem(w.as(), { projectId: made.id, typeId, title: 'Tried out' });
            expect(await prisma.automationEvent.findMany({ where: { tenantId: w.id }, select: { event: true } })).toEqual([{ event: 'WORK_ITEM_CREATED' }]);
        });

        it('is one at a time: a second is refused until the first is deleted, and then takes a free name', async () => {
            await expect(createSampleProject(w.as(), language)).rejects.toMatchObject(refusal(409, 'SAMPLE_PROJECT_EXISTS'));
            await deleteProject(w.as(), made.id);
            expect((await listProjects(w.as())).map((p) => p.id)).toEqual([]);
            const again = await createSampleProject(w.as(), language);
            // The deleted one can still come back, so its key and its team's name are taken.
            expect(again.keyPrefix).toBe(`${texts.keyPrefix}2`);
            expect(await prisma.team.findMany({ where: { tenantId: w.id }, select: { name: true }, orderBy: { name: 'asc' } })).toEqual([{ name: texts.teamName }, { name: `${texts.teamName} 2` }]);
        });

        it('goes whole 30 days after it is deleted, its team with it, and leaves the rest', async () => {
            const real = await w.project();
            await w.purge();
            const left = await prisma.project.findMany({ where: { tenantId: w.id }, select: { keyPrefix: true }, orderBy: { keyPrefix: 'asc' } });
            expect(left.map((p) => p.keyPrefix)).toEqual([`${texts.keyPrefix}2`, 'WEB'].sort());
            expect((await prisma.team.findMany({ where: { tenantId: w.id }, select: { name: true } })).map((t) => t.name).sort()).toEqual([`${texts.teamName} 2`, 'Website team'].sort());
            expect(await prisma.team.count({ where: { id: real.teamId } })).toBe(1);
        });
    });

    describe('the sample project', () => {
        it('is refused to whoever could not delete it, and to a key; nothing is made', async () => {
            const w = await new Workspace('refused').open();
            await w.join('member', 'EDITOR');
            await w.join('viewer', 'READER');
            await expect(createSampleProject(w.as('member', 'MEMBER', 'EDITOR'), 'en')).rejects.toMatchObject({ status: 403 });
            await expect(createSampleProject(w.as('viewer', 'VIEWER', 'READER'), 'en')).rejects.toMatchObject({ status: 403 });
            await expect(createSampleProject({ ...w.as(), apiKeyId: 'key-1' }, 'en')).rejects.toMatchObject(refusal(403, 'NOT_A_PERSON'));
            expect(await prisma.team.count({ where: { tenantId: w.id } })).toBe(0);
        });

        it('two asked for at once make one', async () => {
            const w = await new Workspace('twice').open();
            const both = await Promise.allSettled([createSampleProject(w.as(), 'en'), createSampleProject(w.as(), 'bg')]);
            expect(both.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
            expect(await prisma.project.count({ where: { tenantId: w.id } })).toBe(1);
            expect(await prisma.team.count({ where: { tenantId: w.id } })).toBe(1);
        });

        it('passes over a type that requires a field; where every type does, it is refused whole', async () => {
            const w = await new Workspace('types').open();
            await createTeam(w.as(), { name: 'Core' }); // the default types come with the first team
            const types = await listWorkItemTypes(w.as());
            const feature = types.find((t) => t.name === 'Feature')!;
            await setTypeField(w.as(), feature.id, { field: 'dueDate', requirement: 'REQUIRED' });
            const { id } = await createSampleProject(w.as(), 'en');
            expect(await prisma.workItem.count({ where: { projectId: id, typeId: feature.id } })).toBe(0);
            await deleteProject(w.as(), id);
            for (const type of types) await setTypeField(w.as(), type.id, { field: 'dueDate', requirement: 'REQUIRED' });
            const teams = await prisma.team.count({ where: { tenantId: w.id } });
            await expect(createSampleProject(w.as(), 'en')).rejects.toMatchObject(refusal(409, 'SAMPLE_NEEDS_PLAIN_TYPE'));
            expect(await prisma.team.count({ where: { tenantId: w.id } })).toBe(teams);
        });

        it('keeps its team where somebody put a project of their own into it, and stays a sample when time was recorded in it', async () => {
            const w = await new Workspace('kept').open();
            const { id } = await createSampleProject(w.as(), 'en');
            const { teamId } = await prisma.project.findUniqueOrThrow({ where: { id }, select: { teamId: true } });
            const item = await prisma.workItem.findFirstOrThrow({ where: { projectId: id } });
            await addTimeEntry(w.as(), { workItemId: item.id, workDate: new Date().toISOString().slice(0, 10), minutes: 10 });
            const own = await createProject(w.as(), { teamId: teamId!, name: 'Real', keyPrefix: 'REAL' });
            await deleteProject(w.as(), id);
            await w.purge();
            expect(await prisma.project.findUniqueOrThrow({ where: { id } })).toMatchObject({ isSample: true, purgedAt: expect.any(Date), teamId: null });
            expect(await prisma.project.findUniqueOrThrow({ where: { id: own.id } })).toMatchObject({ teamId, isSample: false });
        });
    });

    describe('the first item', () => {
        it('is counted once in a workspace’s life, with the time and the way and no word of whose', async () => {
            const w = await new Workspace('metric').open();
            await prisma.organizationModuleGrant.updateMany({ where: { organization: { slug: `${w.id}-org` } }, data: { grantedAt: new Date(Date.now() - 3 * 86_400_000) } });
            await prisma.tenant.update({ where: { id: w.id }, data: { createdAt: new Date(Date.now() - 2 * 86_400_000) } });
            // The sample's items are no first work, and do not stand in the way of it.
            await createSampleProject(w.as(), 'en');
            const sample = await prisma.project.findFirstOrThrow({ where: { tenantId: w.id } });
            const one = await w.project();
            await createWorkItem(w.as(), { projectId: sample.id, typeId: one.typeId, title: 'Tried in the sample' });
            expect(mockFirstItem).not.toHaveBeenCalled();

            await createWorkItem(w.as(), { projectId: one.id, typeId: one.typeId, title: 'The first' });
            expect(mockFirstItem.mock.calls).toEqual([[{ way: 'created', timeToFirstItemMs: expect.any(Number) }]]);
            // The module was granted before the workspace was made, so its own two days count.
            const hours = (mockFirstItem.mock.calls[0]![0] as { timeToFirstItemMs: number }).timeToFirstItemMs / 3_600_000;
            expect(hours).toBeGreaterThan(47.9);
            expect(hours).toBeLessThan(49);

            await createWorkItem(w.as(), { projectId: one.id, typeId: one.typeId, title: 'The second' });
            const two = await w.project('Shop', 'SHOP');
            await createWorkItem(w.as(), { projectId: two.id, typeId: two.typeId, title: 'The first of another project' });
            await importCsv(w, ['Later'], two);
            expect(mockFirstItem).toHaveBeenCalledTimes(1);
        });

        it('is not counted when its create is undone, nor where the module is not held by a live grant', async () => {
            const w = await new Workspace('undone').open();
            const { id } = await w.project();
            const note = (after: () => void) =>
                runInPmContext(w.as(), async (db) => {
                    noteFirstItemOf(db, w.as(), id, 'created');
                    after();
                });
            await expect(
                note(() => {
                    throw new Error('undone');
                }),
            ).rejects.toThrow('undone');
            expect(mockFirstItem).not.toHaveBeenCalled();
            await prisma.organizationModuleGrant.updateMany({ where: { organization: { slug: `${w.id}-org` } }, data: { revokedAt: new Date() } });
            await note(() => undefined);
            expect(mockFirstItem).not.toHaveBeenCalled();
            await prisma.organizationModuleGrant.updateMany({ where: { organization: { slug: `${w.id}-org` } }, data: { revokedAt: null } });
            await note(() => undefined);
            expect(mockFirstItem).toHaveBeenCalledTimes(1);
        });

        it('is counted as an import when it came with one', async () => {
            const w = await new Workspace('imported').open();
            const teamId = (await createTeam(w.as(), { name: 'Core' })).id;
            await importCsv(w, ['One', 'Two', 'Three'], { teamId, typeId: (await listWorkItemTypes(w.as()))[0]!.id });
            expect(mockFirstItem.mock.calls).toEqual([[{ way: 'import', timeToFirstItemMs: expect.any(Number) }]]);
        });
    });
});
