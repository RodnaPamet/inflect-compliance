/**
 * The files of items and comments, read, downloaded and removed (Islestone
 * module A31b), against a real database as `app_user`, with Platform's local
 * store in a temporary directory, an answering scanner and the job queue
 * captured:
 *
 *   - what a list says of each file, and where the reader may attach;
 *   - downloads: audited, a redirect to a link of five minutes, a person's
 *     token; previews: an image's stripped copy, a PDF, streamed in a sandbox;
 *     a file being checked and a held one, to every role;
 *   - a file whose item or comment the reader does not see is a 404;
 *   - a comment's files: all or none, the author's own, gone with the comment;
 *   - removals, the bells, the thumbnail's copies, the lists' count, a member
 *     who left, the deployment's switch, two-workspace isolation.
 *
 * Islestone's `tests/integration/attachments-api.test.ts` (sub-phase 4.4b; its
 * ADR 0017 and owner decisions 452 to 463 and 517), same licensor.
 */
import { PrismaClient, type Role } from '@prisma/client';
import { createHash, randomUUID } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { Readable } from 'stream';
import { NextRequest } from 'next/server';
import sharp from 'sharp';

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-attachments-'));
// Platform's local store reads its root once, when it is loaded.
process.env.FILE_STORAGE_ROOT = path.join(ROOT, 'store');
process.env.PM_FILE_UPLOAD_STAGING_PATH = path.join(ROOT, 'staging');

const mockSession = jest.fn();
jest.mock('@/lib/auth', () => ({ __esModule: true, ...jest.requireActual('@/lib/auth'), getSessionOrThrow: (...a: unknown[]) => mockSession(...a) }));
const mockQueued: Array<{ name: string; data: Record<string, string> }> = [];
jest.mock('@/app-layer/jobs/queue', () => ({
    enqueue: async (name: string, data: Record<string, string>) => {
        mockQueued.push({ name, data });
        return { id: `job-${mockQueued.length}` };
    },
}));

import { buildTenantSystemJobContext } from '@/app-layer/context-system';
import type { RequestContext } from '@/app-layer/types';
import { listWorkItemAttachments, readAttachmentFile } from '@/app-layer/usecases/pm/attachment';
import { checkUpload } from '@/app-layer/usecases/pm/file-check';
import { setFileSettings } from '@/app-layer/usecases/pm/file-settings';
import { PREVIEW_EDGE_PX, THUMBNAIL_EDGE_PX, makeFileThumbnail } from '@/app-layer/usecases/pm/file-thumbnail';
import { finishUpload, startUpload } from '@/app-layer/usecases/pm/file-upload';
import { createProject, setProjectArchived } from '@/app-layer/usecases/pm/project';
import { createTeam } from '@/app-layer/usecases/pm/team';
import { createWorkItem, deleteWorkItem, listWorkItems } from '@/app-layer/usecases/pm/work-item';
import { addComment, addWatcher, deleteComment, listComments } from '@/app-layer/usecases/pm/work-item-collab';
import { getWorkItemRows } from '@/app-layer/usecases/pm/work-item-rows';
import { workItemAffordances } from '@/app-layer/usecases/pm/work-item-views';
import { listWorkItemTypes } from '@/app-layer/usecases/pm/work-item-type';
import { verifyAuditChain } from '@/lib/audit';
import { runPmFileThumbnail } from '@/lib/modules/pm/jobs';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { stagedUploadPath } from '@/lib/pm/files/config';
import { createDownloadToken } from '@/lib/pm/files/download-token';
import { resetScannerHealthForTests, type ScanVerdict } from '@/lib/pm/files/scanner';
import { hashForLookup } from '@/lib/security/encryption';
import { resetStorageProvider } from '@/lib/storage';

import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { LocalClamd } from '../helpers/pm-files-clamd';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const A = `pm-att-a-${SUITE}`;
const B = `pm-att-b-${SUITE}`;
const TENANTS = [A, B];
const ORG = `pm-att-org-${SUITE}`;
const APP = 'http://localhost:3000';
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n', 'latin1');

const ENV = ['MODULE_PREVIEW_PM_TENANTS', 'PM_FILES', 'CLAMAV_HOST', 'STORAGE_PROVIDER', 'S3_BUCKET', 'RATE_LIMIT_ENABLED'] as const;
const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));

const users: Record<string, string> = {};
const contexts: Record<string, RequestContext> = {};
const ids: Record<string, string> = {};
let orgId = '';

/** The error's `details.reason`, or its status and message. */
async function reasonOf(p: Promise<unknown>): Promise<string> {
    try {
        await p;
    } catch (err) {
        const e = err as { details?: { reason?: string }; status?: number; message?: string };
        return e.details?.reason ?? `${e.status ?? ''} ${e.message ?? ''}`.trim();
    }
    return 'no error';
}

