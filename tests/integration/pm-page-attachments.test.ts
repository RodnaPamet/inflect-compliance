/**
 * The files of pages, canvases and their comments (Islestone module A32a),
 * against a real database as `app_user`, with Platform's local store in a
 * temporary directory, an answering scanner and the job queue captured:
 *
 *   - an upload through the page's own tus routes; who may start one, and that
 *     no upload is reached through another place's routes;
 *   - what a list says, a download, a preview and a removal, each only through
 *     the file's own page;
 *   - a comment's files: all or none, the author's own, gone with the thread;
 *   - a held file's bell, an open page's notice, a purged page's bytes;
 *   - an image in a page's text or on a canvas (A32h): an image or refused, never
 *     listed, searched or removed as a file, and a stored page or canvas names
 *     only its own;
 *   - the CHECKs, the deployment's switch and two-workspace isolation.
 *
 * Islestone's `tests/integration/page-attachments-api.test.ts` (sub-phase 4.4c;
 * its ADR 0017 and owner decisions 452 to 463, 534 and 537), same licensor.
 */
import { PrismaClient, type Role } from '@prisma/client';
import { randomUUID } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { NextRequest } from 'next/server';
import * as Y from 'yjs';

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-page-files-'));
// Platform's local store reads its root once, when it is loaded.
process.env.FILE_STORAGE_ROOT = path.join(ROOT, 'store');
process.env.PM_FILE_UPLOAD_STAGING_PATH = path.join(ROOT, 'staging');

const mockSession = jest.fn();
jest.mock('@/lib/auth', () => ({ __esModule: true, ...jest.requireActual('@/lib/auth'), getSessionOrThrow: (...a: unknown[]) => mockSession(...a) }));
jest.mock('@/app-layer/jobs/queue', () => ({ enqueue: async () => ({ id: 'job' }) }));
const mockPublished: Array<Record<string, unknown>> = [];
jest.mock('@/lib/pm/live/publish', () => ({
    ...jest.requireActual('@/lib/pm/live/publish'),
    publishChangeNotices: async (_tenantId: string, notices: Array<Record<string, unknown>>) => {
        mockPublished.push(...notices);
        return true;
    },
}));

import { buildTenantSystemJobContext } from '@/app-layer/context-system';
import type { RequestContext } from '@/app-layer/types';
import { readAttachmentFile } from '@/app-layer/usecases/pm/attachment';
import { purgeWorkspaceAttachments } from '@/app-layer/usecases/pm/attachment-purge';
import { checkUpload } from '@/app-layer/usecases/pm/file-check';
import { storeCanvasContent } from '@/app-layer/usecases/pm/canvas-content-store';
import { finishUpload } from '@/app-layer/usecases/pm/file-upload';
import { createPage, deletePage } from '@/app-layer/usecases/pm/page';
import { storePageContent } from '@/app-layer/usecases/pm/page-content-store';
import { filesOfPage, listPageAttachments, PREVIEW_COPY_WAIT_MS, startPageUpload } from '@/app-layer/usecases/pm/page-attachment';
import { addPageComment, deletePageComment, listPageComments } from '@/app-layer/usecases/pm/page-comment';
import { purgeWorkspacePages } from '@/app-layer/usecases/pm/page-purge';
import { createProject, setProjectArchived } from '@/app-layer/usecases/pm/project';
import { createTeam } from '@/app-layer/usecases/pm/team';
import { createWorkItem } from '@/app-layer/usecases/pm/work-item';
import { listWorkItemTypes } from '@/app-layer/usecases/pm/work-item-type';
import { verifyAuditChain } from '@/lib/audit';
import { runInTenantContext } from '@/lib/db-context';
import { bellSubject } from '@/app-layer/domain/pm/bell-key';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { CANVAS_FILE_SRC_PREFIX, CANVAS_META_MAP, CANVAS_META_REVISION, CANVAS_RECORDS_MAP, CANVAS_SCHEMA_REVISION } from '@/lib/pm/canvas/schema';
import { ATTACHMENT_ID_HEADER, EMBEDDED_PER_PAGE, type PageUploadTarget } from '@/lib/pm/files/attachments';
import { stagedUploadPath } from '@/lib/pm/files/config';
import { createDownloadToken } from '@/lib/pm/files/download-token';
import { resetScannerHealthForTests, type ScanVerdict } from '@/lib/pm/files/scanner';
import { resetTusServerForTests } from '@/lib/pm/files/tus';
import { replaceDocContent } from '@/lib/pm/pages/projection';
import { hashForLookup } from '@/lib/security/encryption';

