/**
 * The documentation pack of an electrical design (Islestone module A34h), against a
 * real database as `app_user`, with Platform's local store in a temporary directory
 * and the job queue captured:
 *
 *   - its print view reads the drawing, the canvas's listed files as its datasheets
 *     and each underlay's own file, drawn only once it has a checked preview copy,
 *     and is recorded as an export of its own; a whiteboard, and an electrical
 *     design while the setting is off, print as they do without it;
 *   - its PDF (A34j) is asked for by a person who may change the canvas, one a canvas
 *     at a time, drawn by the job as that person and filed as the canvas's one live
 *     PDF, which the malware check takes like any upload; it is stale once the drawing
 *     or an underlay changes, is read through its canvas alone, is not listed among
 *     the canvas's files and is taken away by nobody; and it is given to nobody once
 *     a work item it names is closed to somebody who reads the canvas.
 *
 * Islestone's `tests/integration/electrical-pack-pdf.test.ts` (sub-phase 4.6g; its
 * owner decisions 408 and 593), same licensor.
 */
import type { PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import sharp from 'sharp';
import * as Y from 'yjs';

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-pack-'));
// Platform's local store reads its root once, when it is loaded.
process.env.FILE_STORAGE_ROOT = path.join(ROOT, 'store');
process.env.PM_FILE_UPLOAD_STAGING_PATH = path.join(ROOT, 'staging');

const mockQueued: Array<{ name: string; payload: Record<string, unknown>; jobId?: string }> = [];
jest.mock('@/app-layer/jobs/queue', () => ({
    enqueue: async (name: string, payload: Record<string, unknown>, options?: { jobId?: string }) => {
        mockQueued.push({ name, payload, jobId: options?.jobId });
        return { id: 'job' };
    },
}));

import { buildTenantSystemJobContext } from '@/app-layer/context-system';
import type { RequestContext } from '@/app-layer/types';
import { onPage } from '@/app-layer/repositories/pm/FileRepository';
import { CreatePageSchema } from '@/app-layer/schemas/pm/page.schemas';
import { readAttachmentFile } from '@/app-layer/usecases/pm/attachment';
import { storeCanvasContent } from '@/app-layer/usecases/pm/canvas-content-store';
import { setElectricalDesignSettings } from '@/app-layer/usecases/pm/electrical-design-settings';
import { readPackFiles } from '@/app-layer/usecases/pm/electrical-pack';
import { getElectricalPackPdf, packPdfJobId, requestElectricalPackPdf } from '@/app-layer/usecases/pm/electrical-pack-pdf';
import { fileElectricalPackPdf } from '@/app-layer/usecases/pm/electrical-pack-pdf-file';
import { checkUpload } from '@/app-layer/usecases/pm/file-check';
import { makeFileThumbnail } from '@/app-layer/usecases/pm/file-thumbnail';
import { finishUpload } from '@/app-layer/usecases/pm/file-upload';
import { fileGeneratedPdf } from '@/app-layer/usecases/pm/generated-file';
import { createPage, movePage } from '@/app-layer/usecases/pm/page';
import { filesOfPage, listPageAttachments, removePageAttachment, startPageUpload } from '@/app-layer/usecases/pm/page-attachment';
import { printPage } from '@/app-layer/usecases/pm/page-export';
import { createProject, setProjectArchived } from '@/app-layer/usecases/pm/project';
import { makeProjectPrivate, openPrivateProject } from '@/app-layer/usecases/pm/project-access';
import { createWorkItem, getWorkItem } from '@/app-layer/usecases/pm/work-item';
import { moveWorkItemToProject } from '@/app-layer/usecases/pm/work-item-moves';
import { runPmElectricalPackPdf } from '@/lib/modules/pm/jobs';
import type { CanvasPageKind } from '@/lib/pm/canvas/kind';
import { CANVAS_RECORDS_MAP, type CanvasRecord } from '@/lib/pm/canvas/schema';
import { runInPmReadContext } from '@/lib/pm/db-context';
import type { PageUploadTarget } from '@/lib/pm/files/attachments';
import { stagedUploadPath } from '@/lib/pm/files/config';
import { configuredFileStore } from '@/lib/pm/files/storage';
import { resetScannerHealthForTests, type ScanVerdict } from '@/lib/pm/files/scanner';

import { ELECTRICAL_RECORDS, IMAGE, IMAGE_ASSET, WORK_ITEM } from '../fixtures/pm-canvas/records';
import { prismaTestClient } from '../helpers/db';
import { makeChecklistWorld, type ChecklistWorld } from '../helpers/pm-checklist-world';
import { LocalClamd } from '../helpers/pm-files-clamd';
import { readPdf } from '../helpers/read-pdf';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const ENV = ['PM_FILES', 'CLAMAV_HOST', 'STORAGE_PROVIDER', 'APP_URL'] as const;
const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
const CLEAN: ScanVerdict = { kind: 'CLEAN', engine: 'test' };
const FOUND: ScanVerdict = { kind: 'FOUND', engine: 'test', signature: 'Test.Signature' };

const refused = (p: Promise<unknown>) => p.then(() => null, (e: { status?: number }) => e.status);

const stateOf = (records: ReadonlyArray<{ id: string }>) => {
    const doc = new Y.Doc();
    doc.transact(() => {
        for (const r of records) doc.getMap<unknown>(CANVAS_RECORDS_MAP).set(r.id, r);
    });
    return Y.encodeStateAsUpdate(doc);
};

describeFn("an electrical design's documentation pack", () => {
    const clamd = new LocalClamd();
    let w: ChecklistWorld;
    let picture: Buffer;
    const member = () => w.member();
    const system = () => buildTenantSystemJobContext({ tenantId: w.a, job: 'pm-file-check' });
    const turn = (enabled: boolean) => setElectricalDesignSettings(w.owner(), { enabled });
    const make = async (title: string, canvasKind: CanvasPageKind = 'ELECTRICAL_DESIGN', projectId = w.projectId) =>
        (await createPage(member(), CreatePageSchema.parse({ title, projectId, parentId: null, kind: 'CANVAS', canvasKind }))).id;
    const check = async (uploadId: string, verdict: ScanVerdict = CLEAN) => (await checkUpload(await system(), uploadId, { scanner: { scan: async () => verdict } })).outcome;

    /** Attach a file to the canvas; `verdict` null leaves it unchecked, and a clean picture gets its copies. */
    async function attach(pageId: string, target: PageUploadTarget, fileName: string, body: Buffer, verdict: ScanVerdict | null = CLEAN): Promise<string> {
        const { id } = await startPageUpload(member(), { pageId, target, fileName, byteCount: BigInt(body.length) });
        fs.mkdirSync(path.dirname(stagedUploadPath(id)), { recursive: true });
        fs.writeFileSync(stagedUploadPath(id), body);
        const { attachmentId } = await finishUpload(member(), id, { pageId });
        if (verdict) await check(id, verdict);
        const { storedFileId } = await prisma.attachment.findUniqueOrThrow({ where: { id: attachmentId! } });
        if (verdict === CLEAN && target === 'EMBEDDED') await makeFileThumbnail(await system(), storedFileId);
        return attachmentId!;
    }
    /** The fixture's drawing over one underlay an attachment. */
    const drawn = (pageId: string, underlays: readonly string[]) =>
        storeCanvasContent({
            tenantId: w.a,
            pageId,
            state: stateOf([
                ...ELECTRICAL_RECORDS,
                ...underlays.flatMap((id, i) => [
                    { ...IMAGE_ASSET, id: `asset:u${i}`, props: { ...IMAGE_ASSET.props, src: `islestone-file:${id}` } },
                    { ...IMAGE, id: `shape:u${i}`, index: `Z${i}`, props: { ...IMAGE.props, assetId: `asset:u${i}` } },
                ]),
            ]),
            auditFor: [],
        });
    const exports = async (entityId: string) => (await prisma.auditLog.findMany({ where: { tenantId: w.a, action: 'PAGE_EXPORTED', entityId }, orderBy: { createdAt: 'asc' } })).map((e) => (e.metadataJson as { format?: string }).format);

    beforeAll(async () => {
        process.env.PM_FILES = '1';
        process.env.STORAGE_PROVIDER = 'local';
        process.env.CLAMAV_HOST = `127.0.0.1:${await clamd.start()}`;
        resetScannerHealthForTests();
        process.env.APP_URL = 'http://localhost:3000';
        picture = await sharp({ create: { width: 640, height: 480, channels: 3, background: '#aa5500' } }).png().toBuffer();
        w = await makeChecklistWorld(prisma, 'epack');
        await turn(true);
    });

    beforeEach(() => {
        mockQueued.length = 0;
    });

    afterAll(async () => {
        await clamd.stop();
        for (const k of ENV) {
            if (saved[k] === undefined) delete process.env[k];
            else process.env[k] = saved[k];
        }
        const both = { in: [w.a, w.b] };
        await prisma.attachment.deleteMany({ where: { tenantId: both } });
        await prisma.fileUpload.deleteMany({ where: { tenantId: both } });
        await prisma.storedFile.deleteMany({ where: { tenantId: both } });
        await prisma.storedFileRemoval.deleteMany({ where: { tenantId: both } });
        await w.end();
        await prisma.$disconnect();
        fs.rmSync(ROOT, { recursive: true, force: true });
    });

    it("prints the canvas's files and underlays beside the drawing, each underlay with why it is not drawn, and is recorded as the pack", async () => {
        const id = await make('Roof A');
        await attach(id, 'LISTED', 'INV1 datasheet.txt', Buffer.from('Rated AC power 5 kW'));
        const roof = await attach(id, 'EMBEDDED', 'roof.png', picture);
        const survey = await attach(id, 'EMBEDDED', 'survey.png', picture, FOUND);
        const site = await attach(id, 'EMBEDDED', 'site.png', picture, null);
        await drawn(id, [roof, survey, site]);

        const { electrical } = await printPage(w.viewer(), id, { pack: true });
        expect(electrical!.pack!.datasheets).toEqual([{ name: 'INV1 datasheet.txt', bytes: 19, sha256: expect.stringMatching(/^[0-9a-f]{64}$/), state: 'available' }]);
        expect(electrical!.pack!.underlays.map((u) => [u.name, u.state])).toEqual([['roof.png', 'drawn'], ['survey.png', 'held'], ['site.png', 'checking']]);
        expect((await printPage(w.viewer(), id)).electrical!.pack).toBeNull();
        expect(await exports(id)).toEqual(['pack', 'print']);
        await expect(printPage(w.outsider(), id, { pack: true })).rejects.toMatchObject({ status: 404 });
    });

    it("reads no other canvas's image, and no listed file, for an underlay that names one", async () => {
        const [id, other] = [await make('Roof C'), await make('Roof D')];
        const own = await attach(id, 'EMBEDDED', 'own.png', picture);
        const theirs = await attach(other, 'EMBEDDED', 'theirs.png', picture);
        const listed = await attach(id, 'LISTED', 'notes.txt', Buffer.from('notes'));
        const records = [own, theirs, listed].flatMap((a, i) => [
            { ...IMAGE_ASSET, id: `asset:u${i}`, props: { ...IMAGE_ASSET.props, src: `islestone-file:${a}` } },
            { ...IMAGE, id: `shape:u${i}`, index: `Z${i}`, props: { ...IMAGE.props, assetId: `asset:u${i}` } },
        ]) as unknown as CanvasRecord[];
        const { datasheets, underlayRows } = await runInPmReadContext(w.viewer(), (db) => readPackFiles(db, w.viewer(), id, records));
        expect([...underlayRows.keys()]).toEqual([own]);
        expect(datasheets.map((d) => d.name)).toEqual(['notes.txt']);
    });

    it('prints a whiteboard, and an electrical design while the setting is off, as without it', async () => {
        const board = await make('Board', 'WHITEBOARD');
        const design = await make('Roof B');
        await turn(false);
        expect([(await printPage(w.viewer(), board, { pack: true })).electrical, (await printPage(w.viewer(), design, { pack: true })).electrical]).toEqual([null, null]);
        await turn(true);
        expect([await exports(board), await exports(design)]).toEqual([['print'], ['print']]);
    });

    describe('as a PDF', () => {
        const JOB = 'pm-electrical-pack-pdf';
        const pdfsOf = (pageId: string) => prisma.attachment.findMany({ where: { pageId, placement: 'GENERATED' }, orderBy: { createdAt: 'asc' }, include: { storedFile: true } });
        /** Run the job as `userId`; throws unless it filed one. */
        async function filed(pageId: string, userId = member().userId) {
            const outcome = await runPmElectricalPackPdf({ tenantId: w.a, pageId, requestedByUserId: userId });
            if (outcome?.outcome !== 'FILED') throw new Error(`not filed: ${outcome?.outcome}`);
            return outcome;
        }

        it('is asked for by a person who may change the canvas, once a canvas, and recorded as an export', async () => {
            const id = await make('Asked');
            expect(await getElectricalPackPdf(member(), id)).toEqual({ pdf: null, stale: false, viewer: { request: true } });
            expect(await getElectricalPackPdf(w.viewer(), id)).toEqual({ pdf: null, stale: false, viewer: { request: false } });
            await requestElectricalPackPdf(member(), id);
            expect(mockQueued).toEqual([{ name: JOB, payload: { tenantId: w.a, pageId: id, requestedByUserId: member().userId }, jobId: packPdfJobId(id) }]);
            expect(await exports(id)).toEqual(['pdf']);

            await expect(requestElectricalPackPdf(w.viewer(), id)).rejects.toMatchObject({ status: 403 });
            await expect(requestElectricalPackPdf({ ...member(), apiKeyId: 'key-1' }, id)).rejects.toMatchObject({ status: 403 });
            await expect(requestElectricalPackPdf(w.outsider(), id)).rejects.toMatchObject({ status: 404 });
            await expect(getElectricalPackPdf(w.outsider(), id)).rejects.toMatchObject({ status: 404 });
            const board = await make('Asked board', 'WHITEBOARD');
            await expect(requestElectricalPackPdf(member(), board)).rejects.toMatchObject({ status: 404, details: { reason: 'NOT_ELECTRICAL_DESIGN' } });
            expect(mockQueued).toHaveLength(1);
        });

        it('is refused while the setting is off or the project is archived, when it is drawn too', async () => {
            const id = await make('Closed');
            await turn(false);
            await expect(requestElectricalPackPdf(member(), id)).rejects.toMatchObject({ status: 409, details: { reason: 'ELECTRICAL_DESIGN_OFF' } });
            expect(await fileElectricalPackPdf(member(), id)).toEqual({ outcome: 'SETTING_OFF' });
            await turn(true);
            await setProjectArchived(w.owner(), w.projectId, true);
            await expect(requestElectricalPackPdf(member(), id)).rejects.toMatchObject({ status: 409, details: { reason: 'PROJECT_ARCHIVED' } });
            expect((await getElectricalPackPdf(member(), id)).viewer).toEqual({ request: false });
            expect(await fileElectricalPackPdf(member(), id)).toEqual({ outcome: 'ARCHIVED' });
            await setProjectArchived(w.owner(), w.projectId, false);
            // Whoever asked may no longer: a reader, and a person who is no member.
            expect(await fileElectricalPackPdf(w.viewer(), id)).toEqual({ outcome: 'REFUSED' });
            expect(await runPmElectricalPackPdf({ tenantId: w.a, pageId: id, requestedByUserId: w.outsider().userId })).toEqual({ outcome: 'REFUSED' });
            expect(await pdfsOf(id)).toEqual([]);
        });

        it('is drawn with its underlay, checked like an upload, read through its canvas and taken away by nobody', async () => {
            const id = await make('Roof E');
            await attach(id, 'LISTED', 'INV1 datasheet.txt', Buffer.from('Rated AC power 5 kW'));
            const roof = await attach(id, 'EMBEDDED', 'roof.png', picture);
            await drawn(id, [roof]);
            const made = await filed(id);
            expect(mockQueued.filter((q) => q.name === 'pm-file-check').at(-1)?.payload).toEqual({ tenantId: w.a, uploadId: made.uploadId });
            expect(await getElectricalPackPdf(w.viewer(), id)).toMatchObject({ pdf: { id: made.attachmentId, state: 'checking', generated: true, removable: false }, stale: false });
            expect(await check(made.uploadId)).toBe('CLEAN');
            expect((await getElectricalPackPdf(w.viewer(), id)).pdf).toMatchObject({ state: 'available', preview: 'pdf', fileName: 'Roof E – documentation pack.pdf' });

            const [row] = await pdfsOf(id);
            const bytes = fs.readFileSync(path.join(ROOT, 'store', row!.storedFile.storageKey!));
            const text = (await readPdf(bytes)).text.replace(/\s+/g, '');
            expect(['Single-linediagram', 'INV1datasheet.txt', 'roof.png', 'INV1'].filter((x) => !text.includes(x))).toEqual([]);
            expect(text).not.toMatch(/confidential|compliance/i); // often made for a client (#6818)
            expect(bytes.toString('latin1')).toMatch(/\/Subtype\s*\/Image/);

            const list = await listPageAttachments(member(), id);
            expect([...list.attachments, ...list.embedded].map((a) => a.fileName)).toEqual(['INV1 datasheet.txt', 'roof.png']);
            await expect(removePageAttachment(member(), id, made.attachmentId)).rejects.toMatchObject({ status: 409, details: { reason: 'ATTACHMENT_GENERATED' } });
            await expect(readAttachmentFile(w.viewer(), made.attachmentId, 'download', filesOfPage(id))).resolves.toBeDefined();
            await expect(readAttachmentFile(member(), made.attachmentId, 'download', filesOfPage(await make('Roof F')))).rejects.toMatchObject({ status: 404 });
            await expect(readAttachmentFile(w.outsider(), made.attachmentId, 'download', filesOfPage(id))).rejects.toMatchObject({ status: 404 });
        });

        it('held by the check, is made again: nobody is offered to let it out', async () => {
            const id = await make('Roof J');
            const made = await filed(id);
            expect(await check(made.uploadId, FOUND)).toBe('QUARANTINED');
            expect(await getElectricalPackPdf(w.owner(), id)).toMatchObject({ pdf: { id: made.attachmentId, state: 'quarantined', allowable: false, recheckable: false }, viewer: { request: true } });
        });

        it('takes the place of the last, and is stale once the drawing or an underlay changes', async () => {
            const id = await make('Roof G');
            const roof = await attach(id, 'EMBEDDED', 'roof.png', picture);
            await drawn(id, [roof]);
            const first = await filed(id);
            expect((await getElectricalPackPdf(member(), id)).stale).toBe(false);
            await drawn(id, []);
            expect((await getElectricalPackPdf(member(), id)).stale).toBe(true);
            await drawn(id, [roof]);
            const second = await filed(id);
            expect((await pdfsOf(id)).map((p) => [p.id, p.deletedAt !== null])).toEqual([[first.attachmentId, true], [second.attachmentId, false]]);
            expect(await getElectricalPackPdf(member(), id)).toMatchObject({ pdf: { id: second.attachmentId }, stale: false });
            await prisma.attachment.update({ where: { id: roof }, data: { deletedAt: new Date(), deletionId: randomUUID() } });
            expect((await getElectricalPackPdf(member(), id)).stale).toBe(true);
            expect(await w.audits(id, 'ELECTRICAL_PACK_PDF_FILED')).toBe(2);
        });

        it('names no work item of a project that is closed to somebody who reads the canvas, whoever made it', async () => {
            const secret = (await createProject(w.owner(), { teamId: w.teamId, name: 'Tender', keyPrefix: 'TND' })).id;
            await prisma.projectMember.create({ data: { tenantId: w.a, projectId: secret, userId: w.users.max!, addedById: w.users.max! } });
            await prisma.project.update({ where: { id: secret }, data: { isPrivate: true } });
            const own = await createWorkItem(member(), { projectId: w.projectId, typeId: w.typeId, title: 'Mount the inverter' } as never);
            const hidden = await createWorkItem(member(), { projectId: secret, typeId: w.typeId, title: 'Outbid them' } as never);
            const shapes = [own.id, hidden.id].map((workItemId, i) => ({ ...WORK_ITEM, id: `shape:wi${i}`, index: `Y${i}`, x: 100 + i * 300, props: { ...WORK_ITEM.props, workItemId } }));
            const printed = async (projectId: string) => {
                const id = await make('Roof K', 'ELECTRICAL_DESIGN', projectId);
                await storeCanvasContent({ tenantId: w.a, pageId: id, state: stateOf([...ELECTRICAL_RECORDS, ...shapes]), auditFor: [] });
                await filed(id, w.users.max!);
                const [row] = await pdfsOf(id);
                const staged = await prisma.fileUpload.findFirstOrThrow({ where: { storedFileId: row!.storedFileId } });
                return (await readPdf(fs.readFileSync(stagedUploadPath(staged.id)))).text.replace(/\s+/g, '');
            };
            const text = await printed(w.projectId);
            // Vic reads the canvas and its PDF, and is not in "Tender".
            expect([await refused(getWorkItem(w.viewer(), hidden.id)), text.includes('DEP-'), text.includes('Mounttheinverter'), text.includes('TND-'), text.includes('Outbidthem')]).toEqual([404, true, true, false, false]);
            // A canvas of "Tender" itself is read by those in it, and names both.
            const theirs = await printed(secret);
            expect(['DEP-', 'TND-', 'Outbidthem'].map((words) => theirs.includes(words))).toEqual([true, true, true]);
        });

        describe('once somebody who reads the canvas may not be told of what it names', () => {
            const max = () => w.users.max!;
            const project = async (name: string, keyPrefix: string) => (await createProject(w.owner(), { teamId: w.teamId, name, keyPrefix })).id;
            const item = (projectId: string, title: string) => createWorkItem(member(), { projectId, typeId: w.typeId, title } as never);
            /** A canvas of `projectId` that names the item, with its PDF. */
            async function naming(projectId: string, workItemId: string) {
                const id = await make('Roof L', 'ELECTRICAL_DESIGN', projectId);
                await storeCanvasContent({ tenantId: w.a, pageId: id, state: stateOf([...ELECTRICAL_RECORDS, { ...WORK_ITEM, id: 'shape:wi', index: 'Y0', props: { ...WORK_ITEM.props, workItemId } }]), auditFor: [] });
                const made = await filed(id);
                expect(await check(made.uploadId)).toBe('CLEAN');
                return { id, pdf: made.attachmentId };
            }
            const given = async (ctx: RequestContext, { id, pdf }: { id: string; pdf: string }) => {
                const { pdf: shown, withheld, stale } = await getElectricalPackPdf(ctx, id);
                const bytes = await readAttachmentFile(ctx, pdf, 'download', filesOfPage(id)).then(() => 200, (e: { status?: number }) => e.status);
                return { shown: shown?.id ?? null, withheld, stale, bytes };
            };
            const whole = ({ pdf }: { pdf: string }) => ({ shown: pdf, withheld: undefined, stale: false, bytes: 200 });
            const NOBODY = { shown: null, withheld: true, stale: false, bytes: 404 };

            it('is given to nobody when the canvas leaves the private project, and names nothing of it when it is made again', async () => {
                const from = await project('Bid', 'BID');
                await makeProjectPrivate(w.owner(), from, { userIds: [max()] });
                const canvas = await naming(from, (await item(from, 'Undercut them')).id);
                expect(await given(member(), canvas)).toEqual(whole(canvas));
                await movePage(member(), canvas.id, { projectId: w.projectId, parentId: null, confirmWhoSees: true });
                expect([await given(w.viewer(), canvas), await given(member(), canvas), await given(w.owner(), canvas)]).toEqual([NOBODY, NOBODY, NOBODY]);
                const again = await filed(canvas.id);
                await check(again.uploadId);
                expect(await given(w.viewer(), { id: canvas.id, pdf: again.attachmentId })).toEqual(whole({ pdf: again.attachmentId }));
            });

            it('nor when a project it names is made private, or the item moves into one; opened again, it is given back', async () => {
                const [closes, closed] = [await project('Annex', 'ANX'), await project('Vault', 'VLT')];
                const [first, second] = [await item(closes, 'Move the meter'), await item(closes, 'Second meter')];
                await makeProjectPrivate(w.owner(), closed, { userIds: [max()] });
                const [one, two] = [await naming(w.projectId, first.id), await naming(w.projectId, second.id)];
                expect([await given(w.viewer(), one), await given(w.viewer(), two)]).toEqual([whole(one), whole(two)]);
                await moveWorkItemToProject(member(), second.id, { projectId: closed, confirmWhoSees: true });
                expect([await given(w.viewer(), one), await given(w.viewer(), two)]).toEqual([whole(one), NOBODY]);
                await makeProjectPrivate(w.owner(), closes, { userIds: [max()] });
                expect(await given(w.viewer(), one)).toEqual(NOBODY);
                await openPrivateProject(w.owner(), closes);
                expect(await given(w.viewer(), one)).toEqual(whole(one));
            });

            it('nor when it does not say what it names and some project is private; to a guest never', async () => {
                const canvas = await naming(w.projectId, (await item(w.projectId, 'Label the board')).id);
                expect(await given(w.viewer(), canvas)).toEqual(whole(canvas));
                await prisma.tenantGuestSettings.upsert({ where: { tenantId: w.a }, create: { tenantId: w.a, guestsOn: true, levels: ['READ'] }, update: { guestsOn: true, levels: ['READ'] } });
                await w.addUser('gus', 'PROJECT_GUEST');
                await prisma.projectMember.create({ data: { tenantId: w.a, projectId: w.projectId, userId: w.users.gus!, addedById: w.users.owner!, guestLevel: 'READ' } });
                const guest = { ...w.as('gus', 'VIEWER', 'PROJECT_GUEST'), projectGuest: { needs: 'READ' as const } };
                expect((await listPageAttachments(guest, canvas.id)).attachments).toEqual([]);
                expect(await refused(readAttachmentFile(guest, canvas.pdf, 'download', filesOfPage(canvas.id)))).toBe(404);

                await prisma.attachment.update({ where: { id: canvas.pdf }, data: { packSourceJson: { savedAt: null, drawn: [], waiting: [] } } });
                expect(await given(w.viewer(), canvas)).toEqual(NOBODY);
                await prisma.project.updateMany({ where: { tenantId: w.a }, data: { isPrivate: false } });
                expect((await given(w.viewer(), canvas)).bytes).toBe(200);
            });
        });

        it('leaves no bytes behind when nothing is filed, or when filing fails', async () => {
            const id = await make('Roof I');
            const staged = () => fs.readdirSync(path.join(ROOT, 'staging')).sort();
            const before = staged();
            const store = configuredFileStore()!;
            expect(await fileGeneratedPdf(member(), store, Buffer.from('%PDF-1.7'), async () => 'nothing due')).toBe('nothing due');
            const failing = fileGeneratedPdf(member(), store, Buffer.from('%PDF-1.7'), async (_db, file) => {
                await file({ parent: 'PAGE', place: onPage(id), fileName: 'x.pdf', replacedId: null, at: new Date() });
                throw new Error('after filing');
            });
            await expect(failing).rejects.toThrow('after filing');
            expect(staged()).toEqual(before);
            expect(await pdfsOf(id)).toEqual([]);
        });

        it('is one live PDF a canvas for any writer', async () => {
            const id = await make('Roof H');
            const { attachmentId } = await filed(id);
            const { id: _id, createdAt: _at, packSourceJson: _source, ...row } = await prisma.attachment.findUniqueOrThrow({ where: { id: attachmentId } });
            await expect(prisma.attachment.create({ data: row })).rejects.toThrow(/Attachment_one_live_generated_per_page|Unique constraint/);
            await expect(prisma.attachment.create({ data: { ...row, placement: 'LISTED', packSourceJson: { savedAt: null, drawn: [], waiting: [] } } })).rejects.toThrow(/Attachment_pack_source_page_pdf/);
        });
    });
});
