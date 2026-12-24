/**
 * The PM module's checklist records (Islestone module A33b), against a real database,
 * as `app_user`:
 *
 *   - `ChecklistRecord`, `CheckResult` and `ChecklistSignOff` are the workspace's own:
 *     nothing of one is read, changed or created from another, and `app_user` deletes
 *     no row of them;
 *   - a record runs the checklist's current version; results are recorded section by
 *     section, gated by sign-offs; a failed check opens a work item in the same
 *     transaction, or links an open one;
 *   - sign-offs are the named signer's, a person, over a complete section; zero is
 *     never complete, for a section and for the record;
 *   - the triggers refuse what the usecases refuse, for a writer that skips them: a
 *     completed record never changes (the key rotations' re-wrap passes), a signed
 *     section's results never change, a version changes only under the move's marker;
 *   - the move onto a newer version carries results by key, keeps the ones a version
 *     dropped, withdraws sign-offs whose section changed (said first) and carries the
 *     rest;
 *   - a check that asks for evidence cannot pass or fail without an available file, so
 *     its record waits (the files themselves: `pm-checklist-evidence.test.ts`, A32d);
 *   - its PDF is drawn once it is completed, and each export is recorded (A33d);
 *   - a removed member's name leaves the sign-offs they had not signed;
 *   - every write is audited, never with a remark, and the chain verifies;
 *   - the purge of a deleted workspace takes signed and completed records with it.
 *
 * Islestone's `tests/integration/checklist-records.test.ts` (4.5b), same licensor; its
 * owner decisions 466 to 480. Its evidence cases are `pm-checklist-evidence.test.ts`, its bells come with the
 * notices' own part.
 */
import type { PrismaClient } from '@prisma/client';
import pdfParse from 'pdf-parse/lib/pdf-parse.js';

import type { RequestContext } from '@/app-layer/types';
import { createChecklist, getChecklist, saveChecklistVersion } from '@/app-layer/usecases/pm/checklist';
import {
    cancelChecklistRecord,
    completeChecklistRecord,
    getChecklistRecord,
    listChecklistRecords,
    listWorkItemChecklistRecords,
    moveChecklistRecordToVersion,
    nameChecklistRecordSigner,
    previewChecklistRecordMove,
    recordCheckResult,
    signChecklistRecordSection,
    startChecklistRecord,
    updateChecklistRecord,
} from '@/app-layer/usecases/pm/checklist-record';
import { exportChecklistRecordPdf } from '@/app-layer/usecases/pm/checklist-record-pdf';
import { createProject, setProjectArchived } from '@/app-layer/usecases/pm/project';
import { createWorkItem } from '@/app-layer/usecases/pm/work-item';
import { removeTenantMember } from '@/app-layer/usecases/tenant-admin';
import { purgeSoftDeletedTenants } from '@/app-layer/usecases/tenant-purge';
import { verifyAuditChain } from '@/lib/audit';
import type { ChecklistRecordData } from '@/lib/pm/checklists/record-types';
import type { ChecklistContentInput, ChecklistData } from '@/lib/pm/checklists/types';
import { runInPmContext } from '@/lib/pm/db-context';

import { prismaTestClient } from '../helpers/db';
import { asChecklistInput, makeChecklistWorld, type ChecklistWorld } from '../helpers/pm-checklist-world';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

function content(name: string): ChecklistContentInput {
    return {
        name,
        sections: [
            { title: 'Outside', signOffRequired: true, checks: [{ title: 'Gate locked', notApplicableAllowed: false }, { title: 'Lights on', failNeedsWorkItem: true }] },
            { title: 'Inside', signOffRequired: true, checks: [{ title: 'Alarm set' }] },
            { title: 'Paperwork', checks: [{ title: 'Log filled' }] },
        ],
    };
}

const checkOf = (w: ChecklistRecordData, title: string) => w.sections.flatMap((s) => s.checks).find((c) => c.title === title)!;
const sectionOf = (w: ChecklistRecordData, title: string) => w.sections.find((s) => s.title === title)!;
const askSigner = (c: ChecklistData, userId: string) => Object.fromEntries(c.current.sections.filter((s) => s.signOffRequired).map((s) => [s.sectionKey, userId]));