import { DOCUMENT, IMAGE, IMAGE_ASSET, PAGE, TEXT } from '../fixtures/pm-canvas/records';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { LocalClamd } from '../helpers/pm-files-clamd';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const A = `pm-pat-a-${SUITE}`;
const B = `pm-pat-b-${SUITE}`;
const TENANTS = [A, B];
const ORG = `pm-pat-org-${SUITE}`;
const APP = 'http://localhost:3000';
const DAY = 86_400_000;
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n', 'latin1');
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000100000500010d0a2db40000000049454e44ae426082', 'hex');

const ENV = ['MODULE_PREVIEW_PM_TENANTS', 'PM_FILES', 'CLAMAV_HOST', 'STORAGE_PROVIDER', 'APP_URL', 'RATE_LIMIT_ENABLED'] as const;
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

describeFn("the PM module's page attachments", () => {
    const clamd = new LocalClamd();
    const ctx = (key: string): RequestContext => ({ ...contexts[key]!, requestId: `${SUITE}-${randomUUID()}` });
    const system = (tenantId = A) => buildTenantSystemJobContext({ tenantId, job: 'pm-file-check' });

    async function mk(key: string, pmRole: string, inflectRole: Role, tenantId: string): Promise<void> {
        const email = `pm-pat-${key}-${SUITE}@example.com`;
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

    /** A file uploaded by `key` to a page, or for a comment on it, not checked yet. */
    async function uploaded(fileName: string, { key = 'meg', page = ids.page!, target = 'LISTED', body = PDF }: { key?: string; page?: string; target?: PageUploadTarget; body?: Buffer } = {}): Promise<string> {
        const upload = await startPageUpload(ctx(key), { pageId: page, target, fileName, byteCount: BigInt(body.length) });
        fs.mkdirSync(path.dirname(stagedUploadPath(upload.id)), { recursive: true });
        fs.writeFileSync(stagedUploadPath(upload.id), body);
        await finishUpload(ctx(key), upload.id, { pageId: page });
        return upload.id;
    }
    const check = async (uploadId: string, verdict: ScanVerdict = CLEAN) => (await checkUpload(await system(), uploadId, { scanner: { scan: async () => verdict } })).outcome;
    const fileOf = async (uploadId: string) => prisma.storedFile.findUniqueOrThrow({ where: { id: (await prisma.fileUpload.findUniqueOrThrow({ where: { id: uploadId } })).storedFileId! } });
    /** Uploaded, checked and attached: its attachment's id. */
    async function attached(fileName: string, opts: Parameters<typeof uploaded>[1] = {}, verdict: ScanVerdict = CLEAN): Promise<string> {
        const id = await uploaded(fileName, opts);
        await check(id, verdict);
        return (await prisma.attachment.findFirstOrThrow({ where: { storedFileId: (await fileOf(id)).id } })).id;
    }

    const signIn = (key: string) => {
        const tenantSlug = contexts[key]!.tenantId;
        mockSession.mockResolvedValue({ userId: users[key], tenantId: tenantSlug, email: '', role: 'READER', membershipTenantIds: [tenantSlug], mfaPendingTenantIds: [] });
        return tenantSlug;
    };
    /** `GET` of a page's file, as the signed-in person. */
    async function get(key: string, page: string, attachmentId: string, query = ''): Promise<Response> {
        const tenantSlug = signIn(key);
        const req = new NextRequest(`${APP}/api/t/${tenantSlug}/pm/pages/${page}/files/${attachmentId}${query}`);
        const route = query.startsWith('?token=') ? await import('@/app/api/t/[tenantSlug]/pm/pages/[pageId]/files/[attachmentId]/content/route') : await import('@/app/api/t/[tenantSlug]/pm/pages/[pageId]/files/[attachmentId]/route');
        return route.GET(req, { params: Promise.resolve({ tenantSlug, pageId: page, attachmentId }) });
    }
    async function remove(key: string, page: string, attachmentId: string, commentId?: string): Promise<Response> {
        const tenantSlug = signIn(key);
        const req = new NextRequest(`${APP}/api/t/${tenantSlug}/pm/x`, { method: 'DELETE' });
        if (commentId) {
            const route = await import('@/app/api/t/[tenantSlug]/pm/pages/[pageId]/comments/[commentId]/attachments/[attachmentId]/route');
            return route.DELETE(req, { params: Promise.resolve({ tenantSlug, pageId: page, commentId, attachmentId }) });
        }
        const route = await import('@/app/api/t/[tenantSlug]/pm/pages/[pageId]/attachments/[attachmentId]/route');
        return route.DELETE(req, { params: Promise.resolve({ tenantSlug, pageId: page, attachmentId }) });
    }
    const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');
    /** One request to a page's upload route, as the signed-in person. */
    async function call(key: string, page: string, method: 'POST' | 'PATCH' | 'HEAD' | 'DELETE', at: string | null, headers: Record<string, string> = {}, body?: Buffer): Promise<Response> {
        const tenantSlug = signIn(key);
        const req = new NextRequest(`${APP}/api/t/${tenantSlug}/pm/pages/${page}/uploads${at ? `/${at}` : ''}`, { method, headers: { 'tus-resumable': '1.0.0', ...headers }, ...(body ? { body: new Uint8Array(body) } : {}) });
        if (!at) return (await import('@/app/api/t/[tenantSlug]/pm/pages/[pageId]/uploads/route')).POST(req, { params: Promise.resolve({ tenantSlug, pageId: page }) });
        const route = await import('@/app/api/t/[tenantSlug]/pm/pages/[pageId]/uploads/[uploadId]/route');
        return route[method as 'PATCH' | 'HEAD' | 'DELETE'](req, { params: Promise.resolve({ tenantSlug, pageId: page, uploadId: at }) });
    }
    const create = (key: string, page: string, target = 'LISTED') => call(key, page, 'POST', null, { 'upload-length': String(PDF.length), 'upload-metadata': `filename ${b64('План.pdf')},target ${b64(target)}` });
    const reasonIn = async (r: Response) => ({ status: r.status, reason: ((await r.json()) as { error?: { details?: { reason?: string } } }).error?.details?.reason });
    const audits = (action: string, entityId?: string) => prisma.auditLog.findMany({ where: { tenantId: A, action, ...(entityId ? { entityId } : {}) }, orderBy: { createdAt: 'asc' } });
    const page = async (title: string, over: { kind?: 'TEXT' | 'CANVAS'; projectId?: string | null; key?: string } = {}) =>
        (await createPage(ctx(over.key ?? 'owner'), { projectId: over.projectId ?? null, title, ...(over.kind ? { kind: over.kind } : {}) })).id;

    beforeAll(async () => {
        process.env.MODULE_PREVIEW_PM_TENANTS = TENANTS.join(',');
        process.env.PM_FILES = '1';
        process.env.STORAGE_PROVIDER = 'local';
        process.env.CLAMAV_HOST = `127.0.0.1:${await clamd.start()}`;
        process.env.APP_URL = APP;
        process.env.RATE_LIMIT_ENABLED = '0';
        resetScannerHealthForTests();
        resetTusServerForTests();
        orgId = (await prisma.organization.create({ data: { name: ORG, slug: ORG } })).id;
        for (const t of TENANTS) await prisma.tenant.create({ data: { id: t, name: t, slug: t, organizationId: orgId } });
        await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
        await mk('owner', 'OWNER', 'OWNER', A);
        await mk('meg', 'MEMBER', 'EDITOR', A);
        await mk('otto', 'MEMBER', 'EDITOR', A);
        await mk('leo', 'MEMBER', 'EDITOR', A);
        await mk('vic', 'VIEWER', 'READER', A);
        await mk('ownerB', 'OWNER', 'OWNER', B);
        const team = await createTeam(ctx('owner'), { name: 'Files' });
        ids.project = (await createProject(ctx('owner'), { teamId: team.id, name: 'Files', keyPrefix: 'PAT' })).id;
        ids.item = (await createWorkItem(ctx('owner'), { projectId: ids.project, typeId: (await listWorkItemTypes(ctx('owner')))[0]!.id, title: 'An item' } as never)).id;
        ids.page = await page('Has files');
        ids.canvas = await page('Drawn', { kind: 'CANVAS' });
        ids.pageB = await page('Theirs', { key: 'ownerB' });
    });

    beforeEach(async () => {
        await prisma.notification.deleteMany({ where: { tenantId: A } });
        mockPublished.length = 0;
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
        await prisma.page.deleteMany({ where: { tenantId: { in: TENANTS } } });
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

    describe("an upload through the page's own routes", () => {
        it('goes up, is attached to the page when the last byte arrives, and is reached through no other place', async () => {
            const started = await create('meg', ids.canvas!);
            expect(started.status).toBe(201);
            const location = started.headers.get('location')!;
            const id = location.split('/').pop()!;
            expect(location).toBe(`/api/t/${A}/pm/pages/${ids.canvas}/uploads/${id}`);
            // Another page's routes, and the items': the same 404, and nothing of it changes.
            const tenantSlug = signIn('meg');
            const items = await import('@/app/api/t/[tenantSlug]/pm/uploads/[uploadId]/route');
            const asItems = await items.DELETE(new NextRequest(`${APP}/x`, { method: 'DELETE' }), { params: Promise.resolve({ tenantSlug, uploadId: id }) });
            expect([(await call('meg', ids.page!, 'DELETE', id)).status, asItems.status, (await call('otto', ids.canvas!, 'HEAD', id)).status]).toEqual([404, 404, 404]);
            expect((await call('meg', ids.canvas!, 'HEAD', id)).headers.get('upload-offset')).toBe('0');

            const last = await call('meg', ids.canvas!, 'PATCH', id, { 'upload-offset': '0', 'content-type': 'application/offset+octet-stream' }, PDF);
            expect(last.status).toBe(204);
            const row = await prisma.attachment.findUniqueOrThrow({ where: { id: last.headers.get(ATTACHMENT_ID_HEADER)! } });
            expect(row).toMatchObject({ parent: 'PAGE', pageId: ids.canvas, workItemId: null, commentId: null, createdByUserId: users.meg });
            expect(await prisma.attachmentSearchVector.count({ where: { attachmentId: row.id, pageId: ids.canvas } })).toBe(1);
            expect(await check(id)).toBe('CLEAN');
            const [startedEntry] = await audits('FILE_UPLOAD_STARTED', id);
            expect(startedEntry!.metadataJson).toMatchObject({ parent: 'PAGE', pageId: ids.canvas });
            expect(JSON.stringify([...(await audits('FILE_UPLOAD_STARTED', id)), ...(await audits('ATTACHMENT_ADDED', row.id))])).not.toContain('План');
        });

        it('is stopped by its uploader, and refused to a viewer, for an unknown target, in an archived project and on a page not there', async () => {
            const stopped = (await create('meg', ids.page!)).headers.get('location')!.split('/').pop()!;
            expect((await call('meg', ids.page!, 'DELETE', stopped)).status).toBe(204);
            expect(await prisma.fileUpload.count({ where: { id: stopped } })).toBe(0);
            expect([(await create('vic', ids.page!)).status, (await create('vic', ids.page!, 'COMMENT')).status, (await create('meg', ids.page!, 'GENERATED')).status, (await create('meg', ids.pageB!)).status]).toEqual([403, 403, 400, 404]);
            const inProject = await page('In a project', { projectId: ids.project });
            await setProjectArchived(ctx('owner'), ids.project!, true);
            const archived = await create('meg', inProject);
            const list = await listPageAttachments(ctx('meg'), inProject);
            await setProjectArchived(ctx('owner'), ids.project!, false);
            expect(await reasonIn(archived)).toEqual({ status: 409, reason: 'PROJECT_ARCHIVED' });
            expect(list.viewer).toEqual({ attach: false, attachToComment: false });
            await deletePage(ctx('owner'), inProject);
            expect((await create('meg', inProject)).status).toBe(404);
        });
    });

    describe("a page's files", () => {
        it('are listed with their state, for whoever reads the page, and tell an open page of a change', async () => {
            const at = await page('Lists');
            const upload = await uploaded('чака.pdf', { page: at });
            expect((await listPageAttachments(ctx('vic'), at)).attachments).toEqual([expect.objectContaining({ fileName: 'чака.pdf', state: 'checking', preview: null, removable: false, createdBy: { id: users.meg, name: 'meg' } })]);
            mockPublished.length = 0;
            await check(upload);
            expect(mockPublished).toEqual([{ kind: 'page', op: 'attachments', pageId: at }]);
            const mine = await listPageAttachments(ctx('otto'), at);
            expect(mine.attachments.map((a) => [a.state, a.preview, a.removable])).toEqual([['available', 'pdf', true]]);
            expect([mine.viewer, (await listPageAttachments(ctx('vic'), at)).viewer]).toEqual([{ attach: true, attachToComment: true }, { attach: false, attachToComment: false }]);
            expect(await reasonOf(listPageAttachments(ctx('ownerB'), at))).toMatch(/^404|PAGE_NOT_FOUND/);
        });

        it('are read only through their own page: a download audited, by this person’s link; a preview in a sandbox', async () => {
            const id = await attached('Договор.pdf');
            const first = await get('vic', ids.page!, id);
            expect(first.status).toBe(302);
            const location = first.headers.get('location')!;
            expect(location.startsWith(`/api/t/${A}/pm/pages/${ids.page}/files/${id}/content?token=`)).toBe(true);
            expect((await audits('FILE_DOWNLOADED', id)).map((e) => [e.userId, (e.metadataJson as { pageId?: string }).pageId])).toEqual([[users.vic, ids.page]]);
            const query = location.slice(location.indexOf('?'));
            const bytes = await get('vic', ids.page!, id, query);
            expect([bytes.status, Buffer.from(await bytes.arrayBuffer()).equals(PDF)]).toEqual([200, true]);
            expect((await get('vic', ids.page!, id, '?as=preview')).headers.get('content-security-policy')).toContain('sandbox');

            // Another page, the item's route, another person's link, another workspace.
            const tenantSlug = signIn('vic');
            const items = await import('@/app/api/t/[tenantSlug]/pm/files/[attachmentId]/route');
            const asItems = await items.GET(new NextRequest(`${APP}/x`), { params: Promise.resolve({ tenantSlug, attachmentId: id }) });
            expect([(await get('vic', ids.canvas!, id)).status, asItems.status, (await get('meg', ids.page!, id, query)).status, (await get('ownerB', ids.page!, id)).status]).toEqual([404, 404, 403, 404]);
        });

        it('being checked are a 409 and held a 403, to the owner too, in every form', async () => {
            const upload = await uploaded('soon.pdf');
            const soon = (await prisma.attachment.findFirstOrThrow({ where: { storedFileId: (await fileOf(upload)).id } })).id;
            const held = await attached('bad.pdf', {}, FOUND);
            const all = async (id: string) =>
                Promise.all([await get('owner', ids.page!, id), await get('owner', ids.page!, id, '?as=preview'), await get('owner', ids.page!, id, `?token=${encodeURIComponent(createDownloadToken({ tenantId: A, attachmentId: id, userId: users.owner! }))}`)].map(reasonIn));
            expect(await all(soon)).toEqual(Array.from({ length: 3 }, () => ({ status: 409, reason: 'FILE_CHECKING' })));
            expect(await all(held)).toEqual(Array.from({ length: 3 }, () => ({ status: 403, reason: 'FILE_HELD' })));
        });

        it('are removed by an editor, softly and audited; never by a viewer, through another page or as a comment’s', async () => {
            const id = await attached('gone.pdf');
            expect([(await remove('vic', ids.page!, id)).status, (await remove('otto', ids.canvas!, id)).status]).toEqual([403, 404]);
            expect((await remove('otto', ids.page!, id)).status).toBe(200);
            expect((await remove('otto', ids.page!, id)).status).toBe(404);
            expect(await prisma.attachment.findUniqueOrThrow({ where: { id } })).toMatchObject({ deletedAt: expect.any(Date), deletionId: expect.any(String) });
            const [entry] = await audits('ATTACHMENT_REMOVED', id);
            expect(entry!.metadataJson).toMatchObject({ parent: 'PAGE', pageId: ids.page });
            expect((await get('meg', ids.page!, id)).status).toBe(404);
        });

        it('go with their page: hidden while it is deleted, and their bytes queued once it is purged', async () => {
            const at = await page('Purged');
            const id = await attached('purged.pdf', { page: at });
            const file = await prisma.storedFile.findFirstOrThrow({ where: { attachments: { some: { id } } } });
            await deletePage(ctx('owner'), at);
            expect(await reasonOf(readAttachmentFile(ctx('owner'), id, 'download', filesOfPage(at)))).toMatch(/^404/);
            const later = new Date(Date.now() + 31 * DAY);
            await purgeWorkspacePages(await system(), later);
            expect(await prisma.attachment.count({ where: { id } })).toBe(0);
            await purgeWorkspaceAttachments(await system(), new Date());
            expect(await prisma.storedFileRemoval.findMany({ where: { tenantId: A, storageKey: file.storageKey! } })).toHaveLength(1);
        });
    });

    describe("a page comment's files", () => {
        it('are its author’s finished uploads for this page, all of them or no comment', async () => {
            const at = await page('Talks');
            const ready = await uploaded('ready.pdf', { page: at, target: 'COMMENT' });
            const bad = [await uploaded('ottos.pdf', { key: 'otto', page: at, target: 'COMMENT' }), await uploaded('elsewhere.pdf', { target: 'COMMENT' }), await uploaded('pages.pdf', { page: at })];
            const send = (uploadIds: string[], key = 'meg') => addPageComment(ctx(key), at, { body: 'Files', uploadIds });
            const refusals = [];
            for (const other of bad) refusals.push(await reasonOf(send([ready, other])));
            expect(refusals).toEqual(['UPLOADS_NOT_READY', 'UPLOADS_NOT_READY', 'UPLOADS_NOT_READY']);
            expect(await prisma.pmComment.count({ where: { pageId: at } })).toBe(0);
            const sent = await send([ready]);
            expect(sent.attachments).toEqual([expect.objectContaining({ fileName: 'ready.pdf', state: 'checking', removable: true })]);
            await check(ready);
            const seen = async (key: string) => (await listPageComments(ctx(key), at)).comments.map((c) => c.attachments.map((f) => [f.fileName, f.state, f.removable]));
            expect([await seen('meg'), await seen('otto')]).toEqual([[[['ready.pdf', 'available', true]]], [[['ready.pdf', 'available', false]]]]);
            // The page's own list holds its own alone.
            expect((await listPageAttachments(ctx('meg'), at)).attachments.map((a) => a.fileName)).toEqual(['pages.pdf']);
        });

        it('are removed by the author alone, and go with the comment and with its thread', async () => {
            const at = await page('Threads');
            const drafts = [await uploaded('a.pdf', { page: at, target: 'COMMENT' }), await uploaded('b.pdf', { page: at, target: 'COMMENT' })];
            for (const d of drafts) await check(d);
            const root = await addPageComment(ctx('meg'), at, { body: 'Two', uploadIds: drafts });
            const [one, two] = root.attachments.map((a) => a.id) as [string, string];
            const replyDraft = await uploaded('c.pdf', { key: 'otto', page: at, target: 'COMMENT' });
            await check(replyDraft);
            const reply = await addPageComment(ctx('otto'), at, { body: 'Mine', parentCommentId: root.id, uploadIds: [replyDraft] });
            expect((await get('vic', at, two)).status).toBe(302);
            expect([(await remove('otto', at, one, root.id)).status, (await remove('owner', at, one, root.id)).status, (await remove('meg', at, one)).status, (await remove('meg', at, one, reply.id)).status]).toEqual([403, 403, 404, 403]);
            expect((await remove('meg', at, one, root.id)).status).toBe(200);
            await deletePageComment(ctx('meg'), at, root.id);
            const rows = await prisma.attachment.findMany({ where: { pageId: at } });
            expect(rows.map((r) => r.deletedAt !== null)).toEqual([true, true, true]);
            expect(new Set(rows.map((r) => r.deletionId)).size).toBe(2);
            expect((await get('vic', at, two)).status).toBe(404);
        });
    });

    describe("an image in a page's text or on a canvas (A32h)", () => {
        const embedded = (fileName: string, page: string) => attached(fileName, { page, target: 'EMBEDDED', body: PNG });

        it('is an image or refused, is never listed or searched as a file, and is removed only with the content', async () => {
            const at = await page('With an image');
            const upload = await uploaded('помпа.png', { page: at, target: 'EMBEDDED', body: PNG });
            const image = await prisma.attachment.findFirstOrThrow({ where: { pageId: at } });
            expect({ placement: image.placement, vectors: await prisma.attachmentSearchVector.count({ where: { attachmentId: image.id } }) }).toEqual({ placement: 'EMBEDDED', vectors: 0 });
            expect(await check(upload)).toBe('CLEAN');
            await prisma.storedFile.updateMany({ where: { id: image.storedFileId }, data: { thumbnailKey: `tenants/${A}/pm-derived/t.webp`, previewKey: `tenants/${A}/pm-derived/p.webp`, imageWidth: 1, imageHeight: 1 } });
            const listed = await listPageAttachments(ctx('vic'), at);
            expect(listed.attachments).toEqual([]);
            expect(listed.embedded).toEqual([expect.objectContaining({ id: image.id, fileName: 'помпа.png', state: 'available', preview: 'image', thumbnail: true, removable: false })]);
            expect(await reasonIn(await remove('meg', at, image.id))).toEqual({ status: 409, reason: 'ATTACHMENT_EMBEDDED' });

            const pdf = await uploaded('plan.png', { page: at, target: 'EMBEDDED' });
            expect(await check(pdf)).toBe('TYPE_REFUSED');
            expect((await listPageAttachments(ctx('vic'), at)).embedded.map((i) => i.id)).toEqual([image.id]);
        });

        it('stops waiting for a preview copy that did not come', async () => {
            const at = await page('No copy');
            await embedded('broken.png', at);
            const seen = async (now?: Date) => (await listPageAttachments(ctx('vic'), at, now)).embedded.map((i) => ({ preview: i.preview, thumbnail: i.thumbnail }));
            expect(await seen()).toEqual([{ preview: 'image', thumbnail: false }]);
            expect(await seen(new Date(Date.now() + PREVIEW_COPY_WAIT_MS + 1000))).toEqual([{ preview: null, thumbnail: false }]);
        });

        it('has its own number a page, apart from its files', async () => {
            const at = await page('Full of images');
            const file = await prisma.storedFile.findFirstOrThrow({ where: { tenantId: A, check: 'CLEAN' } });
            await prisma.attachment.createMany({ data: Array.from({ length: EMBEDDED_PER_PAGE }, () => ({ tenantId: A, parent: 'PAGE' as const, placement: 'EMBEDDED' as const, pageId: at, storedFileId: file.id, createdByUserId: users.meg! })) });
            const start = (target: PageUploadTarget) => reasonOf(startPageUpload(ctx('meg'), { pageId: at, target, fileName: 'one-more.png', byteCount: BigInt(PNG.length) }));
            expect([await start('EMBEDDED'), await start('LISTED')]).toEqual(['TOO_MANY_ATTACHMENTS', 'no error']);
        });

        it("a stored page keeps an image of its own files alone, and so does a stored canvas", async () => {
            const [text, canvas, other] = [await page('Text'), await page('Canvas', { kind: 'CANVAS' }), await page('Another')];
            const [inText, onCanvas, elsewhere] = [await embedded('a.png', text), await embedded('b.png', canvas), await embedded('c.png', other)];
            const doc = new Y.Doc();
            replaceDocContent(doc, { type: 'doc', content: [inText, elsewhere, await attached('listed.png', { page: text, body: PNG })].map((attachmentId) => ({ type: 'image', attrs: { attachmentId } })) } as never);
            expect((await storePageContent({ tenantId: A, pageId: text, state: Y.encodeStateAsUpdate(doc), auditFor: [] })).stored).toBe(true);
            const contentOf = (pageId: string) => runInTenantContext(ctx('owner'), (db) => db.pageContent.findUniqueOrThrow({ where: { pageId } }));
            const stored = await contentOf(text);
            expect(JSON.parse(stored.contentJson!)).toEqual({ type: 'doc', content: [{ type: 'image', attrs: { attachmentId: inText } }] });
            expect(stored.schemaRevision).toBe(3);

            const drawn = new Y.Doc();
            const asset = (id: string, file: string) => ({ ...IMAGE_ASSET, id, props: { ...IMAGE_ASSET.props, src: `${CANVAS_FILE_SRC_PREFIX}${file}` } });
            const image = (id: string, assetId: string) => ({ ...IMAGE, id, props: { ...IMAGE.props, assetId } });
            const records = [DOCUMENT, PAGE, TEXT, asset('asset:own', onCanvas), image('shape:own', 'asset:own'), asset('asset:far', elsewhere), image('shape:far', 'asset:far')];
            drawn.transact(() => {
                records.forEach((r) => drawn.getMap(CANVAS_RECORDS_MAP).set(r.id, r));
                drawn.getMap(CANVAS_META_MAP).set(CANVAS_META_REVISION, CANVAS_SCHEMA_REVISION);
            });
            const outcome = await storeCanvasContent({ tenantId: A, pageId: canvas, state: Y.encodeStateAsUpdate(drawn), auditFor: [] });
            expect({ stored: outcome.stored, file: outcome.drops.file, dangling: outcome.drops.dangling }).toEqual({ stored: true, file: 1, dangling: 1 });
            const content = JSON.parse((await contentOf(canvas)).contentJson!) as { records: Array<{ id: string }> };
            expect(content.records.map((r) => r.id)).toEqual(['asset:own', DOCUMENT.id, PAGE.id, 'shape:own', TEXT.id]);
        });
    });

    it('a held file rings its uploader, or the owners once that person left, naming neither the file nor the page', async () => {
        const at = await page('Secret plans');
        const bad = await uploaded('bad.pdf', { page: at });
        const left = await uploaded('leos.pdf', { key: 'leo', page: at });
        await check(bad, FOUND);
        await prisma.tenantMembership.updateMany({ where: { tenantId: A, userId: users.leo! }, data: { status: 'DEACTIVATED' } });
        await check(left, { kind: 'UNCHECKABLE', engine: 'test', signature: 'Heuristics.Encrypted' });
        const bells = await prisma.notification.findMany({ where: { tenantId: A }, orderBy: { type: 'asc' } });
        expect(bells.map((b) => [b.userId, b.type, b.message, b.linkUrl])).toEqual([
            [users.meg, 'PM_FILE_QUARANTINED', 'A file you attached to a page was quarantined by the malware check. It cannot be downloaded.', `/t/${A}/pm/pages/${at}`],
            [users.owner, 'PM_FILE_UNCHECKED', 'A file a former member attached to a page could not be checked for malware. It is held and cannot be downloaded.', `/t/${A}/pm/pages/${at}`],
        ]);
        expect(bells.map(bellSubject)).toEqual([{ about: 'page', id: at }, { about: 'page', id: at }]);
    });

    it('holds a file to one place in the database, and its comment to that place', async () => {
        const file = await prisma.storedFile.findFirstOrThrow({ where: { tenantId: A, check: 'CLEAN' } });
        const comment = await addPageComment(ctx('meg'), ids.page!, { body: 'Here' });
        const plant = (row: Record<string, unknown>) =>
            prisma.attachment.create({ data: { tenantId: A, storedFileId: file.id, createdByUserId: users.meg!, ...row } as never }).then(
                () => 'stored',
                (err: Error) => /Attachment_\w+/.exec(err.message)?.[0] ?? err.message,
            );
        const outcomes = [
            await plant({ parent: 'PAGE', pageId: ids.page, workItemId: ids.item }),
            await plant({ parent: 'PAGE', workItemId: ids.item }),
            await plant({ parent: 'WORK_ITEM', pageId: ids.page }),
            await plant({ parent: 'COMMENT', commentId: comment.id }),
            await plant({ parent: 'COMMENT', commentId: comment.id, pageId: ids.page, workItemId: ids.item }),
            await plant({ parent: 'COMMENT', commentId: comment.id, pageId: ids.canvas }),
            await plant({ parent: 'WORK_ITEM', workItemId: ids.item, placement: 'EMBEDDED' }),
            await plant({ parent: 'COMMENT', commentId: comment.id, pageId: ids.page, placement: 'EMBEDDED' }),
        ];
        expect(outcomes).toEqual([...Array.from({ length: 5 }, () => 'Attachment_parent_columns'), 'Attachment_commentId_pageId_tenantId_fkey', 'Attachment_placement_parent', 'Attachment_placement_parent']);
    });

    it('closed, every route is a 404 and a comment takes no file', async () => {
        const id = await attached('closed.pdf');
        const draft = await uploaded('draft.pdf', { target: 'COMMENT' });
        process.env.PM_FILES = '';
        try {
            const list = await import('@/app/api/t/[tenantSlug]/pm/pages/[pageId]/attachments/route');
            const tenantSlug = signIn('meg');
            const listed = await list.GET(new NextRequest(`${APP}/x`), { params: Promise.resolve({ tenantSlug, pageId: ids.page! }) });
            expect([listed.status, (await get('meg', ids.page!, id)).status, (await get('meg', ids.page!, id, '?token=x')).status, (await remove('meg', ids.page!, id)).status, (await remove('meg', ids.page!, id, 'c')).status, (await create('meg', ids.page!)).status]).toEqual(Array.from({ length: 6 }, () => 404));
            expect(await reasonOf(addPageComment(ctx('meg'), ids.page!, { body: 'x', uploadIds: [draft] }))).toBe('UPLOADS_NOT_READY');
        } finally {
            process.env.PM_FILES = '1';
        }
    });

    it('another workspace neither reads nor plants a row on this one’s page', async () => {
        const b = contexts.ownerB!;
        const id = await attached('ours.pdf');
        const as = <T>(fn: (db: never) => Promise<T>) => runInTenantContext(b, fn as never) as Promise<T>;
        expect(await as((db: PrismaClient) => db.attachment.count({ where: { id } }))).toBe(0);
        const planted = await as((db: PrismaClient) => db.fileUpload.create({ data: { tenantId: A, uploadedByUserId: users.ownerB!, parent: 'PAGE', pageId: ids.page!, fileName: 'x', byteCount: BigInt(1), expiresAt: new Date() } })).then(() => 'stored', () => 'refused');
        expect(planted).toBe('refused');
    });

    it('keeps the audit chain whole', async () => {
        expect((await verifyAuditChain(A)).valid).toBe(true);
    });
});
