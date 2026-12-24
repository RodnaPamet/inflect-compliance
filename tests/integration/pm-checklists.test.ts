/**
 * The PM module's checklists and their versions (Islestone module A33a), against a
 * real database, as `app_user`:
 *
 *   - the four tables are the workspace's own: nothing of one is read, changed or
 *     created from another, and `app_user` deletes no row of them;
 *   - a version is frozen by trigger: its rows refuse every update and a direct
 *     delete, the key rotations' re-wrap of an encrypted column passes, the purge of
 *     a deleted workspace passes, and a version with no section, or a section with
 *     no check, is refused at commit;
 *   - a save writes a new version naming the version it was based on (428 without
 *     `If-Match`, 409 when it moved), keeps the keys it is given, refuses one the
 *     replaced version did not hold, and writes nothing when the content is the same;
 *   - workspace checklists need `pm_admin.manage` beside `pm_checklists.manage`; an
 *     archived checklist and an archived project are read-only;
 *   - a suggested signer is a project checklist's, an active member who reads
 *     checklists and sees the project; a failure item's type must exist;
 *   - project templates carry a project's checklists by value.
 *
 * Islestone's `tests/integration/checklists.test.ts` (4.5a), same licensor; its owner
 * decisions 466 to 480.
 */
import type { PrismaClient } from '@prisma/client';

import type { RequestContext } from '@/app-layer/types';
import { createChecklist, getChecklist, getChecklistVersion, listChecklists, listChecklistVersions, saveChecklistVersion, setChecklistArchived } from '@/app-layer/usecases/pm/checklist';
import { createProject, setProjectArchived } from '@/app-layer/usecases/pm/project';
import { saveProjectAsTemplate } from '@/app-layer/usecases/pm/project-template';
import { createRecipientList } from '@/app-layer/usecases/pm/recipient-list';
import { purgeSoftDeletedTenants } from '@/app-layer/usecases/tenant-purge';
import type { ChecklistContentInput } from '@/lib/pm/checklists/types';
import { runInPmContext } from '@/lib/pm/db-context';

import { prismaTestClient } from '../helpers/db';
import { asChecklistInput, checklistContent, makeChecklistWorld, type ChecklistWorld } from '../helpers/pm-checklist-world';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