describeFn('the PM checklist records', () => {
    let world: ChecklistWorld;
    let tenantId = '';
    let owner: RequestContext;
    let member: RequestContext;
    let signer: RequestContext;
    let viewer: RequestContext;
    let outsider: RequestContext;
    let projectId = '';
    let typeId = '';
    let checklist: ChecklistData;

    beforeAll(async () => {
        world = await makeChecklistWorld(prisma, 'chkr');
        [owner, member, signer, viewer, outsider] = [world.owner(), world.member(), world.as('mia'), world.viewer(), world.outsider()];
        [tenantId, projectId, typeId] = [world.a, world.projectId, world.typeId];
        checklist = (await createChecklist(member, projectId, content('Opening'))).checklist;
    });

    afterAll(async () => {
        await world.end();
        await prisma.$disconnect();
    });

    const audits = (entityId: string, action: string) => world.audits(entityId, action);
    const start = (ctx: RequestContext = member, extra: Record<string, unknown> = {}) =>
        startChecklistRecord(ctx, {
            checklistId: checklist.id,
            projectId,
            signers: askSigner(checklist, signer.userId),
            ...extra,
        });
    const pass = async (ctx: RequestContext, w: ChecklistRecordData, title: string) => {
        const check = checkOf(await getChecklistRecord(ctx, w.id), title);
        return recordCheckResult(ctx, w.id, check.id, { value: 'PASSED' }, check.result?.version);
    };
    describe('two-tenant isolation as app_user', () => {
        let recordId = '';
        beforeAll(async () => {
            const w = await start();
            recordId = w.id;
            await pass(member, w, 'Gate locked');
        });
        const snapshotA = async () => ({
            records: await prisma.checklistRecord.findMany({ where: { tenantId }, orderBy: { id: 'asc' } }),
            results: await prisma.checkResult.findMany({ where: { tenantId }, orderBy: { id: 'asc' } }),
            signOffs: await prisma.checklistSignOff.findMany({ where: { tenantId }, orderBy: { id: 'asc' } }),
        });

        it("B reads and counts none of A's rows", async () => {
            expect(await runInPmContext(outsider, (db) => db.checklistRecord.count({}))).toBe(0);
            expect(await runInPmContext(outsider, (db) => db.checkResult.count({}))).toBe(0);
            expect(await runInPmContext(outsider, (db) => db.checklistSignOff.count({}))).toBe(0);
            expect(await runInPmContext(member, (db) => db.checklistRecord.count({ where: { id: recordId } }))).toBe(1);
            expect(await runInPmContext(member, (db) => db.checkResult.count({ where: { recordId } }))).toBe(1);
            expect(await runInPmContext(member, (db) => db.checklistSignOff.count({ where: { recordId } }))).toBe(2);
            await expect(getChecklistRecord(outsider, recordId)).rejects.toMatchObject({ status: 404 });
            expect((await listChecklistRecords(outsider)).records).toEqual([]);
        });

        it("B changes none of A's rows and cannot create one in A", async () => {
            const before = await snapshotA();
            expect((await runInPmContext(outsider, (db) => db.checklistRecord.updateMany({ where: { tenantId }, data: { name: 'Hijacked' } }))).count).toBe(0);
            expect((await runInPmContext(outsider, (db) => db.checkResult.updateMany({ where: { tenantId }, data: { value: 'FAILED' } }))).count).toBe(0);
            expect((await runInPmContext(outsider, (db) => db.checklistSignOff.updateMany({ where: { tenantId }, data: { signerUserId: null } }))).count).toBe(0);
            expect(await snapshotA()).toEqual(before);
            const row = before.records.find((r) => r.id === recordId)!;
            await expect(
                runInPmContext(outsider, (db) =>
                    db.checklistRecord.create({ data: { tenantId, projectId: row.projectId, checklistId: row.checklistId, versionId: row.versionId, startedByUserId: outsider.userId } }),
                ),
            ).rejects.toThrow();
        });

        it('the workspace itself deletes none of them', async () => {
            await expect(runInPmContext(member, (db) => db.checklistRecord.deleteMany({ where: { id: recordId } }))).rejects.toThrow(/permission denied/i);
            await expect(runInPmContext(member, (db) => db.checkResult.deleteMany({ where: { recordId } }))).rejects.toThrow(/permission denied/i);
            await expect(runInPmContext(member, (db) => db.checklistSignOff.deleteMany({ where: { recordId } }))).rejects.toThrow(/permission denied/i);
        });
    });

    describe('starting', () => {
        it('starts on the current version with a sign-off row per section that asks, audited', async () => {
            const w = await start(member, { name: '  <i>Monday</i> opening ' });
            expect(w).toMatchObject({ status: 'STARTED', name: 'Monday opening', versionNumber: 1, startedByUserId: member.userId, counts: { checks: 4, recorded: 0 } });
            expect(w.sections.map((s) => s.state)).toEqual(['open', 'waiting', 'waiting']);
            expect(sectionOf(w, 'Outside').signOff).toMatchObject({ signerUserId: signer.userId, signedAt: null, ready: false });
            expect(sectionOf(w, 'Paperwork').signOff).toBeNull();
            expect(w.missing.map((m) => m.reason)).toEqual(['CHECKS_WITHOUT_RESULT', 'SIGN_OFF_MISSING']);
            expect(w.viewer).toMatchObject({ record: true, manage: true, complete: false, signs: [] });
            expect(await audits(w.id, 'CHECKLIST_RECORD_STARTED')).toBe(1);
            expect((await listChecklistRecords(viewer, { projectId, status: 'STARTED' })).records.map((x) => x.id)).toContain(w.id);
            await cancelChecklistRecord(member, w.id, {}, w.version);
        });

        it('asks for a signer per sign-off section, an eligible one, and refuses viewers and archived checklists', async () => {
            await expect(startChecklistRecord(member, { checklistId: checklist.id, projectId })).rejects.toMatchObject({ status: 400, details: expect.objectContaining({ reason: 'SIGNER_REQUIRED' }) });
            await expect(start(member, { signers: askSigner(checklist, outsider.userId) })).rejects.toMatchObject({
                status: 400,
                details: expect.objectContaining({ reason: 'SIGNER_NOT_ELIGIBLE' }),
            });
            await expect(start(viewer)).rejects.toMatchObject({ status: 403 });
            await expect(startChecklistRecord(member, { checklistId: 'nope', projectId })).rejects.toMatchObject({ status: 404 });
        });
    });

    describe('results, gates and sign-offs', () => {
        let w: ChecklistRecordData;

        beforeAll(async () => {
            w = await start(member, { name: 'Gated' });
        });

        it('records a first result without If-Match and a change only with the version it read', async () => {
            const gate = checkOf(w, 'Gate locked');
            const saved = await recordCheckResult(member, w.id, gate.id, { value: 'PASSED', remark: ' <b>Padlock</b> on ' });
            expect(saved.result).toMatchObject({ value: 'PASSED', remark: 'Padlock on', version: 1, gaps: [] });
            const raw = await prisma.checkResult.findFirstOrThrow({ where: { id: saved.result.id } });
            expect(raw.remark).toMatch(/^v\d+:/);
            await expect(recordCheckResult(member, w.id, gate.id, { value: 'FAILED' })).rejects.toMatchObject({ status: 428 });
            await expect(recordCheckResult(member, w.id, gate.id, { value: 'FAILED' }, 7)).rejects.toMatchObject({ status: 409, details: expect.objectContaining({ reason: 'VERSION_CONFLICT', currentVersion: 1 }) });
            await expect(recordCheckResult(member, w.id, gate.id, { value: 'NOT_APPLICABLE' }, 1)).rejects.toMatchObject({ status: 400, details: expect.objectContaining({ reason: 'NOT_APPLICABLE_REFUSED' }) });
            await expect(recordCheckResult(viewer, w.id, gate.id, { value: 'PASSED' }, 1)).rejects.toMatchObject({ status: 403 });
            const entry = await prisma.auditLog.findFirstOrThrow({ where: { tenantId, action: 'CHECK_RESULT_RECORDED', entityId: saved.result.id } });
            expect(JSON.stringify(entry)).not.toContain('Padlock');
        });

        it('keeps a later section closed until the earlier one is signed', async () => {
            await expect(recordCheckResult(member, w.id, checkOf(w, 'Alarm set').id, { value: 'PASSED' })).rejects.toMatchObject({ status: 409, details: expect.objectContaining({ reason: 'SECTION_NOT_OPEN' }) });
        });

        it('a failed check that needs a work item opens one in the same transaction, or links an open one', async () => {
            const lights = checkOf(w, 'Lights on');
            await expect(recordCheckResult(member, w.id, lights.id, { value: 'FAILED' })).rejects.toMatchObject({ status: 400, details: expect.objectContaining({ reason: 'WORK_ITEM_REQUIRED' }) });
            await expect(recordCheckResult(member, w.id, lights.id, { value: 'PASSED', workItem: { existingId: 'x' } })).rejects.toMatchObject({ status: 400, details: expect.objectContaining({ reason: 'WORK_ITEM_ONLY_ON_FAIL' }) });
            // A refused create leaves no result behind.
            await expect(recordCheckResult(member, w.id, lights.id, { value: 'FAILED', workItem: { create: { typeId: 'nope', title: 'Bulb' } } })).rejects.toBeTruthy();
            expect(await prisma.checkResult.count({ where: { recordId: w.id, checkId: lights.id } })).toBe(0);
            const saved = await recordCheckResult(member, w.id, lights.id, { value: 'FAILED', workItem: { create: { typeId, title: 'Replace the north floodlight' } } });
            expect(saved.createdWorkItemId).toBeTruthy();
            expect(saved.result).toMatchObject({ value: 'FAILED', workItemOpenedHere: true, gaps: [], workItem: { id: saved.createdWorkItemId, title: 'Replace the north floodlight' } });
            const created = await prisma.auditLog.findFirstOrThrow({ where: { tenantId, action: 'WORK_ITEM_CREATED', entityId: saved.createdWorkItemId! } });
            expect(JSON.stringify(created.metadataJson)).toContain(w.id);
            const from = await listWorkItemChecklistRecords(viewer, saved.createdWorkItemId!);
            expect(from.openedFrom).toMatchObject({ recordId: w.id, checkTitle: 'Lights on', checklistName: 'Opening' });
            // Linking an open item of the project instead.
            const other = await createWorkItem(member, { projectId, typeId, title: 'Known fault' });
            const linked = await recordCheckResult(member, w.id, lights.id, { value: 'FAILED', workItem: { existingId: other.id } }, saved.result.version);
            expect(linked.result).toMatchObject({ workItemOpenedHere: false, workItem: { id: other.id } });
        });

        it('only the named signer signs, a person, once the section is ready', async () => {
            const outside = sectionOf(await getChecklistRecord(member, w.id), 'Outside');
            expect(outside.signOff).toMatchObject({ ready: true });
            await expect(signChecklistRecordSection(member, w.id, outside.id)).rejects.toMatchObject({ status: 403 });
            expect(await audits(w.id, 'AUTHZ_DENIED')).toBe(1);
            await expect(signChecklistRecordSection({ ...signer, apiKeyId: 'key1' }, w.id, outside.id)).rejects.toMatchObject({ details: expect.objectContaining({ reason: 'NOT_A_PERSON' }) });
            expect((await getChecklistRecord(signer, w.id)).viewer.signs).toEqual([outside.id]);
            const signed = await signChecklistRecordSection(signer, w.id, outside.id);
            expect(sectionOf(signed, 'Outside')).toMatchObject({ state: 'signed', signOff: { signedByUserId: signer.userId } });
            expect(sectionOf(signed, 'Outside').signOff!.resultsHash).toMatch(/^[0-9a-f]{64}$/);
            expect(sectionOf(signed, 'Inside').state).toBe('open');
            // A signed section's results no longer change, for the usecase and for any writer.
            const gate = checkOf(signed, 'Gate locked');
            await expect(recordCheckResult(member, w.id, gate.id, { value: 'FAILED' }, gate.result!.version)).rejects.toMatchObject({ status: 409, details: expect.objectContaining({ reason: 'SECTION_SIGNED' }) });
            await expect(runInPmContext(member, (db) => db.checkResult.update({ where: { id: gate.result!.id }, data: { value: 'FAILED' } }))).rejects.toThrow(/SECTION_SIGNED/);
        });

        it('a check that asks for evidence waits for a file, unless it is not applicable', async () => {
            // Without a file a Pass or a Fail keeps its gap (`pm-checklist-evidence.test.ts` attaches one).
            const c = (await createChecklist(member, projectId, { name: 'Evidence', sections: [{ title: 'A', signOffRequired: true, checks: [{ title: 'Photo of the lock', evidenceRequired: true }] }] })).checklist;
            const own = await startChecklistRecord(member, { checklistId: c.id, projectId, signers: askSigner(c, signer.userId) });
            const photo = checkOf(own, 'Photo of the lock');
            const passed = await recordCheckResult(member, own.id, photo.id, { value: 'PASSED' });
            expect(passed.result.gaps).toEqual(['EVIDENCE_REQUIRED']);
            await expect(signChecklistRecordSection(signer, own.id, sectionOf(own, 'A').id)).rejects.toMatchObject({ status: 409, details: expect.objectContaining({ reason: 'SECTION_NOT_READY' }) });
            const none = await recordCheckResult(member, own.id, photo.id, { value: 'NOT_APPLICABLE' }, passed.result.version);
            expect(none.result.gaps).toEqual([]);
            expect((await signChecklistRecordSection(signer, own.id, sectionOf(own, 'A').id)).missing).toEqual([]);
        });

        it('the second section is signed once its own check is answered', async () => {
            const inside = sectionOf(await getChecklistRecord(member, w.id), 'Inside');
            await expect(signChecklistRecordSection(signer, w.id, inside.id)).rejects.toMatchObject({ status: 409, details: expect.objectContaining({ reason: 'SECTION_NOT_READY' }) });
            await pass(member, w, 'Alarm set');
            expect(sectionOf(await signChecklistRecordSection(signer, w.id, inside.id), 'Inside').state).toBe('signed');
        });

        it('completes only when nothing is missing, by a person; then nothing changes', async () => {
            const before = await getChecklistRecord(member, w.id);
            expect(before.missing.map((m) => m.reason)).toEqual(['CHECKS_WITHOUT_RESULT']);
            await expect(completeChecklistRecord(member, w.id, before.version)).rejects.toMatchObject({ status: 409, details: expect.objectContaining({ reason: 'CHECKS_WITHOUT_RESULT' }) });
            // The trigger holds it for a writer that skips the usecase.
            await expect(runInPmContext(member, (db) => db.checklistRecord.update({ where: { id: w.id }, data: { status: 'COMPLETED', completedByUserId: member.userId, completedAt: new Date() } }))).rejects.toThrow();
            await pass(member, w, 'Log filled');
            await expect(completeChecklistRecord(member, w.id)).rejects.toMatchObject({ status: 428 });
            await expect(completeChecklistRecord({ ...member, apiKeyId: 'k' }, w.id, before.version)).rejects.toMatchObject({ details: expect.objectContaining({ reason: 'NOT_A_PERSON' }) });
            const done = await completeChecklistRecord(member, w.id, before.version);
            expect(done).toMatchObject({ status: 'COMPLETED', completedByUserId: member.userId, missing: [] });
            expect(done.contentHash).toMatch(/^[0-9a-f]{64}$/);
            expect(done.viewer).toMatchObject({ record: false, manage: false, complete: false });
            expect(await audits(w.id, 'CHECKLIST_RECORD_COMPLETED')).toBe(1);
            const log = checkOf(done, 'Log filled');
            await expect(recordCheckResult(member, w.id, log.id, { value: 'FAILED' }, log.result!.version)).rejects.toMatchObject({ status: 409, details: expect.objectContaining({ reason: 'RECORD_COMPLETED' }) });
            await expect(cancelChecklistRecord(member, w.id, {}, done.version)).rejects.toMatchObject({ status: 409, details: expect.objectContaining({ reason: 'RECORD_COMPLETED' }) });
            await expect(runInPmContext(member, (db) => db.checklistRecord.update({ where: { id: w.id }, data: { name: 'Edited' } }))).rejects.toThrow();
            await expect(runInPmContext(member, (db) => db.checkResult.update({ where: { id: log.result!.id }, data: { value: 'FAILED' } }))).rejects.toThrow();
            // The key rotations' re-wrap of a remark passes; anything else with it does not.
            const gate = checkOf(done, 'Gate locked').result!;
            const raw = await prisma.checkResult.findFirstOrThrow({ where: { id: gate.id } });
            await expect(runInPmContext(member, (db) => db.$executeRaw`UPDATE "pm"."CheckResult" SET "remark" = ${`${raw.remark}`.replace(/^v(\d+):/, 'v9:')} WHERE "id" = ${gate.id}`)).resolves.toBe(1);
            // A correction names the completed record it supersedes.
            const again = await start(member, { supersedesChecklistRecordId: w.id });
            expect(again.supersedesChecklistRecordId).toBe(w.id);
            await cancelChecklistRecord(member, again.id, { reason: ' Started by <b>mistake</b> ' }, again.version);
            const cancelled = await getChecklistRecord(viewer, again.id);
            expect(cancelled).toMatchObject({ status: 'CANCELLED', cancelReason: 'Started by mistake' });
            expect((await prisma.checklistRecord.findFirstOrThrow({ where: { id: again.id } })).cancelReasonText).toMatch(/^v\d+:/);
        });
    });

    describe('who may manage', () => {
        it('the starter or an admin cancels, names a signer and changes the name; anyone else is refused and audited', async () => {
            const w = await start(owner);
            await expect(cancelChecklistRecord(member, w.id, {}, w.version)).rejects.toMatchObject({ status: 403 });
            await expect(nameChecklistRecordSigner(member, w.id, sectionOf(w, 'Outside').id, member.userId)).rejects.toMatchObject({ status: 403 });
            expect(await audits(w.id, 'AUTHZ_DENIED')).toBe(2);
            const named = await nameChecklistRecordSigner(owner, w.id, sectionOf(w, 'Outside').id, viewer.userId);
            expect(sectionOf(named, 'Outside').signOff!.signerUserId).toBe(viewer.userId);
            await expect(nameChecklistRecordSigner(owner, w.id, sectionOf(w, 'Outside').id, outsider.userId)).rejects.toMatchObject({ status: 400, details: expect.objectContaining({ reason: 'SIGNER_NOT_ELIGIBLE' }) });
            const renamed = await updateChecklistRecord(member, w.id, { name: 'Renamed' }, w.version);
            expect(renamed).toMatchObject({ name: 'Renamed', version: w.version + 1 });
            await expect(updateChecklistRecord(member, w.id, { name: 'Again' }, w.version)).rejects.toMatchObject({ status: 409, details: expect.objectContaining({ reason: 'VERSION_CONFLICT' }) });
            await cancelChecklistRecord(owner, w.id, {}, renamed.version);
        });

        it('an archived project is read-only', async () => {
            const p = await createProject(owner, { teamId: world.teamId, name: 'Old site', keyPrefix: 'OLD' });
            const c = (await createChecklist(owner, p.id, { name: 'Close', sections: [{ title: 'A', checks: [{ title: 'x' }] }] })).checklist;
            const w = await startChecklistRecord(owner, { checklistId: c.id, projectId: p.id });
            await setProjectArchived(owner, p.id, true);
            await expect(recordCheckResult(owner, w.id, checkOf(w, 'x').id, { value: 'PASSED' })).rejects.toMatchObject({ status: 409, details: expect.objectContaining({ reason: 'PROJECT_ARCHIVED' }) });
            await expect(startChecklistRecord(owner, { checklistId: c.id, projectId: p.id })).rejects.toMatchObject({ status: 409, details: expect.objectContaining({ reason: 'PROJECT_ARCHIVED' }) });
            expect((await getChecklistRecord(viewer, w.id)).viewer.record).toBe(false);
        });
    });

    describe('the move onto a newer version', () => {
        it('carries results by key, keeps the dropped ones, withdraws a changed section\'s sign-off only when told, and carries the rest', async () => {
            const c = (await createChecklist(member, projectId, content('Move'))).checklist;
            const signers = askSigner(c, signer.userId);
            let w = await startChecklistRecord(member, { checklistId: c.id, projectId, signers });
            await recordCheckResult(member, w.id, checkOf(w, 'Gate locked').id, { value: 'PASSED' });
            await recordCheckResult(member, w.id, checkOf(w, 'Lights on').id, { value: 'PASSED' });
            await signChecklistRecordSection(signer, w.id, sectionOf(w, 'Outside').id);
            await recordCheckResult(member, w.id, checkOf(w, 'Alarm set').id, { value: 'PASSED' });
            await signChecklistRecordSection(signer, w.id, sectionOf(w, 'Inside').id);
            await recordCheckResult(member, w.id, checkOf(w, 'Log filled').id, { value: 'NOT_APPLICABLE' });
            w = await getChecklistRecord(member, w.id);

            // Version 2: "Inside" gains a check (its sign-off is withdrawn), "Paperwork" loses its check for another.
            const v2 = asChecklistInput(await getChecklist(member, c.id));
            v2.sections[1]!.checks.push({ title: 'Windows shut' });
            v2.sections[2]!.checks = [{ title: 'Keys returned', notApplicableAllowed: false }];
            await saveChecklistVersion(member, projectId, c.id, v2, 1);
            expect((await getChecklistRecord(member, w.id)).newerVersionNumber).toBe(2);

            const preview = await previewChecklistRecordMove(member, w.id, 2);
            expect(preview).toMatchObject({ fromVersionNumber: 1, toVersionNumber: 2, carried: 3 });
            expect(preview.newChecks.map((n) => n.title).sort()).toEqual(['Keys returned', 'Windows shut']);
            expect(preview.removed.map((r) => r.title)).toEqual(['Log filled']);
            expect(preview.signOffs.carried.map((s) => s.title)).toEqual(['Outside']);
            expect(preview.signOffs.withdrawn.map((s) => s.title)).toEqual(['Inside']);

            await expect(moveChecklistRecordToVersion(member, w.id, { toVersionNumber: 1 }, w.version)).rejects.toMatchObject({ status: 400, details: expect.objectContaining({ reason: 'NOT_A_NEWER_VERSION' }) });
            await expect(moveChecklistRecordToVersion(member, w.id, { toVersionNumber: 2 })).rejects.toMatchObject({ status: 428 });
            await expect(moveChecklistRecordToVersion(owner, w.id, { toVersionNumber: 2 }, w.version)).rejects.toMatchObject({ status: 409, details: expect.objectContaining({ reason: 'SIGN_OFF_WOULD_BE_WITHDRAWN' }) });
            await expect(moveChecklistRecordToVersion(signer, w.id, { toVersionNumber: 2, withdrawSignOffs: true }, w.version)).rejects.toMatchObject({ status: 403 });
            // No writer changes the version outside the move.
            const other = await prisma.checklistVersion.findFirstOrThrow({ where: { checklistId: c.id, number: 2 } });
            await expect(runInPmContext(member, (db) => db.checklistRecord.update({ where: { id: w.id }, data: { versionId: other.id } }))).rejects.toThrow();

            const moved = await moveChecklistRecordToVersion(member, w.id, { toVersionNumber: 2, withdrawSignOffs: true }, w.version);
            expect(moved).toMatchObject({ versionNumber: 2, version: w.version + 1, newerVersionNumber: null });
            expect(sectionOf(moved, 'Outside')).toMatchObject({ state: 'signed', signOff: { carried: true, signedByUserId: signer.userId } });
            expect(sectionOf(moved, 'Inside')).toMatchObject({ state: 'open', signOff: { signedAt: null, signerUserId: signer.userId, carried: false } });
            expect(checkOf(moved, 'Alarm set').result).toMatchObject({ value: 'PASSED' });
            expect(checkOf(moved, 'Windows shut').result).toBeNull();
            expect(moved.removed).toHaveLength(1);
            expect(moved.removed[0]).toMatchObject({ checkTitle: 'Log filled', removedInVersionNumber: 2, value: 'NOT_APPLICABLE' });
            expect(await audits(w.id, 'CHECKLIST_RECORD_MOVED')).toBe(1);
            // The old rows are history, kept.
            expect(await prisma.checklistSignOff.count({ where: { recordId: w.id, supersededAt: { not: null } } })).toBe(2);
            // A removed result is frozen.
            await expect(runInPmContext(member, (db) => db.checkResult.update({ where: { id: moved.removed[0]!.id }, data: { value: 'PASSED' } }))).rejects.toThrow();
            // And the record completes on the new version.
            await recordCheckResult(member, w.id, checkOf(moved, 'Windows shut').id, { value: 'PASSED' });
            await signChecklistRecordSection(signer, w.id, sectionOf(moved, 'Inside').id);
            await recordCheckResult(member, w.id, checkOf(moved, 'Keys returned').id, { value: 'PASSED' });
            const done = await completeChecklistRecord(member, w.id, moved.version);
            expect(done.status).toBe('COMPLETED');
        });

        it('a newer version saved after the preview is a conflict', async () => {
            const c = (await createChecklist(member, projectId, { name: 'Race', sections: [{ title: 'A', checks: [{ title: 'x' }] }] })).checklist;
            const w = await startChecklistRecord(member, { checklistId: c.id, projectId });
            const v2 = asChecklistInput(await getChecklist(member, c.id));
            v2.sections[0]!.checks.push({ title: 'y' });
            await saveChecklistVersion(member, projectId, c.id, v2, 1);
            const v3 = asChecklistInput(await getChecklist(member, c.id));
            v3.sections[0]!.checks.push({ title: 'z' });
            await saveChecklistVersion(member, projectId, c.id, v3, 2);
            await expect(moveChecklistRecordToVersion(member, w.id, { toVersionNumber: 2 }, w.version)).rejects.toMatchObject({ status: 409, details: expect.objectContaining({ reason: 'CHECKLIST_VERSION_CHANGED' }) });
            await cancelChecklistRecord(member, w.id, {}, w.version);
        });
    });

    describe('zero is never complete', () => {
        it('a record with every sign-off given but a check unanswered does not complete, in the usecase or the database', async () => {
            const c = (await createChecklist(member, projectId, { name: 'Zero', sections: [{ title: 'A', checks: [{ title: 'only' }] }] })).checklist;
            const w = await startChecklistRecord(member, { checklistId: c.id, projectId });
            expect(w.viewer.complete).toBe(false);
            await expect(completeChecklistRecord(member, w.id, w.version)).rejects.toMatchObject({ status: 409, details: expect.objectContaining({ reason: 'CHECKS_WITHOUT_RESULT' }) });
            await expect(
                runInPmContext(member, (db) => db.checklistRecord.update({ where: { id: w.id }, data: { status: 'COMPLETED', completedByUserId: member.userId, completedAt: new Date(), contentHash: 'a'.repeat(64) } })),
            ).rejects.toThrow();
            await cancelChecklistRecord(member, w.id, {}, w.version);
        });
    });

    describe('a member is removed', () => {
        it('their name leaves the sign-offs they had not signed, audited once; one they signed stays', async () => {
            const tam = await world.addUser('tam', 'EDITOR');
            const w = await start(member, { signers: askSigner(checklist, tam) });
            await pass(member, w, 'Gate locked');
            await pass(member, w, 'Lights on');
            await signChecklistRecordSection(world.as('tam'), w.id, sectionOf(w, 'Outside').id);
            const membership = await prisma.tenantMembership.findFirstOrThrow({ where: { tenantId, userId: tam } });
            await removeTenantMember(owner, { membershipId: membership.id });
            const after = await getChecklistRecord(member, w.id);
            expect(after.sections.flatMap((s) => (s.signOff ? [[s.title, s.signOff.signerUserId, s.signOff.signedByUserId]] : []))).toEqual([
                ['Outside', tam, tam],
                ['Inside', null, null],
            ]);
            expect(await audits(membership.id, 'CHECKLIST_SIGNERS_CLEARED_ON_MEMBER_REMOVAL')).toBe(1);
            // The starter names another, and the record goes on.
            const named = await nameChecklistRecordSigner(member, w.id, sectionOf(w, 'Inside').id, signer.userId);
            expect(sectionOf(named, 'Inside').signOff!.signerUserId).toBe(signer.userId);
        });
    });

    describe('the PDF', () => {
        it('is drawn from a completed record for whoever reads it, recorded with its hash; an open one has none', async () => {
            const done = await prisma.checklistRecord.findFirstOrThrow({ where: { tenantId, status: 'COMPLETED' }, select: { id: true, contentHash: true } });
            const { filename, body } = await exportChecklistRecordPdf(viewer, done.id, 'bg');
            expect(filename).toMatch(/^checklist-record-\d{4}-\d{2}-\d{2}\.pdf$/);
            expect((await pdfParse(body)).text.replace(/\s+/g, '')).toContain(done.contentHash!);
            expect(await audits(done.id, 'CHECKLIST_RECORD_PDF_EXPORTED')).toBe(1);

            const open = await start();
            await expect(exportChecklistRecordPdf(member, open.id, 'en')).rejects.toMatchObject({ status: 409, details: { reason: 'RECORD_NOT_COMPLETED' } });
            await expect(exportChecklistRecordPdf(outsider, done.id, 'en')).rejects.toMatchObject({ status: 404 });
            expect(await audits(done.id, 'CHECKLIST_RECORD_PDF_EXPORTED')).toBe(1);
        });
    });

    it('the audit chain verifies', async () => {
        expect((await verifyAuditChain(tenantId)).valid).toBe(true);
    });

    // Last: it empties the workspace. A completed record and a signed sign-off refuse a
    // direct delete; the purge of a deleted workspace passes (`purging_deleted_workspace`).
    it('the purge of a deleted workspace takes its records, signed and completed ones with them', async () => {
        const where = { where: { tenantId } };
        expect(await prisma.checklistRecord.count({ where: { tenantId, status: 'COMPLETED' } })).toBeGreaterThan(0);
        expect(await prisma.checklistSignOff.count({ where: { tenantId, signedAt: { not: null } } })).toBeGreaterThan(0);
        await expect(prisma.checkResult.deleteMany(where)).rejects.toThrow(/never deleted/);
        await expect(prisma.checklistSignOff.deleteMany(where)).rejects.toThrow(/never deleted/);
        await prisma.tenant.update({ where: { id: tenantId }, data: { deletedAt: new Date() } });

        await purgeSoftDeletedTenants({ tenantId });

        expect(await prisma.checkResult.count(where)).toBe(0);
        expect(await prisma.checklistSignOff.count(where)).toBe(0);
        expect(await prisma.checklistRecord.count(where)).toBe(0);
        expect(await prisma.checklistVersion.count(where)).toBe(0);
    });
});
