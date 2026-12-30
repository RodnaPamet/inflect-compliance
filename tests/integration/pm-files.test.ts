/**
 * Files in the PM module (Islestone module A31a), against a real database as
 * `app_user`, with Platform's local store and a staging volume in a temporary
 * directory, a clamd answering on a local port, and the job queue captured:
 *
 *   - the catalogue: the CHECKs (the key derived from the row, the check's
 *     outcome columns, names only as ciphertext), the write-once and the
 *     removal trigger, row-level security forced, what app_user may not do;
 *   - an upload through the real tus routes, in two chunks; who may start one;
 *     the limits, the caps and two starts racing for the last bytes; anyone
 *     else's upload is a 404; a stop returns the reservation;
 *   - the check: clean, quarantined, held, refused, retried to its end, its
 *     parent gone, its file purged half way; the stored type is the bytes';
 *   - the sweep, the nightly purge and the purge of a deleted workspace, each
 *     to the last object in the store;
 *   - Settings, Files; the audit of ids and byte counts, never a name;
 *   - two-workspace isolation.
 *
 * Islestone's `tests/integration/{files,files-isolation,file-check-spoofing,
 * attachments-api}.test.ts` (sub-phases 4.4a and 4.4b; its ADR 0017 and owner
 * decisions 448 to 465), same licensor.
 */
import { PrismaClient, type Role } from '@prisma/client';
import { randomUUID } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { NextRequest } from 'next/server';

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-files-'));
// Platform's local store reads its root once, when it is loaded.
process.env.FILE_STORAGE_ROOT = path.join(ROOT, 'store');
process.env.PM_FILE_UPLOAD_STAGING_PATH = path.join(ROOT, 'staging');

const mockSession = jest.fn();
jest.mock('@/lib/auth', () => ({ __esModule: true, ...jest.requireActual('@/lib/auth'), getSessionOrThrow: (...a: unknown[]) => mockSession(...a) }));
const mockQueued: Array<{ name: string; data: Record<string, string>; delay: number }> = [];
jest.mock('@/app-layer/jobs/queue', () => ({
    enqueue: async (name: string, data: Record<string, string>, opts?: { delay?: number }) => {
        mockQueued.push({ name, data, delay: opts?.delay ?? 0 });
        return { id: `job-${mockQueued.length}` };
    },
}));

import { buildTenantSystemJobContext } from '@/app-layer/context-system';
import type { RequestContext } from '@/app-layer/types';
import { purgeWorkspaceAttachments } from '@/app-layer/usecases/pm/attachment-purge';
import { CHECK_RETRY_MINUTES, checkUpload, type FileCheckDeps } from '@/app-layer/usecases/pm/file-check';
import { getFileSettings, getFileUsage, setFileSettings } from '@/app-layer/usecases/pm/file-settings';
import { sweepWorkspaceFiles } from '@/app-layer/usecases/pm/file-sweep';
import { finishUpload, startUpload } from '@/app-layer/usecases/pm/file-upload';
import { createProject, setProjectArchived } from '@/app-layer/usecases/pm/project';
import { createTeam } from '@/app-layer/usecases/pm/team';
import { createWorkItem, deleteWorkItem } from '@/app-layer/usecases/pm/work-item';
import { listWorkItemTypes } from '@/app-layer/usecases/pm/work-item-type';
import { purgeSoftDeletedTenants } from '@/app-layer/usecases/tenant-purge';
import { verifyAuditChain } from '@/lib/audit';
import { runInTenantContext } from '@/lib/db-context';
import { runPmFileCheck } from '@/lib/modules/pm/jobs';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { ATTACHMENT_ID_HEADER, COMMENT_UPLOADS_MAX } from '@/lib/pm/files/attachments';
import { stagedUploadPath } from '@/lib/pm/files/config';
import { resetScannerHealthForTests, type FileScanner } from '@/lib/pm/files/scanner';
import { resetTusServerForTests } from '@/lib/pm/files/tus';
import { hashForLookup } from '@/lib/security/encryption';

import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { eicarTestString, LocalClamd } from '../helpers/pm-files-clamd';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const A = `pm-fil-a-${SUITE}`;
const B = `pm-fil-b-${SUITE}`;
const C = `pm-fil-c-${SUITE}`;
const TENANTS = [A, B, C];
const ORG = `pm-fil-org-${SUITE}`;
const APP = 'http://localhost:3000';
const DAY = 86_400_000;
const KB = 1024;

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000100000500010d0a2db40000000049454e44ae426082', 'hex');
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n', 'latin1');
const EXE = Buffer.concat([Buffer.from('4d5a90000300000004000000ffff0000', 'hex'), Buffer.alloc(200)]);

const ENV = ['MODULE_PREVIEW_PM_TENANTS', 'PM_FILES', 'CLAMAV_HOST', 'STORAGE_PROVIDER', 'PM_FILE_MAX_BYTES', 'PM_FILE_WORKSPACE_MAX_BYTES', 'APP_URL', 'RATE_LIMIT_ENABLED'] as const;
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