describeFn('the PM checklists', () => {
    let w: ChecklistWorld;
    let owner: RequestContext;
    let member: RequestContext;
    let viewer: RequestContext;
    let outsider: RequestContext;
    let tenantId = '';
    let projectId = '';
    let typeId = '';

    beforeAll(async () => {
        w = await makeChecklistWorld(prisma, 'chkl');
        [owner, member, viewer, outsider] = [w.owner(), w.member(), w.viewer(), w.outsider()];
        [tenantId, projectId, typeId] = [w.a, w.projectId, w.typeId];
    });

    afterAll(async () => {
        await w.end();
        await prisma.$disconnect();
    });

    const audits = (entityId: string, action: string) => w.audits(entityId, action);

    describe('creating and reading', () => {
        it('makes version 1 with minted keys and a content hash, sanitised and audited', async () => {
            const saved = await createChecklist(owner, null, checklistContent('  <b>Opening</b>  '));
            expect(saved.versionSaved).toBe(true);
            const c = saved.checklist;
            expect(c).toMatchObject({ projectId: null, name: 'Opening', currentVersionNumber: 1, archived: false });
            expect(c.current.contentHash).toMatch(/^[0-9a-f]{64}$/);
            expect(c.current.sections.map((s) => s.title)).toEqual(['Outside', 'Inside']);
            expect(c.current.sections[0]!.checks.map((k) => k.title)).toEqual(['Gate locked', 'Lights on']);
            const keys = c.current.sections.flatMap((s) => [s.sectionKey, ...s.checks.map((k) => k.checkKey)]);
            expect(new Set(keys).size).toBe(keys.length);
            expect(await audits(c.id, 'CHECKLIST_CREATED')).toBe(1);
            // A viewer reads it; the guidance is stored encrypted.
            expect((await getChecklist(viewer, c.id)).current.sections[0]!.checks[1]!.guidance).toBe('All four floodlights');
            const raw = await prisma.checklistCheck.findFirst({ where: { tenantId, title: 'Lights on' } });
            expect(raw!.guidanceText).toMatch(/^v\d+:/);
        });

        it('keeps one name per scope; the same name is free in a project', async () => {
            await expect(createChecklist(owner, null, checklistContent('Opening'))).rejects.toMatchObject({ status: 409, details: expect.objectContaining({ reason: 'CHECKLIST_NAME_TAKEN' }) });
            await expect(createChecklist(member, projectId, checklistContent('Opening'))).resolves.toMatchObject({ checklist: { projectId, name: 'Opening' } });
        });

        it('refuses an empty checklist, an empty section and a signer on a section without sign-off', async () => {
            await expect(createChecklist(owner, null, { name: 'Nothing', sections: [] })).rejects.toMatchObject({ status: 400, details: expect.objectContaining({ reason: 'CHECKLIST_EMPTY' }) });
            await expect(createChecklist(owner, null, { name: 'Hollow', sections: [{ title: 'A', checks: [{ title: 'x' }] }, { title: 'B', checks: [] }] })).rejects.toMatchObject({ status: 400, details: expect.objectContaining({ reason: 'SECTION_EMPTY' }) });
            await expect(
                createChecklist(owner, projectId, { name: 'Signer', sections: [{ title: 'A', defaultSignerUserId: member.userId, checks: [{ title: 'x' }] }] }),
            ).rejects.toMatchObject({ status: 400, details: expect.objectContaining({ reason: 'SIGNER_WITHOUT_SIGN_OFF' }) });
        });

        it('takes a suggested signer only on a project checklist, and only an eligible member', async () => {
            const section = (who: string) => [{ title: 'A', signOffRequired: true, defaultSignerUserId: who, checks: [{ title: 'x' }] }];
            await expect(createChecklist(owner, null, { name: 'WS signer', sections: section(member.userId) })).rejects.toMatchObject({ status: 400, details: expect.objectContaining({ reason: 'SIGNER_PROJECT_ONLY' }) });
            await expect(createChecklist(owner, projectId, { name: 'Out', sections: section(outsider.userId) })).rejects.toMatchObject({ status: 400, details: expect.objectContaining({ reason: 'SIGNER_NOT_ELIGIBLE' }) });
            const ok = await createChecklist(owner, projectId, { name: 'Signed', sections: section(viewer.userId) });
            expect(ok.checklist.current.sections[0]!.defaultSignerUserId).toBe(viewer.userId);
        });

        it('takes a failure item type the workspace holds, and refuses one it does not', async () => {
            const withType = await createChecklist(owner, null, { name: 'Typed', sections: [{ title: 'A', checks: [{ title: 'x', failNeedsWorkItem: true, workItemTypeId: typeId }] }] });
            expect(withType.checklist.current.sections[0]!.checks[0]).toMatchObject({ failNeedsWorkItem: true, workItemTypeId: typeId });
            await expect(
                createChecklist(owner, null, { name: 'Bad type', sections: [{ title: 'A', checks: [{ title: 'x', workItemTypeId: 'nope' }] }] }),
            ).rejects.toMatchObject({ status: 400, details: expect.objectContaining({ reason: 'CHECKLIST_TYPE_NOT_FOUND' }) });
        });

        it('lists by scope; archived only on request', async () => {
            const all = await listChecklists(viewer);
            expect(all.some((c) => c.projectId === null)).toBe(true);
            expect(all.some((c) => c.projectId === projectId)).toBe(true);
            expect((await listChecklists(viewer, { workspaceOnly: true })).every((c) => c.projectId === null)).toBe(true);
            expect((await listChecklists(viewer, { projectId })).every((c) => c.projectId === projectId)).toBe(true);
        });
    });

    describe('who changes what', () => {
        it('a workspace checklist needs admin.manage: a Member is refused and audited, a Viewer refused', async () => {
            await expect(createChecklist(member, null, checklistContent('Member WS'))).rejects.toMatchObject({ status: 403 });
            expect(await prisma.auditLog.count({ where: { tenantId, userId: member.userId, action: 'AUTHZ_DENIED', entity: 'Checklist' } })).toBeGreaterThan(0);
            await expect(createChecklist(viewer, projectId, checklistContent('Viewer'))).rejects.toMatchObject({ status: 403 });
        });

        it("an archived project's checklists are read-only", async () => {
            const team = { id: w.teamId };
            const p = await createProject(owner, { teamId: team.id, name: 'Shut', keyPrefix: 'SHT' });
            const c = await createChecklist(owner, p.id, checklistContent('Before shut'));
            await setProjectArchived(owner, p.id, true);
            await expect(setChecklistArchived(owner, p.id, c.checklist.id, true)).rejects.toMatchObject({ status: 409, details: expect.objectContaining({ reason: 'PROJECT_ARCHIVED' }) });
            await expect(createChecklist(owner, p.id, checklistContent('After'))).rejects.toMatchObject({ status: 409, details: expect.objectContaining({ reason: 'PROJECT_ARCHIVED' }) });
        });

        it('a checklist named under another scope is not found', async () => {
            const c = await createChecklist(owner, null, checklistContent('Scoped'));
            await expect(setChecklistArchived(owner, projectId, c.checklist.id, true)).rejects.toMatchObject({ status: 404 });
        });
    });

    describe('versions', () => {
        it('a save writes the next version, keeps keys, and the old version stays readable', async () => {
            const first = (await createChecklist(owner, null, checklistContent('Closing'))).checklist;
            await expect(saveChecklistVersion(owner, null, first.id, checklistContent('Closing'), undefined)).rejects.toMatchObject({ status: 428 });
            const outside = first.current.sections[0]!;
            const changed: ChecklistContentInput = {
                name: 'Closing',
                description: 'Before the doors close',
                sections: [
                    { sectionKey: outside.sectionKey, title: 'Outside', checks: [{ checkKey: outside.checks[0]!.checkKey, title: 'Gate locked and chained' }] },
                    { title: 'New', checks: [{ title: 'Bins out' }] },
                ],
            };
            const second = await saveChecklistVersion(owner, null, first.id, changed, 1);
            expect(second.versionSaved).toBe(true);
            expect(second.checklist.currentVersionNumber).toBe(2);
            expect(second.checklist.current.sections[0]!.sectionKey).toBe(outside.sectionKey);
            expect(second.checklist.current.sections[0]!.checks[0]!.checkKey).toBe(outside.checks[0]!.checkKey);
            expect(second.checklist.current.contentHash).not.toBe(first.current.contentHash);
            expect((await getChecklistVersion(viewer, first.id, 1)).sections[0]!.checks.map((k) => k.title)).toEqual(['Gate locked', 'Lights on']);
            expect((await listChecklistVersions(viewer, first.id)).map((v) => v.number)).toEqual([2, 1]);
            expect(await audits(first.id, 'CHECKLIST_VERSION_SAVED')).toBe(1);
            // The version moved: a save based on 1 is a conflict.
            await expect(saveChecklistVersion(owner, null, first.id, checklistContent('Closing'), 1)).rejects.toMatchObject({ status: 409 });
            // The same content, keys and all, writes nothing.
            const same = await saveChecklistVersion(owner, null, first.id, asChecklistInput(second.checklist), 2);
            expect(same.versionSaved).toBe(false);
            expect(same.checklist.currentVersionNumber).toBe(2);
        });

        it('refuses a key the replaced version did not hold, or one named twice', async () => {
            const c = (await createChecklist(owner, null, checklistContent('Keys'))).checklist;
            const bad = { name: 'Keys', sections: [{ sectionKey: 'made-up', title: 'A', checks: [{ title: 'x' }] }] };
            await expect(saveChecklistVersion(owner, null, c.id, bad, 1)).rejects.toMatchObject({ status: 400, details: expect.objectContaining({ reason: 'CHECKLIST_KEY_UNKNOWN' }) });
            const key = c.current.sections[0]!.checks[0]!.checkKey;
            const twice = { name: 'Keys', sections: [{ title: 'A', checks: [{ checkKey: key, title: 'x' }, { checkKey: key, title: 'y' }] }] };
            await expect(saveChecklistVersion(owner, null, c.id, twice, 1)).rejects.toMatchObject({ status: 400, details: expect.objectContaining({ reason: 'CHECKLIST_KEY_REPEATED' }) });
        });

        it('archive and restore are audited; an archived checklist takes no version', async () => {
            const c = (await createChecklist(owner, null, checklistContent('Seasonal'))).checklist;
            expect((await setChecklistArchived(owner, null, c.id, true)).archived).toBe(true);
            await expect(saveChecklistVersion(owner, null, c.id, checklistContent('Seasonal 2'), 1)).rejects.toMatchObject({ status: 409, details: expect.objectContaining({ reason: 'CHECKLIST_ARCHIVED' }) });
            expect((await listChecklists(owner, { workspaceOnly: true })).map((x) => x.id)).not.toContain(c.id);
            expect((await listChecklists(owner, { workspaceOnly: true, includeArchived: true })).map((x) => x.id)).toContain(c.id);
            expect((await setChecklistArchived(owner, null, c.id, false)).archived).toBe(false);
            expect(await audits(c.id, 'CHECKLIST_ARCHIVED')).toBe(1);
            expect(await audits(c.id, 'CHECKLIST_RESTORED')).toBe(1);
        });

        it('a recipient list change is the checklist\'s, audited, and writes no version', async () => {
            const list = await createRecipientList(owner, null, { name: 'Leads', userIds: [] });
            const c = (await createChecklist(owner, null, checklistContent('Listed'))).checklist;
            const saved = await saveChecklistVersion(owner, null, c.id, { ...asChecklistInput(c), recipientListId: list.id }, 1);
            expect(saved.versionSaved).toBe(false);
            expect(saved.checklist.recipientListId).toBe(list.id);
            expect(await audits(c.id, 'CHECKLIST_UPDATED')).toBe(1);
        });
    });

    describe('the frozen version (triggers)', () => {
        it('refuses an update and a direct delete of a version, a section or a check, for any writer', async () => {
            const c = (await createChecklist(owner, null, checklistContent('Frozen'))).checklist;
            const version = await prisma.checklistVersion.findFirst({ where: { checklistId: c.id } });
            await expect(prisma.checklistVersion.update({ where: { id: version!.id }, data: { name: 'Changed' } })).rejects.toThrow(/never changed/);
            await expect(prisma.checklistSection.updateMany({ where: { versionId: version!.id }, data: { title: 'Changed' } })).rejects.toThrow();
            await expect(prisma.checklistCheck.updateMany({ where: { versionId: version!.id }, data: { title: 'Changed' } })).rejects.toThrow();
            await expect(prisma.checklistCheck.deleteMany({ where: { versionId: version!.id } })).rejects.toThrow();
            await expect(runInPmContext(owner, (db) => db.checklist.deleteMany({ where: { id: c.id } }))).rejects.toThrow(/permission denied/);
        });

        it("admits the rotations' re-wrap of an encrypted column alone", async () => {
            const c = (await createChecklist(owner, null, checklistContent('Rewrap'))).checklist;
            const check = await prisma.checklistCheck.findFirst({ where: { tenantId, title: 'Lights on', section: { version: { checklistId: c.id } } } });
            await expect(prisma.$executeRawUnsafe(`UPDATE "pm"."ChecklistCheck" SET "guidanceText" = 'v2:rewrapped' WHERE "id" = $1`, check!.id)).resolves.toBe(1);
            await expect(prisma.$executeRawUnsafe(`UPDATE "pm"."ChecklistCheck" SET "guidanceText" = 'plain' WHERE "id" = $1`, check!.id)).rejects.toThrow();
            await expect(prisma.$executeRawUnsafe(`UPDATE "pm"."ChecklistCheck" SET "guidanceText" = 'v2:again', "title" = 'x' WHERE "id" = $1`, check!.id)).rejects.toThrow();
        });

        it('refuses at commit a version with no section', async () => {
            const c = (await createChecklist(owner, null, checklistContent('Empty'))).checklist;
            await expect(
                prisma.checklistVersion.create({
                    data: { tenantId, checklistId: c.id, number: 9, name: 'Empty', contentHash: 'a'.repeat(64), createdByUserId: owner.userId },
                }),
            ).rejects.toThrow(/CHECKLIST_EMPTY/);
        });

        it("a project's delete cascades through its checklists' versions", async () => {
            const team = { id: w.teamId };
            const p = await createProject(owner, { teamId: team.id, name: 'Gone', keyPrefix: 'GON' });
            const c = (await createChecklist(owner, p.id, checklistContent('Doomed'))).checklist;
            await prisma.project.delete({ where: { id: p.id } });
            expect(await prisma.checklist.count({ where: { id: c.id } })).toBe(0);
            expect(await prisma.checklistVersion.count({ where: { checklistId: c.id } })).toBe(0);
        });
    });

    describe('project templates', () => {
        it('carry a project\'s checklists by value and make them again, without signers or keys', async () => {
            const team = { id: w.teamId };
            const source = await createProject(owner, { teamId: team.id, name: 'Source', keyPrefix: 'SRC' });
            await createChecklist(owner, source.id, {
                name: 'Handover',
                sections: [{ title: 'Keys', signOffRequired: true, defaultSignerUserId: member.userId, checks: [{ title: 'Keys returned', failNeedsWorkItem: true, workItemTypeId: typeId }] }],
            });
            const template = await saveProjectAsTemplate(owner, { fromProjectId: source.id, name: 'With checklists' });
            const made = await createProject(owner, { teamId: team.id, name: 'Copy', keyPrefix: 'CPY', templateId: template.id });
            const copies = await listChecklists(owner, { projectId: made.id });
            expect(copies.map((c) => c.name)).toEqual(['Handover']);
            const copy = await getChecklist(owner, copies[0]!.id);
            expect(copy.currentVersionNumber).toBe(1);
            expect(copy.current.sections[0]).toMatchObject({ title: 'Keys', signOffRequired: true, defaultSignerUserId: null });
            expect(copy.current.sections[0]!.checks[0]).toMatchObject({ title: 'Keys returned', failNeedsWorkItem: true, workItemTypeId: typeId });
        });
    });

    describe('two-tenant isolation as app_user', () => {
        let checklistId = '';
        beforeAll(async () => {
            checklistId = (await createChecklist(owner, projectId, checklistContent('Isolated'))).checklist.id;
        });
        const snapshotA = async () => ({
            checklists: await prisma.checklist.findMany({ where: { tenantId }, orderBy: { id: 'asc' } }),
            versions: await prisma.checklistVersion.findMany({ where: { tenantId }, orderBy: { id: 'asc' } }),
            sections: await prisma.checklistSection.findMany({ where: { tenantId }, orderBy: { id: 'asc' } }),
            checks: await prisma.checklistCheck.findMany({ where: { tenantId }, orderBy: { id: 'asc' } }),
        });

        it("B reads and counts none of A's rows", async () => {
            expect(await runInPmContext(outsider, (db) => db.checklist.count({}))).toBe(0);
            expect(await runInPmContext(outsider, (db) => db.checklistVersion.count({}))).toBe(0);
            expect(await runInPmContext(outsider, (db) => db.checklistSection.count({}))).toBe(0);
            expect(await runInPmContext(outsider, (db) => db.checklistCheck.count({}))).toBe(0);
            expect(await runInPmContext(owner, (db) => db.checklistVersion.count({ where: { checklistId } }))).toBe(1);
            await expect(listChecklists(outsider)).resolves.toEqual([]);
            await expect(getChecklist(outsider, checklistId)).rejects.toMatchObject({ status: 404 });
        });

        it("B changes none of A's rows and cannot create one in A", async () => {
            const before = await snapshotA();
            const updated = await runInPmContext(outsider, (db) => db.checklist.updateMany({ where: { tenantId }, data: { name: 'Hijacked' } }));
            expect(updated.count).toBe(0);
            expect(await snapshotA()).toEqual(before);
            await expect(
                runInPmContext(outsider, (db) => db.checklist.create({ data: { tenantId, name: 'Planted', createdByUserId: outsider.userId } })),
            ).rejects.toThrow();
            const version = before.versions.find((v) => v.checklistId === checklistId)!;
            await expect(
                runInPmContext(outsider, (db) =>
                    db.checklistSection.create({ data: { tenantId, versionId: version.id, sectionKey: 'k', position: 9, title: 'x', signOffRequired: false, contentHash: 'b'.repeat(64) } }),
                ),
            ).rejects.toThrow();
        });
    });

    // Last: it empties the workspace. The freeze refuses a direct delete; the purge of a deleted
    // workspace deletes table by table and passes (`purging_deleted_workspace`).
    it('the purge of a deleted workspace takes its checklists with their frozen versions', async () => {
        const where = { where: { tenantId } };
        expect(await prisma.checklistCheck.count(where)).toBeGreaterThan(0);
        await expect(prisma.checklistVersion.deleteMany(where)).rejects.toThrow(/never deleted/);
        await prisma.tenant.update({ where: { id: tenantId }, data: { deletedAt: new Date() } });

        await purgeSoftDeletedTenants({ tenantId });

        expect(await prisma.checklistCheck.count(where)).toBe(0);
        expect(await prisma.checklistSection.count(where)).toBe(0);
        expect(await prisma.checklistVersion.count(where)).toBe(0);
        expect(await prisma.checklist.count(where)).toBe(0);
    });
});