describeFn("the PM module's attachments", () => {
    const clamd = new LocalClamd();
    const ctx = (key: string): RequestContext => ({ ...contexts[key]!, requestId: `${SUITE}-${randomUUID()}` });
    const system = (tenantId = A) => buildTenantSystemJobContext({ tenantId, job: 'pm-file-check' });

    async function mk(key: string, pmRole: string, inflectRole: Role, tenantId: string): Promise<void> {
        const email = `pm-att-${key}-${SUITE}@example.com`;
        users[key] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: key } })).id;
        await prisma.tenantMembership.create({ data: { tenantId, userId: users[key]!, role: inflectRole } });
        await prisma.tenantModuleRole.create({ data: { tenantId, userId: users[key]!, module: 'PM', role: pmRole as never } });
        const moduleRoles = { PM: pmRole };
        contexts[key] = makeRequestContext(inflectRole, {
            tenantId,
            tenantSlug: tenantId,
            userId: users[key],
            heldModules: ['PM'],
            moduleRoles,
            appPermissions: withModuleRoles(getPermissionsForRole(inflectRole), moduleRoles as never),
        });
    }

    const CLEAN: ScanVerdict = { kind: 'CLEAN', engine: 'test' };
    const FOUND: ScanVerdict = { kind: 'FOUND', engine: 'test', signature: 'Test.Signature' };

    /** A file uploaded by `key`, not checked yet. */
    async function uploaded(bytes: Buffer, fileName: string, { key = 'meg', item = ids.item!, parent = 'WORK_ITEM' }: { key?: string; item?: string; parent?: 'WORK_ITEM' | 'COMMENT' } = {}): Promise<string> {
        const upload = await startUpload(ctx(key), { parent, workItemId: item, fileName, byteCount: BigInt(bytes.length) });
        fs.mkdirSync(path.dirname(stagedUploadPath(upload.id)), { recursive: true });
        fs.writeFileSync(stagedUploadPath(upload.id), bytes);
        await finishUpload(ctx(key), upload.id);
        return upload.id;
    }
    const check = async (uploadId: string, verdict: ScanVerdict = CLEAN, tenantId = A) => (await checkUpload(await system(tenantId), uploadId, { scanner: { scan: async () => verdict } })).outcome;
    const storedFileOf = async (uploadId: string) => (await prisma.fileUpload.findUniqueOrThrow({ where: { id: uploadId } })).storedFileId!;
    const attachmentOf = async (uploadId: string) => (await prisma.attachment.findFirstOrThrow({ where: { storedFileId: await storedFileOf(uploadId) } })).id;
    /** Uploaded, checked and attached: its attachment's id. */
    async function attached(bytes: Buffer, fileName: string, opts: Parameters<typeof uploaded>[2] = {}, verdict: ScanVerdict = CLEAN): Promise<string> {
        const id = await uploaded(bytes, fileName, opts);
        await check(id, verdict);
        return attachmentOf(id);
    }

    /** `GET` of a file route, as the signed-in person. */
    async function get(key: string, attachmentId: string, query = '', content = false): Promise<Response> {
        const tenantSlug = contexts[key]!.tenantId;
        mockSession.mockResolvedValue({ userId: users[key], tenantId: tenantSlug, email: '', role: 'READER', membershipTenantIds: [tenantSlug], mfaPendingTenantIds: [] });
        const req = new NextRequest(`${APP}/api/t/${tenantSlug}/pm/files/${attachmentId}${content ? '/content' : ''}${query}`);
        const route = content ? await import('@/app/api/t/[tenantSlug]/pm/files/[attachmentId]/content/route') : await import('@/app/api/t/[tenantSlug]/pm/files/[attachmentId]/route');
        return route.GET(req, { params: Promise.resolve({ tenantSlug, attachmentId }) });
    }
    async function remove(key: string, attachmentId: string, commentId?: string, item = ids.item!): Promise<Response> {
        const tenantSlug = contexts[key]!.tenantId;
        mockSession.mockResolvedValue({ userId: users[key], tenantId: tenantSlug, email: '', role: 'READER', membershipTenantIds: [tenantSlug], mfaPendingTenantIds: [] });
        const req = new NextRequest(`${APP}/api/t/${tenantSlug}/pm/x`, { method: 'DELETE' });
        if (commentId) {
            const route = await import('@/app/api/t/[tenantSlug]/pm/work-items/[workItemId]/comments/[commentId]/attachments/[attachmentId]/route');
            return route.DELETE(req, { params: Promise.resolve({ tenantSlug, workItemId: item, commentId, attachmentId }) });
        }
        const route = await import('@/app/api/t/[tenantSlug]/pm/work-items/[workItemId]/attachments/[attachmentId]/route');
        return route.DELETE(req, { params: Promise.resolve({ tenantSlug, workItemId: item, attachmentId }) });
    }
    const reasonIn = async (r: Response) => ({ status: r.status, reason: ((await r.json()) as { error?: { details?: { reason?: string } } }).error?.details?.reason });
    const audits = (action: string, entityId?: string) => prisma.auditLog.findMany({ where: { tenantId: A, action, ...(entityId ? { entityId } : {}) }, orderBy: { createdAt: 'asc' } });
    const item = async (title: string, key = 'owner', tag = 'a') => (await createWorkItem(ctx(key), { projectId: ids[`${tag}:project`]!, typeId: ids[`${tag}:type`]!, title } as never)).id;
    const nameOf = (userId: string) => Object.keys(users).find((k) => users[k] === userId) ?? userId;
    /** Every bell of A, as `person: TYPE message`, then none. */
    async function rung(): Promise<string[]> {
        const rows = await prisma.notification.findMany({ where: { tenantId: A } });
        await prisma.notification.deleteMany({ where: { tenantId: A } });
        return rows.map((r) => `${nameOf(r.userId)}: ${r.type} ${r.message}`).sort();
    }
    const photo = (width: number, height: number) =>
        sharp({ create: { width, height, channels: 3, background: { r: 200, g: 40, b: 40 } } })
            .withMetadata({ orientation: 6 })
            .withExifMerge({ IFD0: { Copyright: 'SECRET-EXIF' } })
            .jpeg()
            .toBuffer();

    beforeAll(async () => {
        process.env.MODULE_PREVIEW_PM_TENANTS = TENANTS.join(',');
        process.env.PM_FILES = '1';
        process.env.STORAGE_PROVIDER = 'local';
        process.env.CLAMAV_HOST = `127.0.0.1:${await clamd.start()}`;
        process.env.RATE_LIMIT_ENABLED = '0';
        resetScannerHealthForTests();
        orgId = (await prisma.organization.create({ data: { name: ORG, slug: ORG } })).id;
        for (const t of TENANTS) await prisma.tenant.create({ data: { id: t, name: t, slug: t, organizationId: orgId } });
        await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
        await mk('owner', 'OWNER', 'OWNER', A);
        await mk('meg', 'MEMBER', 'EDITOR', A);
        await mk('otto', 'MEMBER', 'EDITOR', A);
        await mk('leo', 'MEMBER', 'EDITOR', A);
        await mk('vic', 'VIEWER', 'READER', A);
        await mk('ownerB', 'OWNER', 'OWNER', B);
        for (const [key, tag] of [['owner', 'a'], ['ownerB', 'b']] as const) {
            const team = await createTeam(ctx(key), { name: 'Files' });
            ids[`${tag}:project`] = (await createProject(ctx(key), { teamId: team.id, name: 'Files', keyPrefix: `ATT${tag.toUpperCase()}` })).id;
            ids[`${tag}:type`] = (await listWorkItemTypes(ctx(key)))[0]!.id;
        }
        ids.item = await item('Has files');
        ids.itemB = await item('Has files', 'ownerB', 'b');
    });

    beforeEach(async () => {
        await prisma.notification.deleteMany({ where: { tenantId: A } });
        mockQueued.length = 0;
    });

    afterAll(async () => {
        await clamd.stop();
        for (const k of ENV) {
            if (saved[k] === undefined) delete process.env[k];
            else process.env[k] = saved[k];
        }
        await deleteAuditRowsForTenants(prisma, TENANTS);
        await prisma.tenant.updateMany({ where: { id: { in: TENANTS } }, data: { deletedAt: new Date() } });
        await prisma.tenantModuleRole.deleteMany({ where: { tenantId: { in: TENANTS } } });
        await prisma.notification.deleteMany({ where: { tenantId: { in: TENANTS } } });
        await prisma.workItem.deleteMany({ where: { tenantId: { in: TENANTS } } });
        await prisma.fileUpload.deleteMany({ where: { tenantId: { in: TENANTS } } });
        await prisma.storedFile.deleteMany({ where: { tenantId: { in: TENANTS } } });
        await prisma.storedFileRemoval.deleteMany({ where: { tenantId: { in: TENANTS } } });
        await prisma.tenantMembership.deleteMany({ where: { tenantId: { in: TENANTS } } });
        await prisma.tenant.deleteMany({ where: { id: { in: TENANTS } } });
        await deleteOrgAuditRowsForOrganizations(prisma, [orgId]);
        await prisma.organization.deleteMany({ where: { id: orgId } });
        await deleteAuditRowsForUsers(prisma, Object.values(users));
        await prisma.user.deleteMany({ where: { id: { in: Object.values(users) } } });
        await prisma.$disconnect();
        fs.rmSync(ROOT, { recursive: true, force: true });
    });

    describe("an item's files", () => {
        it('says each file as the reader may use it, and where they may attach', async () => {
            const at = await item('Lists');
            const pending = await uploaded(PDF, 'чака.pdf', { item: at });
            const list = async (key: string) => listWorkItemAttachments(ctx(key), at);
            expect((await list('vic')).attachments).toEqual([
                { id: await attachmentOf(pending), fileName: 'чака.pdf', byteCount: PDF.length, state: 'checking', preview: null, thumbnail: false, imageWidth: null, imageHeight: null, createdAt: expect.any(String), createdBy: { id: users.meg, name: 'meg' }, removable: false, allowed: false, allowable: false, recheckable: false },
            ]);
            await check(pending);
            await attached(PDF, 'лош.pdf', { item: at }, FOUND);
            const mine = await list('meg');
            expect(mine.attachments.map((a) => [a.fileName, a.state, a.preview, a.removable])).toEqual([
                ['чака.pdf', 'available', 'pdf', true],
                ['лош.pdf', 'quarantined', null, true],
            ]);
            expect([mine.viewer, (await list('vic')).viewer]).toEqual([
                { attach: true, attachToComment: true },
                { attach: false, attachToComment: false },
            ]);
            // Not offered where a start would be refused.
            await setFileSettings(ctx('owner'), { maxFileBytes: null, maxWorkspaceBytes: null, attachmentsOn: false });
            expect((await list('meg')).viewer).toEqual({ attach: false, attachToComment: false });
            await setFileSettings(ctx('owner'), { maxFileBytes: null, maxWorkspaceBytes: null, attachmentsOn: true });
            await setProjectArchived(ctx('owner'), ids['a:project']!, true);
            const archived = await list('meg');
            await setProjectArchived(ctx('owner'), ids['a:project']!, false);
            expect([archived.viewer.attach, archived.attachments.some((a) => a.removable)]).toEqual([false, false]);
            expect(JSON.stringify(mine)).not.toMatch(/tenants\/|storageKey|sha256/);
        });

        it('counts them on the lists, never a comment’s, and not at all while files are closed', async () => {
            const at = await item('Counted');
            await attached(PDF, 'one.pdf', { item: at });
            const second = await attached(PDF, 'two.pdf', { item: at });
            const draft = await uploaded(PDF, 'said.pdf', { item: at, parent: 'COMMENT' });
            await addComment(ctx('meg'), at, { body: 'See this', uploadIds: [draft] });
            const count = async () => (await listWorkItems(ctx('vic'), {})).items.find((i) => i.id === at)!.attachmentCount;
            expect(await count()).toBe(2);
            expect((await getWorkItemRows(ctx('vic'), [at])).rows).toEqual([expect.objectContaining({ id: at, attachmentCount: 2 })]);
            expect((await remove('meg', second, undefined, at)).status).toBe(200);
            expect(await count()).toBe(1);
            process.env.PM_FILES = '';
            try {
                expect(await count()).toBeUndefined();
                expect((await listComments(ctx('vic'), at)).items[0]!.attachments).toEqual([]);
            } finally {
                process.env.PM_FILES = '1';
            }
        });

        it('are removed by an editor, softly and audited; never through another item, by a viewer or twice', async () => {
            const id = await attached(PDF, 'gone.pdf');
            const other = await item('Another');
            expect((await remove('vic', id)).status).toBe(403);
            expect((await remove('otto', id, undefined, other)).status).toBe(404);
            expect((await remove('otto', id)).status).toBe(200);
            expect((await remove('otto', id)).status).toBe(404);
            expect(await prisma.attachment.findUniqueOrThrow({ where: { id } })).toMatchObject({ deletedAt: expect.any(Date), deletionId: expect.any(String) });
            const [entry] = await audits('ATTACHMENT_REMOVED', id);
            expect(JSON.stringify(entry)).not.toContain('gone.pdf');
            expect((await get('meg', id)).status).toBe(404);
        });
    });

    describe('a download', () => {
        it('is audited, and redirects to a link of this person’s that lives five minutes', async () => {
            const id = await attached(PDF, 'Договор "финал".pdf');
            const first = await get('vic', id);
            expect([first.status, first.headers.get('cache-control'), first.headers.get('referrer-policy')]).toEqual([302, 'no-store', 'no-referrer']);
            const location = first.headers.get('location')!;
            expect(location.startsWith(`/api/t/${A}/pm/files/${id}/content?token=`)).toBe(true);
            const entries = await audits('FILE_DOWNLOADED', id);
            expect(entries.map((e) => e.userId)).toEqual([users.vic]);
            expect(JSON.stringify(entries)).not.toContain('Договор');

            const query = location.slice(location.indexOf('?'));
            const bytes = await get('vic', id, query, true);
            expect(bytes.status).toBe(200);
            expect(Buffer.from(await bytes.arrayBuffer()).equals(PDF)).toBe(true);
            expect(Object.fromEntries(['content-type', 'x-content-type-options', 'cache-control', 'content-length'].map((h) => [h, bytes.headers.get(h)]))).toEqual({
                'content-type': 'application/octet-stream',
                'x-content-type-options': 'nosniff',
                'cache-control': 'private, no-store',
                'content-length': String(PDF.length),
            });
            expect(bytes.headers.get('content-disposition')).toContain(`filename*=UTF-8''${encodeURIComponent('Договор')}`);
            expect(bytes.headers.get('content-disposition')).toMatch(/^attachment;/);

            // Another person's, another file's, an old one, a made-up one.
            const otherFile = await attached(PDF, 'other.pdf');
            const old = createDownloadToken({ tenantId: A, attachmentId: id, userId: users.vic! }, new Date(Date.now() - 301_000));
            const refused = [await get('meg', id, query, true), await get('vic', otherFile, query, true), await get('vic', id, `?token=${encodeURIComponent(old)}`, true), await get('vic', id, '?token=x', true)];
            expect(await Promise.all(refused.map(reasonIn))).toEqual(Array.from({ length: 4 }, () => ({ status: 403, reason: 'DOWNLOAD_LINK_EXPIRED' })));
            expect((await get('vic', id, '', true)).status).toBe(400);
        });

        it('of a file being checked is a 409 and of a held one a 403, to the owner too, in every form', async () => {
            const upload = await uploaded(PDF, 'soon.pdf');
            const soon = await attachmentOf(upload);
            const held = await attached(PDF, 'bad.pdf', {}, FOUND);
            const forms = ['', '?as=preview', '?as=thumbnail'];
            const token = (id: string) => `?token=${encodeURIComponent(createDownloadToken({ tenantId: A, attachmentId: id, userId: users.owner! }))}`;
            const all = async (id: string) => Promise.all([...(await Promise.all(forms.map((q) => get('owner', id, q)))), await get('owner', id, token(id), true)].map(reasonIn));
            expect(await all(soon)).toEqual(Array.from({ length: 4 }, () => ({ status: 409, reason: 'FILE_CHECKING' })));
            expect(await all(held)).toEqual(Array.from({ length: 4 }, () => ({ status: 403, reason: 'FILE_HELD' })));
            expect(await audits('FILE_DOWNLOADED', held)).toEqual([]);
            await check(upload);
        });

        it('is a 404 for whoever does not see its item, once its item or its comment is gone, and in another workspace', async () => {
            const at = await item('Goes away');
            const own = await attached(PDF, 'own.pdf', { item: at });
            const draft = await uploaded(PDF, 'said.pdf', { item: at, parent: 'COMMENT' });
            await check(draft);
            const comment = await addComment(ctx('meg'), at, { body: 'Here', uploadIds: [draft] });
            const said = comment.attachments[0]!.id;
            expect((await get('vic', said)).status).toBe(302);
            expect([(await get('ownerB', own)).status, (await get('vic', 'nothing')).status]).toEqual([404, 404]);
            // A guest has been granted no project: the key held, the file is still not there.
            const guest = { ...ctx('vic'), moduleRoles: { PM: 'GUEST' } } as RequestContext;
            expect(await reasonOf(readAttachmentFile(guest, own, 'download'))).toMatch(/^404/);
            expect(await reasonOf(listWorkItemAttachments(guest, at))).toMatch(/^404/);
            // The comment alone gone, its file's own row untouched.
            await prisma.pmComment.update({ where: { id: comment.id }, data: { deletedAt: new Date() } });
            expect((await get('vic', said)).status).toBe(404);
            await deleteWorkItem(ctx('owner'), at);
            expect((await get('vic', own)).status).toBe(404);
        });
    });

    describe('a preview', () => {
        it('of an image is its stripped copy, made once by the job, never the original', async () => {
            const original = await photo(6000, 3000);
            expect([original.includes('SECRET-EXIF'), (await sharp(original).metadata()).orientation]).toEqual([true, 6]);
            const upload = await uploaded(original, 'снимка.jpg');
            expect(await check(upload)).toBe('CLEAN');
            const storedFileId = await storedFileOf(upload);
            expect(mockQueued.filter((j) => j.name === 'pm-file-thumbnail')).toEqual([{ name: 'pm-file-thumbnail', data: { tenantId: A, storedFileId } }]);
            const id = await attachmentOf(upload);
            expect(await reasonIn(await get('vic', id, '?as=preview'))).toEqual({ status: 409, reason: 'PREVIEW_NOT_READY' });

            expect(await runPmFileThumbnail({ tenantId: A, storedFileId })).toBe('MADE');
            expect(await runPmFileThumbnail({ tenantId: A, storedFileId })).toBe('DONE_ALREADY');
            const preview = await get('vic', id, '?as=preview');
            const thumbnail = await get('vic', id, '?as=thumbnail');
            expect([preview.headers.get('content-type'), thumbnail.headers.get('content-type')]).toEqual(['image/jpeg', 'image/webp']);
            expect(preview.headers.get('content-security-policy')).toContain('sandbox');
            expect([preview.headers.get('x-content-type-options'), preview.headers.get('content-disposition')?.split(';')[0], preview.headers.get('cache-control')]).toEqual(['nosniff', 'inline', 'private, max-age=300']);
            const big = Buffer.from(await preview.arrayBuffer());
            const small = await sharp(Buffer.from(await thumbnail.arrayBuffer())).metadata();
            const copy = await sharp(big).metadata();
            // Turned by its orientation, inside its edge, with nothing of the original's metadata.
            expect([copy.width, copy.height, copy.exif, copy.orientation]).toEqual([PREVIEW_EDGE_PX / 2, PREVIEW_EDGE_PX, undefined, undefined]);
            expect([small.width, small.height]).toEqual([THUMBNAIL_EDGE_PX / 2, THUMBNAIL_EDGE_PX]);
            expect(big.includes('SECRET-EXIF')).toBe(false);
            const [shown] = (await listWorkItemAttachments(ctx('vic'), ids.item!)).attachments.filter((a) => a.id === id);
            expect(shown).toMatchObject({ preview: 'image', thumbnail: true, imageWidth: copy.width, imageHeight: copy.height });
            expect(await audits('FILE_DOWNLOADED', id)).toEqual([]);
        });

        it('of an image whose record moves to the bucket while they are made is made again there', async () => {
            const { LocalStorageProvider } = await import('@/lib/storage/local-provider');
            const { S3StorageProvider } = await import('@/lib/storage/s3-provider');
            const bytes = await photo(600, 300);
            const upload = await uploaded(bytes, 'moving.jpg');
            await check(upload);
            const id = await storedFileOf(upload);
            const real = LocalStorageProvider.prototype.write;
            const onDisk: string[] = [];
            const local = jest.spyOn(LocalStorageProvider.prototype, 'write').mockImplementation(async function (this: InstanceType<typeof LocalStorageProvider>, key, body, opts) {
                onDisk.push(key);
                const done = await real.call(this, key, body, opts);
                await prisma.$executeRaw`UPDATE pm."StoredFile" SET "provider" = 'S3' WHERE "id" = ${id} AND "provider" = 'LOCAL'`;
                return done;
            });
            const inBucket: string[] = [];
            const spies = [
                local,
                jest.spyOn(S3StorageProvider.prototype, 'readStream').mockImplementation(() => Readable.from([bytes])),
                jest.spyOn(S3StorageProvider.prototype, 'write').mockImplementation(async (key) => { inBucket.push(key); return { sha256: '', sizeBytes: 0 }; }),
            ];
            process.env.S3_BUCKET = 'test-bucket';
            try {
                expect(await makeFileThumbnail(await system(), id)).toBe('MADE');
                const file = await prisma.storedFile.findUniqueOrThrow({ where: { id } });
                expect([file.provider, inBucket]).toEqual(['S3', [file.thumbnailKey, file.previewKey]]);
                // The disk keeps no copy its record does not name.
                expect([onDisk.length, ...onDisk.map((key) => fs.existsSync(path.join(process.env.FILE_STORAGE_ROOT!, key)))]).toEqual([2, false, false]);
            } finally {
                for (const spy of spies) spy.mockRestore();
                delete process.env.S3_BUCKET;
            }
        });

        it('of a PDF is the PDF itself; any other type has none, and an image that cannot be read keeps its download', async () => {
            const pdf = await attached(PDF, 'plan.pdf');
            const shown = await get('vic', pdf, '?as=preview');
            expect([shown.status, shown.headers.get('content-type'), Buffer.from(await shown.arrayBuffer()).equals(PDF)]).toEqual([200, 'application/pdf', true]);
            const text = await attached(Buffer.from('<!doctype html><script>alert(1)</script>'), 'page.html.txt');
            expect([(await get('vic', pdf, '?as=thumbnail')).status, (await get('vic', text, '?as=preview')).status, (await get('vic', pdf, '?as=other')).status]).toEqual([404, 404, 400]);

            const broken = await uploaded(Buffer.concat([Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'), Buffer.alloc(64, 7)]), 'broken.png');
            await check(broken);
            expect(await makeFileThumbnail(await system(), await storedFileOf(broken))).toBe('UNREADABLE');
            expect((await get('vic', await attachmentOf(broken))).status).toBe(302);
            const doc = await storedFileOf(await uploaded(PDF, 'again.pdf'));
            expect([await makeFileThumbnail(await system(), doc), await makeFileThumbnail(await system(B), doc)]).toEqual(['NOT_FOUND', 'NOT_FOUND']);
        });
    });

    describe("a comment's files", () => {
        it('are its author’s finished uploads for this item, all of them or no comment', async () => {
            const at = await item('Talks');
            const ready = await uploaded(PDF, 'ready.pdf', { item: at, parent: 'COMMENT' });
            const unfinished = (await startUpload(ctx('meg'), { parent: 'COMMENT', workItemId: at, fileName: 'half.pdf', byteCount: BigInt(PDF.length) })).id;
            const ottos = await uploaded(PDF, 'ottos.pdf', { key: 'otto', item: at, parent: 'COMMENT' });
            const elsewhere = await uploaded(PDF, 'elsewhere.pdf', { parent: 'COMMENT' });
            const items = await uploaded(PDF, 'items.pdf', { item: at });
            const send = (uploadIds: string[]) => addComment(ctx('meg'), at, { body: 'Files', uploadIds });
            const refusals = [];
            for (const bad of [unfinished, ottos, elsewhere, items, 'nothing']) refusals.push(await reasonOf(send([ready, bad])));
            expect(refusals).toEqual(Array.from({ length: 5 }, () => 'UPLOADS_NOT_READY'));
            expect(await prisma.pmComment.count({ where: { workItemId: at } })).toBe(0);

            const sent = await send([ready, ready]);
            expect(sent.attachments).toEqual([expect.objectContaining({ fileName: 'ready.pdf', state: 'checking', removable: true })]);
            expect(await reasonOf(send([ready]))).toBe('UPLOADS_NOT_READY');
            const seen = async (key: string) => (await listComments(ctx(key), at)).items.map((c) => c.attachments.map((f) => [f.fileName, f.state, f.removable]));
            expect(await check(ready)).toBe('CLEAN');
            expect([await seen('meg'), await seen('otto')]).toEqual([[[['ready.pdf', 'available', true]]], [[['ready.pdf', 'available', false]]]]);
            // Audited once, whichever of the comment and the check came last, and not listed as the item's own.
            const late = await uploaded(PDF, 'late.pdf', { item: at, parent: 'COMMENT' });
            await check(late);
            await send([late]);
            const files = await prisma.attachment.findMany({ where: { workItemId: at, parent: 'COMMENT' } });
            expect(files).toHaveLength(2);
            const added = await Promise.all(files.map((f) => audits('ATTACHMENT_ADDED', f.id)));
            expect(added.map((e) => e.length)).toEqual([1, 1]);
            expect((await listWorkItemAttachments(ctx('meg'), at)).attachments.map((a) => a.fileName)).toEqual(['items.pdf']);
            // Each is found by its name as it is attached (A32g): the item's own and the two sent with a comment.
            expect(await prisma.attachmentSearchVector.count({ where: { workItemId: at } })).toBe(3);
        });

        it('are removed by the author alone, not from the marked answer, and go with the comment', async () => {
            const at = await item('Answers');
            const drafts = [await uploaded(PDF, 'a.pdf', { item: at, parent: 'COMMENT' }), await uploaded(PDF, 'b.pdf', { item: at, parent: 'COMMENT' }), await uploaded(PDF, 'c.pdf', { item: at, parent: 'COMMENT' })];
            for (const d of drafts) await check(d);
            const comment = await addComment(ctx('meg'), at, { body: 'Three', uploadIds: drafts });
            const [one, two] = comment.attachments.map((a: { id: string }) => a.id) as [string, string, string];
            expect([(await remove('otto', one, comment.id, at)).status, (await remove('owner', one, comment.id, at)).status, (await remove('meg', one, undefined, at)).status]).toEqual([403, 403, 404]);
            await prisma.workItem.update({ where: { id: at }, data: { answerCommentId: comment.id } });
            expect(await reasonIn(await remove('meg', one, comment.id, at))).toEqual({ status: 409, reason: 'ANSWER_LOCKED' });
            expect((await listComments(ctx('meg'), at)).items[0]!.attachments.map((a) => a.removable)).toEqual([false, false, false]);
            await prisma.workItem.update({ where: { id: at }, data: { answerCommentId: null } });
            expect((await remove('meg', one, comment.id, at)).status).toBe(200);
            await deleteComment(ctx('meg'), at, comment.id);
            const rows = await prisma.attachment.findMany({ where: { commentId: comment.id } });
            expect(rows.map((r) => r.deletedAt !== null)).toEqual([true, true, true]);
            // The two that went with the comment are one deletion; the one removed before is its own.
            expect(new Set(rows.map((r) => r.deletionId)).size).toBe(2);
            expect((await get('meg', two)).status).toBe(404);
        });
    });

    describe('the bells', () => {
        it('tell the watchers of a new file once per uploader and hour, never the uploader, the name or a comment’s file twice', async () => {
            const at = await item('Watched');
            for (const who of ['otto', 'meg']) await addWatcher(ctx('owner'), at, users[who]!);
            await prisma.notification.deleteMany({ where: { tenantId: A } });
            const first = await uploaded(PDF, 'first.pdf', { item: at });
            const second = await uploaded(PDF, 'second.pdf', { item: at });
            expect(await rung()).toEqual([]);
            await check(first);
            await check(second);
            const told = (await rung()).filter((r) => !r.startsWith('owner'));
            expect(told).toEqual([expect.stringMatching(/^otto: PM_WORK_ITEM_WATCH_UPDATE .*Watched.*: new attachment$/)]);
            const draft = await uploaded(PDF, 'said.pdf', { item: at, parent: 'COMMENT' });
            await addComment(ctx('meg'), at, { body: 'See', uploadIds: [draft] });
            await check(draft);
            expect((await rung()).filter((r) => r.startsWith('otto'))).toEqual([expect.stringMatching(/: new comment$/)]);
        });

        it('tell the uploader of a held file, or the owners once that person left, and nobody of a deleted item’s', async () => {
            const at = await item('Held');
            await attached(PDF, 'bad.pdf', { item: at }, FOUND);
            const [bell] = await prisma.notification.findMany({ where: { tenantId: A, type: 'PM_FILE_QUARANTINED' } });
            expect(bell).toMatchObject({ userId: users.meg, title: 'A file was quarantined', sourceModule: 'PM' });
            expect(bell!.message).not.toContain('bad.pdf');
            expect(await rung()).toEqual([expect.stringMatching(/^meg: PM_FILE_QUARANTINED A file you attached to .*Held.* was quarantined/)]);

            const upload = await uploaded(PDF, 'leos.pdf', { key: 'leo', item: at });
            await prisma.tenantMembership.updateMany({ where: { tenantId: A, userId: users.leo! }, data: { status: 'DEACTIVATED' } });
            expect(await check(upload, { kind: 'UNCHECKABLE', engine: 'test', signature: 'Heuristics.Encrypted' })).toBe('UNCHECKED');
            expect(await rung()).toEqual([expect.stringMatching(/^owner: PM_FILE_UNCHECKED A file a former member attached to .*Held.* could not be checked/)]);
            // What a member attached stays when they leave, and says who no longer.
            const [, left] = (await listWorkItemAttachments(ctx('vic'), at)).attachments;
            expect(left).toMatchObject({ fileName: 'leos.pdf', state: 'unchecked', createdBy: { id: users.leo } });

            const orphan = await uploaded(PDF, 'late.pdf', { item: at });
            await deleteWorkItem(ctx('owner'), at);
            await prisma.notification.deleteMany({ where: { tenantId: A } });
            await check(orphan, FOUND);
            expect(await rung()).toEqual([]);
        });
    });

    it('closed, every route is a 404, a comment takes no file, no page offers one and the job does nothing', async () => {
        expect(workItemAffordances(ctx('vic')).files).toBe(true);
        const id = await attached(PDF, 'closed.pdf');
        const draft = await uploaded(PDF, 'draft.pdf', { parent: 'COMMENT' });
        process.env.PM_FILES = '';
        try {
            expect([(await get('meg', id)).status, (await get('meg', id, '?token=x', true)).status, (await remove('meg', id)).status, (await remove('meg', id, 'c')).status]).toEqual([404, 404, 404, 404]);
            expect(await reasonOf(addComment(ctx('meg'), ids.item!, { body: 'x', uploadIds: [draft] }))).toBe('UPLOADS_NOT_READY');
            expect(await runPmFileThumbnail({ tenantId: A, storedFileId: await storedFileOf(draft) })).toBeNull();
            expect(workItemAffordances(ctx('meg')).files).toBeUndefined();
        } finally {
            process.env.PM_FILES = '1';
        }
    });

    it('in a store that signs, a download is the store’s own link of 300 seconds, naming the file in its letters', async () => {
        const { S3StorageProvider } = await import('@/lib/storage/s3-provider');
        const signed = jest.spyOn(S3StorageProvider.prototype, 'createSignedDownloadUrl').mockResolvedValue('https://store.example/signed');
        const written = jest.spyOn(S3StorageProvider.prototype, 'write').mockImplementation(async (pathKey, input) => ({ pathKey, sha256: createHash('sha256').update(input as Buffer).digest('hex'), sizeBytes: (input as Buffer).length }) as never);
        process.env.STORAGE_PROVIDER = 's3';
        process.env.S3_BUCKET = 'test-bucket';
        resetStorageProvider();
        try {
            const id = await attached(PDF, 'Оферта.pdf');
            const { storedFile } = await prisma.attachment.findUniqueOrThrow({ where: { id }, include: { storedFile: true } });
            expect([storedFile.provider, written.mock.calls[0]![0]]).toEqual(['S3', storedFile.storageKey]);
            expect(await readAttachmentFile(ctx('vic'), id, 'download')).toEqual({ kind: 'link', url: 'https://store.example/signed' });
            expect(signed.mock.calls).toEqual([[storedFile.storageKey, { expiresIn: 300, downloadFilename: 'Оферта.pdf', downloadFilenameLetters: true }]]);
        } finally {
            signed.mockRestore();
            written.mockRestore();
            process.env.STORAGE_PROVIDER = 'local';
            resetStorageProvider();
        }
    });

    it('keeps the audit chain whole', async () => {
        expect((await verifyAuditChain(A)).valid).toBe(true);
    });
});