describeFn("the PM module's files, end to end against a local store and scanner", () => {
    const clamd = new LocalClamd();
    const ctx = (key: string): RequestContext => ({ ...contexts[key]!, requestId: `${SUITE}-${randomUUID()}` });
    const system = (tenantId = A) => buildTenantSystemJobContext({ tenantId, job: 'pm-file-check' });

    async function mk(key: string, pmRole: string, inflectRole: Role, tenantId: string): Promise<void> {
        const email = `pm-fil-${key}-${SUITE}@example.com`;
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

    const signIn = (key: string) => mockSession.mockResolvedValue({ userId: users[key], tenantId: contexts[key]!.tenantId, email: '', role: 'READER', membershipTenantIds: [contexts[key]!.tenantId], mfaPendingTenantIds: [] });
    const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');
    const TUS = { 'tus-resumable': '1.0.0' };

    /** One request to an upload route, as the signed-in person. */
    async function call(key: string, method: 'POST' | 'PATCH' | 'HEAD' | 'DELETE', at: string | null, headers: Record<string, string> = {}, body?: Buffer): Promise<Response> {
        signIn(key);
        const tenantSlug = contexts[key]!.tenantId;
        const url = `${APP}/api/t/${tenantSlug}/pm/uploads${at ? `/${at}` : ''}`;
        const req = new NextRequest(url, { method, headers: { ...TUS, ...headers }, ...(body ? { body: new Uint8Array(body) } : {}) });
        if (!at) return (await import('@/app/api/t/[tenantSlug]/pm/uploads/route')).POST(req, { params: Promise.resolve({ tenantSlug }) });
        const route = await import('@/app/api/t/[tenantSlug]/pm/uploads/[uploadId]/route');
        return route[method as 'PATCH' | 'HEAD' | 'DELETE'](req, { params: Promise.resolve({ tenantSlug, uploadId: at }) });
    }
    const create = (key: string, bytes: number, fileName = 'plan.pdf', headers: Record<string, string> = {}) =>
        call(key, 'POST', null, { 'upload-length': String(bytes), 'upload-metadata': `filename ${b64(fileName)},parent ${b64('WORK_ITEM')},workItemId ${b64(ids.item!)}`, ...headers });
    const chunk = (key: string, id: string, offset: number, bytes: Buffer) => call(key, 'PATCH', id, { 'upload-offset': String(offset), 'content-type': 'application/offset+octet-stream' }, bytes);

    /** An upload started, staged and finished as the usecases do it, not yet checked. */
    async function finished(bytes: Buffer, fileName: string, opts: { key?: string; item?: string; parent?: 'WORK_ITEM' | 'COMMENT' } = {}): Promise<string> {
        const who = ctx(opts.key ?? 'meg');
        const upload = await startUpload(who, { parent: opts.parent ?? 'WORK_ITEM', workItemId: opts.item ?? ids.item!, fileName, byteCount: BigInt(bytes.length) });
        fs.mkdirSync(path.dirname(stagedUploadPath(upload.id)), { recursive: true });
        fs.writeFileSync(stagedUploadPath(upload.id), bytes);
        await finishUpload(who, upload.id);
        return upload.id;
    }
    const check = async (uploadId: string, deps?: FileCheckDeps, tenantId = A) => (await checkUpload(await system(tenantId), uploadId, deps)).outcome;
    const uploadRow = (id: string) => prisma.fileUpload.findUniqueOrThrow({ where: { id } });
    const fileOf = async (uploadId: string) => prisma.storedFile.findUniqueOrThrow({ where: { id: (await uploadRow(uploadId)).storedFileId! } });
    const attachmentsOf = (storedFileId: string) => prisma.attachment.findMany({ where: { storedFileId } });
    const usage = async (tenantId = A) => {
        const row = await prisma.tenantFileUsage.findUnique({ where: { tenantId } });
        return { stored: Number(row?.byteCount ?? 0), reserved: Number(row?.reservedByteCount ?? 0) };
    };
    const audits = (action: string, tenantId = A) => prisma.auditLog.findMany({ where: { tenantId, action }, orderBy: { createdAt: 'asc' } });
    const objects = (tenantId = A): string[] => {
        const root = path.join(ROOT, 'store', 'tenants', tenantId);
        if (!fs.existsSync(root)) return [];
        return (fs.readdirSync(root, { recursive: true, withFileTypes: true }) as fs.Dirent[]).filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name).slice(path.join(ROOT, 'store').length + 1)).sort();
    };
    const answering = (verdict: Awaited<ReturnType<FileScanner['scan']>>, during?: () => Promise<void>): FileCheckDeps => ({
        scanner: {
            scan: async () => {
                await during?.();
                return verdict;
            },
        },
    });
    const NO_ANSWER = answering({ kind: 'ERROR', detail: 'down' });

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
        await mk('vic', 'VIEWER', 'READER', A);
        await mk('ownerB', 'OWNER', 'OWNER', B);
        await mk('ownerC', 'OWNER', 'OWNER', C);
        for (const [key, tag] of [['owner', 'a'], ['ownerB', 'b'], ['ownerC', 'c']] as const) {
            const team = await createTeam(ctx(key), { name: 'Files' });
            ids[`${tag}:project`] = (await createProject(ctx(key), { teamId: team.id, name: 'Files', keyPrefix: `FIL${tag.toUpperCase()}` })).id;
            ids[`${tag}:type`] = (await listWorkItemTypes(ctx(key)))[0]!.id;
        }
        ids.item = await item('owner', 'a', 'Has files');
        ids.itemB = await item('ownerB', 'b', 'Has files');
        ids.itemC = await item('ownerC', 'c', 'Has files');
    });
    const item = async (key: string, tag: string, title: string) => (await createWorkItem(ctx(key), { projectId: ids[`${tag}:project`]!, typeId: ids[`${tag}:type`]!, title } as never)).id;

    afterEach(() => {
        clamd.answer = null;
        clamd.mute = false;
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

    describe('an upload through its routes', () => {
        it('goes up in chunks, is attached when the last arrives, and its check stores it clean', async () => {
            const bytes = Buffer.concat([PDF, Buffer.alloc(3 * KB, 'x')]);
            const started = await create('meg', bytes.length, 'Договор <b>final</b>.pdf');
            expect(started.status).toBe(201);
            const location = started.headers.get('location')!;
            expect(location).toMatch(new RegExp(`^/api/t/${A}/pm/uploads/[a-z0-9]+$`));
            const id = location.split('/').pop()!;
            expect(await usage()).toEqual({ stored: 0, reserved: bytes.length });

            const first = await chunk('meg', id, 0, bytes.subarray(0, KB));
            expect([first.status, first.headers.get('upload-offset')]).toEqual([204, String(KB)]);
            const probe = await call('meg', 'HEAD', id);
            expect([probe.status, probe.headers.get('upload-offset'), probe.headers.get('upload-length')]).toEqual([200, String(KB), String(bytes.length)]);
            mockQueued.length = 0;
            const last = await chunk('meg', id, KB, bytes.subarray(KB));
            expect(last.status).toBe(204);
            expect(mockQueued).toEqual([{ name: 'pm-file-check', data: { tenantId: A, uploadId: id }, delay: 0 }]);

            const [attached] = await attachmentsOf((await uploadRow(id)).storedFileId!);
            expect(last.headers.get(ATTACHMENT_ID_HEADER)).toBe(attached!.id);
            expect(attached).toMatchObject({ parent: 'WORK_ITEM', workItemId: ids.item, createdByUserId: users.meg, deletedAt: null });

            // The job, as the worker runs it, against the scanner on its port.
            expect(await runPmFileCheck({ tenantId: A, uploadId: id })).toEqual({ outcome: 'CLEAN' });
            const file = await fileOf(id);
            expect(file).toMatchObject({ check: 'CLEAN', contentType: 'application/pdf', checkEngine: 'clamav', provider: 'LOCAL', uploadedByUserId: users.meg });
            expect(file.storageKey).toBe(`tenants/${A}/pm-files/${file.createdAt.toISOString().slice(0, 7).replace('-', '/')}/${file.id}`);
            expect(fs.readFileSync(path.join(ROOT, 'store', file.storageKey!)).equals(bytes)).toBe(true);
            expect(fs.existsSync(stagedUploadPath(id))).toBe(false);
            expect(await usage()).toEqual({ stored: bytes.length, reserved: 0 });
            ids.cleanUpload = id;
        });

        it('the name is stored encrypted, sanitised for the application, and in no audit entry', async () => {
            const file = await fileOf(ids.cleanUpload!);
            const [raw] = await prisma.$queryRaw<Array<{ fileName: string }>>`SELECT "fileName" FROM "pm"."StoredFile" WHERE "id" = ${file.id}`;
            expect(raw!.fileName).toMatch(/^v[12]:/);
            const read = await runInTenantContext(ctx('meg'), (db) => db.storedFile.findUniqueOrThrow({ where: { id: file.id }, select: { fileName: true } }));
            expect(read.fileName).toBe('Договор final.pdf');
            const trail = JSON.stringify(await prisma.auditLog.findMany({ where: { tenantId: A } }));
            expect([trail.includes('Договор'), trail.includes('final.pdf'), trail.includes(file.sha256!), trail.includes(file.storageKey!)]).toEqual([false, false, false, false]);
            expect((await audits('ATTACHMENT_ADDED')).map((e) => e.metadataJson ?? e.detailsJson).length).toBe(1);
        });

        it('is the uploader’s alone, and ends with a stop that returns its bytes', async () => {
            const before = await usage();
            const id = (await create('meg', 5 * KB)).headers.get('location')!.split('/').pop()!;
            const others = await Promise.all((['PATCH', 'HEAD', 'DELETE'] as const).map((m) => call('otto', m, id, m === 'PATCH' ? { 'upload-offset': '0', 'content-type': 'application/offset+octet-stream' } : {}, m === 'PATCH' ? PDF : undefined)));
            expect(others.map((r) => r.status)).toEqual([404, 404, 404]);
            expect((await usage()).reserved).toBe(before.reserved + 5 * KB);
            expect((await call('meg', 'DELETE', id)).status).toBe(204);
            expect(await usage()).toEqual(before);
            expect((await call('meg', 'HEAD', id)).status).toBe(404);
            expect(fs.existsSync(stagedUploadPath(id))).toBe(false);
        });

        it('answers the method it was sent with, never one a header names: no staged byte is read back, nothing is dropped', async () => {
            const before = await usage();
            const bytes = Buffer.concat([PDF, Buffer.alloc(KB, 's')]);
            const id = (await create('meg', 2 * KB + PDF.length)).headers.get('location')!.split('/').pop()!;
            expect((await chunk('meg', id, 0, bytes)).status).toBe(204);
            const reserved = (await usage()).reserved;

            for (const [method, named] of [['HEAD', 'DELETE'], ['PATCH', 'DELETE'], ['HEAD', 'GET'], ['PATCH', 'GET']] as const) {
                const answer = await call('meg', method, id, { 'x-http-method-override': named });
                expect([method, named, answer.status, (await answer.text()).includes('sss')]).toEqual([method, named, 400, false]);
            }
            const refused = await create('meg', KB, 'plan.pdf', { 'x-http-method-override': 'GET' });
            expect(refused.status).toBe(400);

            // The upload is as it was, and the refused start reserved nothing.
            expect((await usage()).reserved).toBe(reserved);
            const probe = await call('meg', 'HEAD', id);
            expect([probe.status, probe.headers.get('upload-offset')]).toEqual([200, String(bytes.length)]);
            expect((await call('meg', 'DELETE', id)).status).toBe(204);
            expect(await usage()).toEqual(before);
        });

        it('ends for whoever loses the project while it goes up: nothing more is taken, nothing attached, and stopping it returns the bytes (8.4b)', async () => {
            const closed = (await createProject(ctx('owner'), { teamId: (await prisma.project.findUniqueOrThrow({ where: { id: ids['a:project']! } })).teamId!, name: 'Tender', keyPrefix: 'FILT' })).id;
            const inIt = { tenantId: A, projectId: closed, userId: users.meg! };
            await prisma.projectMember.create({ data: { ...inIt, addedById: users.owner! } });
            await prisma.project.update({ where: { id: closed }, data: { isPrivate: true } });
            const make = async (title: string) => (await createWorkItem(ctx('meg'), { projectId: closed, typeId: ids['a:type']!, title } as never)).id;
            const [half, whole] = [await make('Half'), await make('Whole')];
            const begin = async (workItemId: string) => (await startUpload(ctx('meg'), { parent: 'WORK_ITEM', workItemId, fileName: 'offer.pdf', byteCount: BigInt(PDF.length) })).id;
            const begun = await call('meg', 'POST', null, { 'upload-length': String(PDF.length), 'upload-metadata': `filename ${b64('offer.pdf')},parent ${b64('WORK_ITEM')},workItemId ${b64(half)}` });
            const uploading = begun.headers.get('location')!.split('/').pop()!;
            expect((await chunk('meg', uploading, 0, PDF.subarray(0, 10))).status).toBe(204);
            const sent = await begin(whole);
            const before = await usage();

            await prisma.projectMember.deleteMany({ where: inIt });
            expect((await chunk('meg', uploading, 10, PDF.subarray(10))).status).toBe(404);
            expect((await call('meg', 'HEAD', uploading)).status).toBe(404);
            // The last byte arrived a moment before; what is asked as it is attached refuses it.
            expect(await reasonOf(finishUpload(ctx('meg'), sent))).toBe('404 Upload not found');
            expect(await prisma.attachment.count({ where: { workItemId: { in: [half, whole] } } })).toBe(0);
            for (const id of [uploading, sent]) expect((await call('meg', 'DELETE', id)).status).toBe(204);
            expect((await usage()).reserved).toBe(before.reserved - 2 * PDF.length);
        });

        it('refuses another site, a viewer, an empty file and headers that say nothing', async () => {
            const bodies = async (r: Response) => ({ status: r.status, body: await r.json() }) as { status: number; body: { error?: { code?: string; details?: { reason?: string } } } };
            const cross = await bodies(await create('meg', KB, 'a.pdf', { 'sec-fetch-site': 'cross-site' }));
            expect([cross.status, cross.body.error?.code]).toEqual([403, 'CROSS_SITE_REFUSED']);
            expect((await create('vic', KB)).status).toBe(403);
            expect((await create('meg', 0)).status).toBe(400);
            expect((await call('meg', 'POST', null, { 'upload-defer-length': '1' })).status).toBe(400);
            expect(await audits('AUTHZ_DENIED')).not.toHaveLength(0);
        });

        it('closed, every file route is a 404 and a queued check does nothing', async () => {
            process.env.PM_FILES = '';
            try {
                expect((await create('meg', KB)).status).toBe(404);
                expect((await call('meg', 'HEAD', ids.cleanUpload!)).status).toBe(404);
                expect(await runPmFileCheck({ tenantId: A, uploadId: ids.cleanUpload! })).toBeNull();
            } finally {
                process.env.PM_FILES = '1';
            }
        });
    });

    describe('what may be started', () => {
        const start = (over: Partial<Parameters<typeof startUpload>[1]> = {}, key = 'meg') => reasonOf(startUpload(ctx(key), { parent: 'WORK_ITEM', workItemId: ids.item!, fileName: 'a.txt', byteCount: BigInt(KB), ...over }));

        it('not while the store or the scanner is missing, nor in an archived project, nor on another workspace’s item', async () => {
            clamd.mute = true;
            resetScannerHealthForTests();
            expect(await start()).toBe('FILE_CHECKS_UNAVAILABLE');
            clamd.mute = false;
            resetScannerHealthForTests();
            process.env.STORAGE_PROVIDER = 's3';
            expect(await start()).toBe('FILE_STORAGE_OFF');
            process.env.STORAGE_PROVIDER = 'local';
            expect(await start({ workItemId: ids.itemB! })).toMatch(/^404/);
            await setProjectArchived(ctx('owner'), ids['a:project']!, true);
            expect(await start()).not.toBe('no error');
            await setProjectArchived(ctx('owner'), ids['a:project']!, false);
        });

        it("past the workspace's own limits, and while attachments are off, each a refusal with its reason", async () => {
            const { stored } = await usage();
            await setFileSettings(ctx('owner'), { maxFileBytes: 2 * KB, maxWorkspaceBytes: stored + 3 * KB, attachmentsOn: true });
            expect(await start({ byteCount: BigInt(2 * KB + 1) })).toBe('FILE_TOO_LARGE');
            // Two at once for the last bytes: exactly one gets them.
            const race = await Promise.all([start({ byteCount: BigInt(2 * KB) }), start({ byteCount: BigInt(2 * KB) }, 'otto')]);
            expect(race.sort()).toEqual(['FILE_LIMIT_REACHED', 'no error']);
            await setFileSettings(ctx('owner'), { maxFileBytes: null, maxWorkspaceBytes: null, attachmentsOn: false });
            expect(await start()).toBe('ATTACHMENTS_OFF');
            await setFileSettings(ctx('owner'), { maxFileBytes: null, maxWorkspaceBytes: null, attachmentsOn: true });
        });

        it('a comment takes at most twenty files', async () => {
            const other = await item('owner', 'a', 'Many drafts');
            const all: string[] = [];
            for (let i = 0; i <= COMMENT_UPLOADS_MAX; i++) all.push(await start({ parent: 'COMMENT', workItemId: other, byteCount: BigInt(1) }));
            expect([all.filter((r) => r === 'no error').length, all.at(-1)]).toEqual([COMMENT_UPLOADS_MAX, 'TOO_MANY_ATTACHMENTS']);
        });
    });

    describe('the check', () => {
        it('stores by the bytes, not the name: a page called an image is text, a picture with an archive behind it a picture', async () => {
            const html = await finished(Buffer.from('<!doctype html><script>alert(1)</script>'), 'cat.png');
            const mixed = await finished(Buffer.concat([PNG, Buffer.from('504b0304140000000000', 'hex')]), 'cat.zip');
            expect([await check(html), await check(mixed)]).toEqual(['CLEAN', 'CLEAN']);
            expect([(await fileOf(html)).contentType, (await fileOf(mixed)).contentType]).toEqual(['text/plain', 'image/png']);
        });

        it('malware is quarantined apart and audited by its signature; what the scanner cannot open is held at once', async () => {
            const bad = await finished(Buffer.from(eicarTestString(), 'latin1'), 'invoice.txt');
            expect(await check(bad)).toBe('QUARANTINED');
            const file = await fileOf(bad);
            expect(file.storageKey).toContain(`tenants/${A}/pm-held/`);
            expect((await uploadRow(bad)).failure).toBe('QUARANTINED');
            const [entry] = await audits('FILE_QUARANTINED');
            expect(entry).toMatchObject({ entityId: file.id });
            expect(JSON.stringify(entry)).toContain('Win.Test.EICAR_HDB-1');

            clamd.answer = () => 'stream: Heuristics.Encrypted.Zip FOUND';
            const locked = await finished(Buffer.from('504b0304140001000800', 'hex'), 'locked.zip');
            expect(await check(locked)).toBe('UNCHECKED');
            expect((await fileOf(locked)).checkAttempts).toBe(0);
            ids.held = file.id;
        });

        it('a program is refused whatever its name: no attachment, no file, its bytes back', async () => {
            const before = await usage();
            const id = await finished(EXE, 'invoice.pdf');
            const fileId = (await uploadRow(id)).storedFileId!;
            expect(await check(id)).toBe('TYPE_REFUSED');
            expect(await uploadRow(id)).toMatchObject({ failure: 'TYPE_REFUSED', storedFileId: null });
            expect([await prisma.storedFile.count({ where: { id: fileId } }), await prisma.attachment.count({ where: { storedFileId: fileId } })]).toEqual([0, 0]);
            expect(await usage()).toEqual(before);
            expect(fs.existsSync(stagedUploadPath(id))).toBe(false);
        });

        it('no answer is asked again after 1, 5, 30, 120 and 360 minutes, then held: never clean without a scan', async () => {
            const id = await finished(PDF, 'slow.pdf');
            const waits: number[] = [];
            let at = Date.now();
            const attempt = async () => {
                const outcome = await check(id, { ...NO_ANSWER, now: () => new Date(at), scheduleRetry: async (ms) => void waits.push(ms / 60_000) });
                at = ((await fileOf(id)).nextCheckAt ?? new Date(at)).getTime() + 1;
                return outcome;
            };
            expect(await attempt()).toBe('RETRY');
            // Not due yet: a second run is turned away.
            expect(await check(id, { ...NO_ANSWER, now: () => new Date(at - 30_000) })).toBe('LEASED');
            const rest = [await attempt(), await attempt(), await attempt(), await attempt(), await attempt()];
            expect(rest).toEqual(['RETRY', 'RETRY', 'RETRY', 'RETRY', 'UNCHECKED']);
            expect(waits).toEqual([...CHECK_RETRY_MINUTES]);
            expect(await fileOf(id)).toMatchObject({ check: 'UNCHECKED', nextCheckAt: null, checkAttempts: 5 });
            expect((await audits('FILE_UNCHECKED')).length).toBeGreaterThanOrEqual(2);

            const without = await finished(PDF, 'none.pdf');
            expect(await check(without, { scanner: null })).toBe('RETRY');
        });

        it('staged bytes of another size than the reserved ones are never checked, and a file whose bytes stay gone goes with its reservation', async () => {
            let at = 0;
            /** The next attempt, the moment it is due. */
            const attempt = async (id: string) => {
                at = (await fileOf(id)).nextCheckAt!.getTime() + 1;
                return check(id, { now: () => new Date(at) });
            };
            const swapped = await finished(PDF, 'swapped.pdf');
            fs.writeFileSync(stagedUploadPath(swapped), Buffer.concat([PDF, PDF]));
            expect(await attempt(swapped)).toBe('RETRY');
            expect(await fileOf(swapped)).toMatchObject({ check: 'PENDING', checkAttempts: 1, storageKey: null });
            fs.writeFileSync(stagedUploadPath(swapped), PDF);
            expect(await attempt(swapped)).toBe('CLEAN');

            const before = await usage();
            const gone = await finished(PDF, 'gone.pdf');
            const file = (await fileOf(gone)).id;
            fs.rmSync(stagedUploadPath(gone));
            const outcomes: string[] = [];
            for (let i = 0; i <= CHECK_RETRY_MINUTES.length; i++) outcomes.push(await attempt(gone));
            expect(outcomes).toEqual([...CHECK_RETRY_MINUTES.map(() => 'RETRY'), 'LOST']);
            expect([await prisma.storedFile.count({ where: { id: file } }), (await attachmentsOf(file)).length]).toEqual([0, 0]);
            await sweepWorkspaceFiles(await system(), new Date(at));
            expect(await usage()).toEqual(before);
        });

        it('an item gone before the check returns the bytes; one purged during it leaves no object behind', async () => {
            const gone = await item('owner', 'a', 'Goes first');
            // Its last byte arrived and its finish did not run: the check claims it.
            const early = (await startUpload(ctx('meg'), { parent: 'WORK_ITEM', workItemId: gone, fileName: 'early.pdf', byteCount: BigInt(PDF.length) })).id;
            await prisma.fileUpload.update({ where: { id: early }, data: { completedAt: new Date() } });
            const before = await usage();
            await deleteWorkItem(ctx('owner'), gone);
            expect(await check(early)).toBe('PARENT_GONE');
            expect((await usage()).reserved).toBe(before.reserved - PDF.length);

            const id = await finished(PDF, 'late.pdf');
            const fileId = (await uploadRow(id)).storedFileId!;
            const outcome = await check(
                id,
                answering({ kind: 'CLEAN', engine: 'clamav' }, async () => {
                    await prisma.attachment.deleteMany({ where: { storedFileId: fileId } });
                    await prisma.storedFile.delete({ where: { id: fileId } });
                }),
            );
            expect(outcome).toBe('GONE');
            expect(objects().filter((k) => k.endsWith(fileId))).toEqual([]);
        });
    });

    describe('the sweep and the nightly purge', () => {
        it('queues what no check took, ends what nobody finished, and deletes the bytes of removed files', async () => {
            const now = Date.now();
            const forgotten = await finished(PDF, 'forgotten.pdf');
            const abandoned = (await startUpload(ctx('meg'), { parent: 'WORK_ITEM', workItemId: ids.item!, fileName: 'half.bin', byteCount: BigInt(7 * KB) })).id;
            fs.writeFileSync(stagedUploadPath(abandoned), Buffer.alloc(KB));
            await prisma.fileUpload.update({ where: { id: abandoned }, data: { expiresAt: new Date(now - 1) } });
            const before = await usage();
            const expiries = (await audits('FILE_UPLOADS_EXPIRED')).length;
            mockQueued.length = 0;
            const ctxS = await system();
            const swept = await sweepWorkspaceFiles(ctxS, new Date(now + 60_000));
            expect(mockQueued.map((j) => j.data.uploadId)).toContain(forgotten);
            expect(swept.expired).toBe(1);
            expect(await prisma.fileUpload.count({ where: { id: abandoned } })).toBe(0);
            expect((await usage()).reserved).toBe(before.reserved - 7 * KB);
            expect(fs.existsSync(stagedUploadPath(abandoned))).toBe(false);
            expect(await prisma.storedFileRemoval.count({ where: { tenantId: A } })).toBe(0);
            expect((await audits('FILE_UPLOADS_EXPIRED')).length).toBe(expiries + 1);
            expect(await check(forgotten)).toBe('CLEAN');
        });

        it('deletes what a stopped process left on the staging volume a day ago, and nothing else there (#6906)', async () => {
            const staging = path.dirname(stagedUploadPath('a'.repeat(25)));
            const outside = path.join(ROOT, 'outside');
            fs.mkdirSync(outside);
            const now = Date.now();
            const at = (hours: number) => new Date(now - hours * 3_600_000);
            const write = (file: string, hours: number) => {
                fs.mkdirSync(path.dirname(file), { recursive: true });
                fs.writeFileSync(file, 'left');
                fs.utimesSync(file, at(hours), at(hours));
                return file;
            };
            const old = [`pdf-${randomUUID()}`, `import-${randomUUID()}.part`].map((name) => write(path.join(staging, name), 25));
            const kept = [
                // Still being written, or waiting for its transaction.
                write(path.join(staging, `pdf-${randomUUID()}`), 23),
                write(path.join(staging, `import-${randomUUID()}.part`), 23),
                // Not a name the module gives a temporary file.
                write(path.join(staging, 'pdf-invoice'), 900),
                write(path.join(staging, `pdf-${randomUUID()}.json`), 900),
                write(path.join(staging, `import-${randomUUID()}`), 900),
                write(path.join(staging, 'b'.repeat(25)), 900),
                // Not directly in the folder, and not in it at all.
                write(path.join(staging, 'imports', `import-${randomUUID()}.part`), 900),
                write(path.join(outside, `pdf-${randomUUID()}`), 900),
            ];
            const target = kept.at(-1)!;
            const link = path.join(staging, `pdf-${randomUUID()}`);
            fs.symlinkSync(target, link);
            fs.lutimesSync(link, at(900), at(900));
            const folder = path.join(staging, `import-${randomUUID()}.part`);
            write(path.join(folder, 'inside'), 900);
            fs.utimesSync(folder, at(900), at(900));

            // Whoever's sweep comes first: the files name no workspace.
            expect((await sweepWorkspaceFiles(await system(B), new Date(now))).leftovers).toBe(2);
            expect(old.filter((f) => fs.existsSync(f))).toEqual([]);
            expect([...kept, link, path.join(folder, 'inside')].filter((f) => !fs.existsSync(f))).toEqual([]);
            expect((await sweepWorkspaceFiles(await system(), new Date(now))).leftovers).toBe(0);
            for (const f of [...kept, link, folder]) fs.rmSync(f, { recursive: true });
        });

        it('a removed attachment and a held file go after thirty days, then their files, then their objects', async () => {
            const id = await finished(PDF, 'removed.pdf');
            await check(id);
            const file = await fileOf(id);
            await prisma.attachment.updateMany({ where: { storedFileId: file.id }, data: { deletedAt: new Date(), deletionId: randomUUID() } });
            const heldKey = (await prisma.storedFile.findUniqueOrThrow({ where: { id: ids.held! } })).storageKey!;
            const ctxS = await system();
            const soon = await purgeWorkspaceAttachments(ctxS, new Date(Date.now() + 29 * DAY));
            expect(soon).toEqual({ heldAttachments: 0, removedAttachments: 0, files: 0, bytes: 0 });
            const kept = await usage();
            const later = await purgeWorkspaceAttachments(ctxS, new Date(Date.now() + 31 * DAY));
            expect(later.removedAttachments).toBe(1);
            expect(later.heldAttachments).toBeGreaterThanOrEqual(1);
            expect((await usage()).stored).toBe(kept.stored - later.bytes);
            expect(await prisma.storedFile.count({ where: { id: { in: [file.id, ids.held!] } } })).toBe(0);
            expect(objects()).toEqual(expect.arrayContaining([file.storageKey, heldKey]));
            const swept = await sweepWorkspaceFiles(ctxS);
            expect(swept.removed).toBeGreaterThanOrEqual(2);
            expect(objects().filter((k) => k === file.storageKey || k === heldKey)).toEqual([]);
            // The counter is the sum of what is stored, whatever happened above.
            const [sum] = await prisma.$queryRaw<Array<{ n: bigint }>>`SELECT COALESCE(sum("byteCount"), 0)::bigint AS n FROM "pm"."StoredFile" WHERE "tenantId" = ${A} AND "check" <> 'PENDING'`;
            expect((await usage()).stored).toBe(Number(sum!.n));
        });
    });

    it('the purge of a deleted workspace deletes its objects and its staged chunks with its rows', async () => {
        const stored = await finished(PDF, 'c.pdf', { key: 'ownerC', item: ids.itemC! });
        expect(await check(stored, undefined, C)).toBe('CLEAN');
        const staged = (await startUpload(ctx('ownerC'), { parent: 'WORK_ITEM', workItemId: ids.itemC!, fileName: 'half.bin', byteCount: BigInt(KB) })).id;
        fs.writeFileSync(stagedUploadPath(staged), Buffer.alloc(10));
        expect(objects(C)).toHaveLength(1);
        await prisma.tenant.update({ where: { id: C }, data: { deletedAt: new Date() } });

        const [dry] = await purgeSoftDeletedTenants({ tenantId: C, dryRun: true });
        expect(dry!.deleted['pm.StoredFile']).toBe(1);
        expect(objects(C)).toHaveLength(1);
        await purgeSoftDeletedTenants({ tenantId: C });
        expect(objects(C)).toEqual([]);
        expect(fs.existsSync(stagedUploadPath(staged))).toBe(false);
        expect([await prisma.storedFile.count({ where: { tenantId: C } }), await prisma.fileUpload.count({ where: { tenantId: C } }), await prisma.storedFileRemoval.count({ where: { tenantId: C } })]).toEqual([0, 0, 0]);
    });

    describe('Settings, Files', () => {
        it('limits at or under the ceiling, by the version read, audited with what changed; a member is refused', async () => {
            const read = await getFileSettings(ctx('owner'));
            expect(read).toMatchObject({ maxFileBytes: null, attachmentsOn: true, ceilings: { maxFileBytes: 100 * KB * KB } });
            const next = await setFileSettings(ctx('owner'), { maxFileBytes: 5 * KB, maxWorkspaceBytes: null, attachmentsOn: true }, read.version);
            expect(next).toMatchObject({ version: read.version + 1, effective: { maxFileBytes: 5 * KB } });
            expect(await reasonOf(setFileSettings(ctx('owner'), { maxFileBytes: null, maxWorkspaceBytes: null, attachmentsOn: true }, read.version))).toBe('VERSION_CONFLICT');
            expect(await reasonOf(setFileSettings(ctx('owner'), { maxFileBytes: 101 * KB * KB, maxWorkspaceBytes: null, attachmentsOn: true }))).toBe('FILE_LIMIT_ABOVE_CEILING');
            expect(await reasonOf(setFileSettings(ctx('meg'), { maxFileBytes: null, maxWorkspaceBytes: null, attachmentsOn: false }))).toBe('PM_ADMIN_MANAGE_REQUIRED');
            expect(await getFileUsage(ctx('owner'))).toMatchObject({ storageConfigured: true, scannerConfigured: true, byteCount: (await usage()).stored });
            await setFileSettings(ctx('owner'), { maxFileBytes: null, maxWorkspaceBytes: null, attachmentsOn: true });
        });
    });

    describe('the catalogue', () => {
        const refused = (run: () => Promise<unknown>) => reasonOf(run().then(() => undefined));

        it('forces row-level security with the module policy on every table, and withholds what a request never does', async () => {
            const tables = ['Attachment', 'FileUpload', 'StoredFile', 'StoredFileRemoval', 'TenantFileSettings', 'TenantFileUsage'];
            const rows = await prisma.$queryRaw<Array<{ relname: string; policies: bigint }>>`
                SELECT c.relname::text, (SELECT count(*) FROM pg_policy p WHERE p.polrelid = c.oid) AS policies
                  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                 WHERE n.nspname = 'pm' AND c.relname = ANY(${tables}) AND c.relrowsecurity AND c.relforcerowsecurity ORDER BY c.relname`;
            expect(rows.map((r) => [r.relname, Number(r.policies)])).toEqual(tables.map((t) => [t, 4]));
            const [may] = await prisma.$queryRaw<Array<Record<string, boolean>>>`
                SELECT has_table_privilege('app_user', 'pm."TenantFileUsage"', 'DELETE') AS usage,
                       has_table_privilege('app_user', 'pm."TenantFileSettings"', 'DELETE') AS settings,
                       has_table_privilege('app_user', 'pm."StoredFileRemoval"', 'INSERT') AS plant,
                       has_table_privilege('app_user', 'pm."StoredFileRemoval"', 'UPDATE') AS move`;
            expect(may).toEqual({ usage: false, settings: false, plant: false, move: false });
        });

        it('holds a file to its bytes, its key and its answer', async () => {
            const file = await fileOf(ids.cleanUpload!);
            const set = (sql: string) => refused(() => prisma.$executeRawUnsafe(`UPDATE "pm"."StoredFile" SET ${sql} WHERE "id" = $1`, file.id));
            expect(await set(`"sha256" = repeat('0', 64)`)).toContain('written once');
            expect(await set(`"byteCount" = 1`)).toContain('never change');
            expect(await set(`"check" = 'QUARANTINED'`)).toContain('a finished check changes only by a re-check');
            expect(await set(`"storageKey" = 'tenants/${B}/pm-files/2026/12/${file.id}'`)).toContain('key is written once');
            expect(await set(`"fileName" = 'plain.pdf'`)).toContain('StoredFile_file_name_ciphertext');
        });

        it('refuses a file with a key that is not its own, an attachment of no parent, a file still named', async () => {
            const cipher = (await prisma.$queryRaw<Array<{ fileName: string }>>`SELECT "fileName" FROM "pm"."StoredFile" WHERE "tenantId" = ${A} LIMIT 1`)[0]!.fileName;
            const insert = `INSERT INTO "pm"."StoredFile" ("id","tenantId","provider","fileName","byteCount","uploadedByUserId","updatedAt","check","storageKey","sha256","contentType","checkEngine","checkedAt")`;
            expect(await refused(() => prisma.$executeRawUnsafe(`${insert} VALUES ('probe1', $1, 'LOCAL', $2, 1, 'u', now(), 'CLEAN', 'tenants/${A}/pm-files/2020/01/other', repeat('a', 64), 'text/plain', 'x', now())`, A, cipher))).toContain('StoredFile_storage_key_derived');
            expect(await refused(() => prisma.$executeRawUnsafe(`${insert} VALUES ('probe2', $1, 'LOCAL', $2, 1, 'u', now(), 'CLEAN', NULL, NULL, NULL, NULL, NULL)`, A, cipher))).toContain('StoredFile_check_outcome');
            const file = await fileOf(ids.cleanUpload!);
            expect(await refused(() => prisma.$executeRawUnsafe(`UPDATE "pm"."Attachment" SET "parent" = 'COMMENT' WHERE "storedFileId" = $1`, file.id))).toContain('Attachment_parent_columns');
            expect(await refused(() => prisma.$executeRawUnsafe(`UPDATE "pm"."Attachment" SET "deletedAt" = now() WHERE "storedFileId" = $1`, file.id))).toContain('Attachment_deletion_group');
            expect(await refused(() => prisma.$executeRawUnsafe(`DELETE FROM "pm"."StoredFile" WHERE "id" = $1`, file.id))).toContain('Attachment_storedFileId_tenantId_fkey');
        });
    });

    it('another workspace neither reads, changes, deletes nor plants a row', async () => {
        const b = ctx('ownerB');
        const mine = await finished(PDF, 'b.pdf', { key: 'ownerB', item: ids.itemB! });
        expect(await check(mine, undefined, B)).toBe('CLEAN');
        const file = await fileOf(ids.cleanUpload!);
        const seen = await runInTenantContext(b, async (db) => [
            await db.storedFile.count({ where: { tenantId: A } }),
            await db.attachment.count({ where: { tenantId: A } }),
            await db.fileUpload.count({ where: { tenantId: A } }),
            await db.tenantFileUsage.count({ where: { tenantId: A } }),
            await db.tenantFileSettings.count({ where: { tenantId: A } }),
            await db.storedFileRemoval.count({ where: { tenantId: A } }),
        ]);
        expect(seen).toEqual([0, 0, 0, 0, 0, 0]);
        const touched = await runInTenantContext(b, async (db) => [
            (await db.storedFile.updateMany({ where: { id: file.id }, data: { checkAttempts: 9 } })).count,
            (await db.attachment.deleteMany({ where: { storedFileId: file.id } })).count,
            (await db.fileUpload.deleteMany({ where: { id: ids.cleanUpload! } })).count,
            (await db.tenantFileUsage.updateMany({ where: { tenantId: A }, data: { byteCount: BigInt(0) } })).count,
        ]);
        expect(touched).toEqual([0, 0, 0, 0]);
        const planted = await reasonOf(runInTenantContext(b, (db) => db.attachment.create({ data: { tenantId: A, parent: 'WORK_ITEM', workItemId: ids.item!, storedFileId: file.id, createdByUserId: users.ownerB! } })));
        expect(planted).toMatch(/row-level security|violates/i);
        // Its own workspace's row may not name another's file either: the key carries the workspace.
        const crossed = await reasonOf(runInTenantContext(b, (db) => db.attachment.create({ data: { tenantId: B, parent: 'WORK_ITEM', workItemId: ids.itemB!, storedFileId: file.id, createdByUserId: users.ownerB! } })));
        expect(crossed).not.toBe('no error');
        expect(await reasonOf(startUpload(b, { parent: 'WORK_ITEM', workItemId: ids.item!, fileName: 'x', byteCount: BigInt(1) }))).toMatch(/^404/);
    });

    it('keeps the audit chain whole', async () => {
        for (const t of [A, B]) expect((await verifyAuditChain(t)).valid).toBe(true);
    });
});
