/**
 * The documentation pack of an electrical design (Islestone module A34h), against a
 * real database as `app_user`, with Platform's local store in a temporary directory
 * and the job queue captured:
 *
 *   - its print view reads the drawing, the canvas's listed files as its datasheets
 *     and each underlay's own file, drawn only once it has a checked preview copy,
 *     and is recorded as an export of its own; a whiteboard, and an electrical
 *     design while the setting is off, print as they do without it.
 *
 * Islestone's `tests/integration/electrical-pack-pdf.test.ts` (sub-phase 4.6g; its
 * owner decisions 408 and 593), same licensor.
 */
import type { PrismaClient } from '@prisma/client';
import fs from 'fs';
import os from 'os';
import path from 'path';
import sharp from 'sharp';
import * as Y from 'yjs';

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-pack-'));
// Platform's local store reads its root once, when it is loaded.
process.env.FILE_STORAGE_ROOT = path.join(ROOT, 'store');
process.env.PM_FILE_UPLOAD_STAGING_PATH = path.join(ROOT, 'staging');

const mockQueued: Array<{ name: string; payload: Record<string, unknown> }> = [];
jest.mock('@/app-layer/jobs/queue', () => ({
    enqueue: async (name: string, payload: Record<string, unknown>) => {
        mockQueued.push({ name, payload });
        return { id: 'job' };
    },
}));

import { buildTenantSystemJobContext } from '@/app-layer/context-system';
import { CreatePageSchema } from '@/app-layer/schemas/pm/page.schemas';
import { storeCanvasContent } from '@/app-layer/usecases/pm/canvas-content-store';
import { setElectricalDesignSettings } from '@/app-layer/usecases/pm/electrical-design-settings';
import { readPackFiles } from '@/app-layer/usecases/pm/electrical-pack';
import { checkUpload } from '@/app-layer/usecases/pm/file-check';
import { makeFileThumbnail } from '@/app-layer/usecases/pm/file-thumbnail';
import { finishUpload } from '@/app-layer/usecases/pm/file-upload';
import { createPage } from '@/app-layer/usecases/pm/page';
import { startPageUpload } from '@/app-layer/usecases/pm/page-attachment';
import { printPage } from '@/app-layer/usecases/pm/page-export';
import type { CanvasPageKind } from '@/lib/pm/canvas/kind';
import { CANVAS_RECORDS_MAP, type CanvasRecord } from '@/lib/pm/canvas/schema';
import { runInPmReadContext } from '@/lib/pm/db-context';
import type { PageUploadTarget } from '@/lib/pm/files/attachments';
import { stagedUploadPath } from '@/lib/pm/files/config';
import { resetScannerHealthForTests, type ScanVerdict } from '@/lib/pm/files/scanner';

import { ELECTRICAL_RECORDS, IMAGE, IMAGE_ASSET } from '../fixtures/pm-canvas/records';
import { prismaTestClient } from '../helpers/db';
import { makeChecklistWorld, type ChecklistWorld } from '../helpers/pm-checklist-world';
import { LocalClamd } from '../helpers/pm-files-clamd';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const ENV = ['PM_FILES', 'CLAMAV_HOST', 'STORAGE_PROVIDER', 'APP_URL'] as const;
const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
const CLEAN: ScanVerdict = { kind: 'CLEAN', engine: 'test' };
const FOUND: ScanVerdict = { kind: 'FOUND', engine: 'test', signature: 'Test.Signature' };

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
    const make = async (title: string, canvasKind: CanvasPageKind = 'ELECTRICAL_DESIGN') =>
        (await createPage(member(), CreatePageSchema.parse({ title, projectId: w.projectId, parentId: null, kind: 'CANVAS', canvasKind }))).id;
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
});
