/**
 * "Allow this file" and the re-check of a held file (Islestone module A32b),
 * against a real database as `app_user`, with Platform's local store in a
 * temporary directory, an answering scanner and the job queue captured:
 *
 *   - an allowance is the module Owner's, a person's, with a reason, audited
 *     before anything changes, written once, and the file is then downloaded
 *     and never previewed, held again or removed for having been held;
 *   - a re-check is asked for by whoever sees the file, once an hour, and
 *     answers by the scanner: clean is available, unchecked may become
 *     quarantined, anything else leaves the file as it was;
 *   - the job runs as the person who asked, as they are when it runs;
 *   - the trigger's rules, the deployment's switch, other places and workspaces.
 *
 * Islestone's `tests/integration/file-allow-api.test.ts` (sub-phase 4.4c; its
 * ADR 0017 section 12 and owner decisions 462, 463 and 520), same licensor.
 */
import { PrismaClient, type Role } from '@prisma/client';
import { randomUUID } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { NextRequest } from 'next/server';

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-file-allow-'));
// Platform's local store reads its root once, when it is loaded.
process.env.FILE_STORAGE_ROOT = path.join(ROOT, 'store');
process.env.PM_FILE_UPLOAD_STAGING_PATH = path.join(ROOT, 'staging');

const mockSession = jest.fn();
jest.mock('@/lib/auth', () => ({ __esModule: true, ...jest.requireActual('@/lib/auth'), getSessionOrThrow: (...a: unknown[]) => mockSession(...a) }));
const mockQueued: Array<{ name: string; payload: Record<string, unknown>; jobId?: string }> = [];
jest.mock('@/app-layer/jobs/queue', () => ({
    enqueue: async (name: string, payload: Record<string, unknown>, opts?: { jobId?: string }) => {
        mockQueued.push({ name, payload, ...(opts?.jobId ? { jobId: opts.jobId } : {}) });
        return { id: 'job' };
    },
}));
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
import { listWorkItemAttachments } from '@/app-layer/usecases/pm/attachment';
import { purgeWorkspaceAttachments } from '@/app-layer/usecases/pm/attachment-purge';
import { allowHeldFile, recheckHeldFile, requestFileRecheck } from '@/app-layer/usecases/pm/file-allow';
import { checkUpload } from '@/app-layer/usecases/pm/file-check';
import { finishUpload, startUpload } from '@/app-layer/usecases/pm/file-upload';
import { createPage, deletePage, restorePage } from '@/app-layer/usecases/pm/page';
import { filesOfPage, listPageAttachments, startPageUpload } from '@/app-layer/usecases/pm/page-attachment';
import { createProject } from '@/app-layer/usecases/pm/project';
import { createTeam } from '@/app-layer/usecases/pm/team';
import { createWorkItem } from '@/app-layer/usecases/pm/work-item';
import { addWatcher } from '@/app-layer/usecases/pm/work-item-collab';
import { listWorkItemTypes } from '@/app-layer/usecases/pm/work-item-type';
import { verifyAuditChain } from '@/lib/audit';
import { runInTenantContext } from '@/lib/db-context';
import { runPmFileRecheck } from '@/lib/modules/pm/jobs';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import type { PageUploadTarget } from '@/lib/pm/files/attachments';
import { stagedUploadPath } from '@/lib/pm/files/config';
import { resetScannerHealthForTests, type ScanVerdict } from '@/lib/pm/files/scanner';
import { encryptField, hashForLookup } from '@/lib/security/encryption';
import { LocalStorageProvider } from '@/lib/storage/local-provider';

import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { prismaTestClient } from '../helpers/db';
import { duringUncommitted } from '../helpers/during-uncommitted';
import { makeRequestContext } from '../helpers/make-context';
import { LocalClamd } from '../helpers/pm-files-clamd';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const A = `pm-fal-a-${SUITE}`;
const B = `pm-fal-b-${SUITE}`;
const TENANTS = [A, B];
const ORG = `pm-fal-org-${SUITE}`;
const APP = 'http://localhost:3000';
const DAY = 86_400_000;
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n', 'latin1');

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

describeFn("allowing and re-checking the PM module's held files", () => {
    const clamd = new LocalClamd();
    const ctx = (key: string): RequestContext => ({ ...contexts[key]!, requestId: `${SUITE}-${randomUUID()}` });
    const system = (tenantId = A) => buildTenantSystemJobContext({ tenantId, job: 'pm-file-check' });

    async function mk(key: string, pmRole: string, inflectRole: Role, tenantId: string): Promise<void> {
        const email = `pm-fal-${key}-${SUITE}@example.com`;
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
    async function uploaded(fileName: string, { key = 'meg', page = ids.page!, target = 'LISTED' }: { key?: string; page?: string; target?: PageUploadTarget } = {}): Promise<string> {
        const upload = await startPageUpload(ctx(key), { pageId: page, target, fileName, byteCount: BigInt(PDF.length) });
        fs.mkdirSync(path.dirname(stagedUploadPath(upload.id)), { recursive: true });
        fs.writeFileSync(stagedUploadPath(upload.id), PDF);
        await finishUpload(ctx(key), upload.id, { pageId: page });
        return upload.id;
    }
    /** The same on the item. */
    async function uploadedToItem(fileName: string, key = 'meg'): Promise<string> {
        const upload = await startUpload(ctx(key), { parent: 'WORK_ITEM', workItemId: ids.item!, fileName, byteCount: BigInt(PDF.length) });
        fs.mkdirSync(path.dirname(stagedUploadPath(upload.id)), { recursive: true });
        fs.writeFileSync(stagedUploadPath(upload.id), PDF);
        await finishUpload(ctx(key), upload.id);
        return upload.id;
    }
    const check = async (uploadId: string, verdict: ScanVerdict = CLEAN) => (await checkUpload(await system(), uploadId, { scanner: { scan: async () => verdict } })).outcome;
    const fileOf = async (uploadId: string) => prisma.storedFile.findUniqueOrThrow({ where: { id: (await prisma.fileUpload.findUniqueOrThrow({ where: { id: uploadId } })).storedFileId! } });
    const UNCHECKABLE: ScanVerdict = { kind: 'UNCHECKABLE', engine: 'test', signature: 'Heuristics.Encrypted.PDF' };
    const attachmentOf = async (storedFileId: string) => (await prisma.attachment.findFirstOrThrow({ where: { storedFileId } })).id;
    const fileBy = (attachmentId: string) => prisma.storedFile.findFirstOrThrow({ where: { attachments: { some: { id: attachmentId } } } });
    const objectAt = (key: string) => path.join(process.env.FILE_STORAGE_ROOT!, key);
    /** Uploaded to the page, checked and attached: its attachment's id. */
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
    type Act = 'allow' | 'recheck' | 'read';
    /** One request about an item's file (`page` null) or a page's, as the signed-in person. */
    async function call(key: string, act: Act, attachmentId: string, { page = ids.page! as string | null, body, query = '' }: { page?: string | null; body?: unknown; query?: string } = {}): Promise<{ status: number; reason?: string }> {
        const tenantSlug = signIn(key);
        const req = new NextRequest(`${APP}/api/t/${tenantSlug}/pm/x${query}`, act === 'read' ? {} : { method: 'POST', ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }) });
        const params = { tenantSlug, attachmentId };
        const answer = await (async (): Promise<Response> => {
            if (page === null) {
                if (act === 'read') return (await import('@/app/api/t/[tenantSlug]/pm/files/[attachmentId]/route')).GET(req, { params: Promise.resolve(params) });
                const route = act === 'allow' ? await import('@/app/api/t/[tenantSlug]/pm/files/[attachmentId]/allow/route') : await import('@/app/api/t/[tenantSlug]/pm/files/[attachmentId]/recheck/route');
                return route.POST(req, { params: Promise.resolve(params) });
            }
            const at = { params: Promise.resolve({ ...params, pageId: page }) };
            if (act === 'read') return (await import('@/app/api/t/[tenantSlug]/pm/pages/[pageId]/files/[attachmentId]/route')).GET(req, at);
            const route = act === 'allow' ? await import('@/app/api/t/[tenantSlug]/pm/pages/[pageId]/files/[attachmentId]/allow/route') : await import('@/app/api/t/[tenantSlug]/pm/pages/[pageId]/files/[attachmentId]/recheck/route');
            return route.POST(req, at);
        })();
        const reason = answer.status >= 400 ? ((await answer.json()) as { error?: { details?: { reason?: string } } }).error?.details?.reason : undefined;
        return { status: answer.status, ...(reason ? { reason } : {}) };
    }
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
        orgId = (await prisma.organization.create({ data: { name: ORG, slug: ORG } })).id;
        for (const t of TENANTS) await prisma.tenant.create({ data: { id: t, name: t, slug: t, organizationId: orgId } });
        await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
        await mk('owner', 'OWNER', 'OWNER', A);
        await mk('meg', 'MEMBER', 'EDITOR', A);
        await mk('otto', 'MEMBER', 'EDITOR', A);
        await mk('leo', 'MEMBER', 'EDITOR', A);
        await mk('adi', 'ADMIN', 'ADMIN', A);
        await mk('vic', 'VIEWER', 'READER', A);
        await mk('ownerB', 'OWNER', 'OWNER', B);
        const team = await createTeam(ctx('owner'), { name: 'Files' });
        ids.project = (await createProject(ctx('owner'), { teamId: team.id, name: 'Files', keyPrefix: 'FAL' })).id;
        ids.item = (await createWorkItem(ctx('owner'), { projectId: ids.project, typeId: (await listWorkItemTypes(ctx('owner')))[0]!.id, title: 'An item' } as never)).id;
        ids.page = await page('Has files');
        ids.canvas = await page('Drawn', { kind: 'CANVAS' });
        ids.pageB = await page('Theirs', { key: 'ownerB' });
    });

    beforeEach(async () => {
        await prisma.notification.deleteMany({ where: { tenantId: A } });
        mockPublished.length = 0;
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

    const REASON = 'Our own macro, read line by line.';
    const state = async (attachmentId: string, key = 'owner') => {
        const row = (await listPageAttachments(ctx(key), ids.page!)).attachments.find((a) => a.id === attachmentId)!;
        return { state: row.state, preview: row.preview, allowable: row.allowable, recheckable: row.recheckable };
    };
    const recheck = async (attachmentId: string, verdict: ScanVerdict, key = 'vic') => recheckHeldFile(ctx(key), attachmentId, { scanner: { scan: async () => verdict } });

    describe('"Allow this file"', () => {
        it('moves the file out, once, with its reason encrypted, and tells nobody but whoever has the page open', async () => {
            const id = await attached('macro.pdf', {}, FOUND);
            const held = await fileBy(id);
            await prisma.notification.deleteMany({ where: { tenantId: A } });
            expect(await state(id)).toEqual({ state: 'quarantined', preview: null, allowable: true, recheckable: true });
            expect([(await state(id, 'adi')).allowable, (await state(id, 'vic')).allowable, (await state(id, 'vic')).recheckable]).toEqual([false, false, true]);
            mockPublished.length = 0;
            mockQueued.length = 0;
            expect(await call('owner', 'allow', id, { body: { reason: `  <b>${REASON}</b> ` } })).toEqual({ status: 200 });
            const file = await fileBy(id);
            expect(file).toMatchObject({ check: 'QUARANTINED', allowedByUserId: users.owner, allowedAt: expect.any(Date), storageKey: held.storageKey!.replace('/pm-held/', '/pm-files/'), checkedAt: held.checkedAt });
            expect([fs.existsSync(objectAt(held.storageKey!)), fs.readFileSync(objectAt(file.storageKey!)).equals(PDF)]).toEqual([false, true]);
            const [raw] = await prisma.$queryRaw<Array<{ allowReason: string }>>`SELECT "allowReason" FROM "pm"."StoredFile" WHERE "id" = ${file.id}`;
            expect(raw!.allowReason).toMatch(/^v[12]:/);
            const read = await runInTenantContext(ctx('owner'), (db) => db.storedFile.findUniqueOrThrow({ where: { id: file.id }, select: { allowReason: true } }));
            expect(read.allowReason).toBe(REASON);
            const [entry, ...more] = await audits('FILE_ALLOWED', file.id);
            expect(more).toEqual([]);
            expect(entry!.metadataJson).toMatchObject({ attachmentId: id, pageId: ids.page, check: 'QUARANTINED', reasonLength: REASON.length });
            expect(JSON.stringify(entry)).not.toContain('macro');
            expect([mockPublished, await prisma.notification.count({ where: { tenantId: A } }), mockQueued]).toEqual([[{ kind: 'page', op: 'attachments', pageId: ids.page }], 0, []]);
            expect(await prisma.fileUpload.findFirstOrThrow({ where: { storedFileId: file.id } })).toMatchObject({ failure: null });
        });

        it('leaves a file that is downloaded only, and is neither allowed twice, checked again nor removed for having been held', async () => {
            const id = await attached('kept.pdf', {}, UNCHECKABLE);
            expect(await call('owner', 'allow', id, { body: { reason: REASON } })).toEqual({ status: 200 });
            expect(await state(id)).toEqual({ state: 'available', preview: null, allowable: false, recheckable: false });
            expect([(await call('vic', 'read', id)).status, (await call('vic', 'read', id, { query: '?as=preview' })).status]).toEqual([302, 404]);
            const again = [await call('owner', 'allow', id, { body: { reason: REASON } }), await call('vic', 'recheck', id)];
            expect(again).toEqual(Array.from({ length: 2 }, () => ({ status: 409, reason: 'FILE_NOT_HELD' })));
            expect(await recheck(id, FOUND)).toBe('NOT_HELD');
            const file = await fileBy(id);
            expect(await audits('FILE_ALLOWED', file.id)).toHaveLength(1);
            await purgeWorkspaceAttachments(await system(), new Date(Date.now() + 40 * DAY));
            expect((await prisma.attachment.findUniqueOrThrow({ where: { id } })).deletedAt).toBeNull();
        });

        it('keeps its place when it is allowed while the purge of held files runs', async () => {
            const id = await attached('in-time.pdf', {}, UNCHECKABLE);
            const file = await fileBy(id);
            const now = new Date(Date.now() + 40 * DAY);
            await duringUncommitted(
                prisma,
                // What an allowance writes; raw, as this client seals nothing.
                (tx) =>
                    tx.$executeRaw`UPDATE pm."StoredFile"
                                      SET "allowedAt" = now(), "allowedByUserId" = ${users.owner}, "allowReason" = ${encryptField(REASON)},
                                          "storageKey" = replace("storageKey", '/pm-held/', '/pm-files/')
                                    WHERE "id" = ${file.id}`,
                async () => purgeWorkspaceAttachments(await system(), now),
            );
            expect(await prisma.attachment.count({ where: { id, deletedAt: null } })).toBe(1);
        });

        it('is refused to everyone else, without a reason, for a file that is not held, and through another place', async () => {
            const id = await attached('no.pdf', {}, FOUND);
            const clean = await attached('clean.pdf');
            const body = { reason: REASON };
            expect([(await call('adi', 'allow', id, { body })).status, (await call('meg', 'allow', id, { body })).status, (await call('vic', 'allow', id, { body })).status]).toEqual([403, 403, 403]);
            expect(await call('owner', 'allow', id, { body: { reason: 'too short' } })).toEqual({ status: 400, reason: 'ALLOW_REASON' });
            expect([(await call('owner', 'allow', id, { body: {} })).status, (await call('owner', 'allow', id, { body: { reason: 'x'.repeat(501) } })).reason]).toEqual([400, 'ALLOW_REASON']);
            expect(await call('owner', 'allow', clean, { body })).toEqual({ status: 409, reason: 'FILE_NOT_HELD' });
            expect([(await call('owner', 'allow', id, { page: ids.canvas, body })).status, (await call('owner', 'allow', id, { page: null, body })).status, (await call('ownerB', 'allow', id, { body })).status]).toEqual([404, 404, 404]);
            const key = { ...ctx('owner'), apiKeyId: 'key-1' };
            expect(await reasonOf(allowHeldFile(key, id, body, filesOfPage(ids.page!)))).toBe('NOT_A_PERSON');
            expect((await listPageAttachments(ctx('owner'), ids.page!)).attachments.find((a) => a.id === id)!.state).toBe('quarantined');
            expect((await fileBy(id)).allowedAt).toBeNull();
            expect(await audits('FILE_ALLOWED', (await fileBy(id)).id)).toEqual([]);
        });

        it('is in the trail even when the bytes cannot be moved, and the file stays held', async () => {
            const id = await attached('stuck.pdf', {}, FOUND);
            const file = await fileBy(id);
            fs.renameSync(objectAt(file.storageKey!), path.join(ROOT, 'aside'));
            expect((await call('owner', 'allow', id, { body: { reason: REASON } })).status).toBe(500);
            fs.renameSync(path.join(ROOT, 'aside'), objectAt(file.storageKey!));
            expect([(await audits('FILE_ALLOWED', file.id)).length, (await fileBy(id)).allowedAt, (await state(id)).state]).toEqual([1, null, 'quarantined']);
        });

        it('is offered on an item’s file and through its routes', async () => {
            const upload = await uploadedToItem('item.pdf');
            await check(upload, FOUND);
            const id = await attachmentOf((await fileOf(upload)).id);
            const row = (await listWorkItemAttachments(ctx('owner'), ids.item!)).attachments.find((a) => a.id === id)!;
            expect([row.state, row.allowable, row.recheckable]).toEqual(['quarantined', true, true]);
            expect(await call('owner', 'allow', id, { page: ids.page, body: { reason: REASON } })).toMatchObject({ status: 404 });
            expect(await call('owner', 'allow', id, { page: null, body: { reason: REASON } })).toEqual({ status: 200 });
            expect((await call('vic', 'read', id, { page: null })).status).toBe(302);
        });
    });

    describe('a re-check', () => {
        it('is asked for by whoever sees the file, audited, and queued once a file and hour', async () => {
            const id = await attached('again.pdf', {}, UNCHECKABLE);
            const file = await fileBy(id);
            mockQueued.length = 0;
            expect([await call('vic', 'recheck', id), await call('meg', 'recheck', id)]).toEqual([{ status: 202 }, { status: 202 }]);
            const mine = mockQueued.filter((q) => q.name === 'pm-file-recheck');
            expect(mine.map((q) => q.payload)).toEqual(['vic', 'meg'].map((who) => ({ tenantId: A, storedFileId: file.id, attachmentId: id, requestedByUserId: users[who] })));
            // Colons are the queue's own; one id for the hour (two only when the clock turned it meanwhile).
            expect([mine.some((q) => q.jobId!.includes(':')), mine[0]!.jobId!.startsWith(`pm-file-recheck_${file.id}_`)]).toEqual([false, true]);
            const at = new Date('2026-12-22T10:05:00Z');
            mockQueued.length = 0;
            await requestFileRecheck(ctx('vic'), id, filesOfPage(ids.page!), at);
            await requestFileRecheck(ctx('vic'), id, filesOfPage(ids.page!), new Date('2026-12-22T10:55:00Z'));
            await requestFileRecheck(ctx('vic'), id, filesOfPage(ids.page!), new Date('2026-12-22T11:00:00Z'));
            expect(new Set(mockQueued.map((q) => q.jobId)).size).toBe(2);
            expect((await audits('FILE_RECHECK_REQUESTED', file.id)).map((e) => e.userId)).toEqual([users.vic, users.meg, users.vic, users.vic, users.vic]);
        });

        it('is refused for a file that is not held, to a key, through another place, and while no scanner answers', async () => {
            const clean = await attached('fine.pdf');
            const held = await attached('held.pdf', {}, FOUND);
            expect(await call('vic', 'recheck', clean)).toEqual({ status: 409, reason: 'FILE_NOT_HELD' });
            expect([(await call('vic', 'recheck', held, { page: ids.canvas })).status, (await call('vic', 'recheck', held, { page: null })).status, (await call('ownerB', 'recheck', held)).status]).toEqual([404, 404, 404]);
            expect(await reasonOf(requestFileRecheck({ ...ctx('meg'), apiKeyId: 'key-1' }, held, filesOfPage(ids.page!)))).toBe('NOT_A_PERSON');
            const host = process.env.CLAMAV_HOST;
            process.env.CLAMAV_HOST = '';
            resetScannerHealthForTests();
            const down = await call('vic', 'recheck', held);
            process.env.CLAMAV_HOST = host;
            resetScannerHealthForTests();
            expect(down).toEqual({ status: 503, reason: 'FILE_CHECKS_UNAVAILABLE' });
        });

        it('found clean, makes a quarantined file available, with a preview, and rings an item’s watchers', async () => {
            const upload = await uploadedToItem('released.pdf', 'meg');
            await check(upload, FOUND);
            const id = await attachmentOf((await fileOf(upload)).id);
            const held = await fileBy(id);
            await addWatcher(ctx('otto'), ids.item!, users.otto!);
            await prisma.notification.deleteMany({ where: { tenantId: A } });
            expect(await recheck(id, CLEAN)).toBe('CLEAN');
            const file = await fileBy(id);
            expect(file).toMatchObject({ check: 'CLEAN', allowedAt: null, storageKey: held.storageKey!.replace('/pm-held/', '/pm-files/') });
            expect([file.checkedAt! > held.checkedAt!, fs.existsSync(objectAt(held.storageKey!)), fs.readFileSync(objectAt(file.storageKey!)).equals(PDF)]).toEqual([true, false, true]);
            const row = (await listWorkItemAttachments(ctx('vic'), ids.item!)).attachments.find((a) => a.id === id)!;
            expect([row.state, row.preview, row.recheckable]).toEqual(['available', 'pdf', false]);
            expect((await prisma.fileUpload.findFirstOrThrow({ where: { storedFileId: file.id } })).failure).toBeNull();
            expect((await prisma.notification.findMany({ where: { tenantId: A } })).map((n) => [n.userId, n.type])).toEqual([[users.otto, 'PM_WORK_ITEM_WATCH_UPDATE']]);
            const [entry] = await audits('FILE_RECHECKED', file.id);
            expect([entry!.userId, entry!.metadataJson, entry!.detailsJson]).toEqual([users.vic, expect.objectContaining({ attachmentId: id, workItemId: ids.item, engine: 'test' }), expect.objectContaining({ fromStatus: 'QUARANTINED', toStatus: 'CLEAN' })]);
        });

        it('turns an unchecked file that holds malware to quarantined, without starting its days again; anything else changes nothing', async () => {
            const id = await attached('worse.pdf', {}, UNCHECKABLE);
            const before = await fileBy(id);
            expect([await recheck(id, { kind: 'ERROR', detail: 'down' }), await recheck(id, UNCHECKABLE)]).toEqual(['NO_ANSWER', 'UNCHANGED']);
            expect(await fileBy(id)).toMatchObject({ check: 'UNCHECKED', storageKey: before.storageKey, checkedAt: before.checkedAt });
            expect(await recheck(id, FOUND)).toBe('QUARANTINED');
            expect(await fileBy(id)).toMatchObject({ check: 'QUARANTINED', storageKey: before.storageKey, checkedAt: before.checkedAt });
            // Malware found again, and a scanner that cannot look inside: still quarantined.
            expect([await recheck(id, FOUND), await recheck(id, UNCHECKABLE), (await fileBy(id)).check]).toEqual(['UNCHANGED', 'UNCHANGED', 'QUARANTINED']);
            expect((await audits('FILE_RECHECKED', before.id)).map((e) => (e.detailsJson as { toStatus: string }).toStatus)).toEqual(['UNCHECKED', 'QUARANTINED', 'QUARANTINED', 'QUARANTINED']);
        });

        it('never releases bytes that are not the ones that were checked, nor a file allowed while it was scanned', async () => {
            const id = await attached('swapped.pdf', {}, FOUND);
            const file = await fileBy(id);
            const at = objectAt(file.storageKey!);
            const altered = Buffer.from(PDF);
            altered[10] = altered[10]! ^ 1;
            fs.writeFileSync(at, altered);
            expect(await recheck(id, CLEAN)).toBe('MISMATCH');
            fs.writeFileSync(at, Buffer.concat([PDF, PDF]));
            expect(await recheck(id, CLEAN)).toBe('MISMATCH');
            fs.writeFileSync(at, PDF);
            const scan = async () => {
                await allowHeldFile(ctx('owner'), id, { reason: REASON }, filesOfPage(ids.page!));
                // The held object is put back, as a store that lags its delete would show it.
                fs.mkdirSync(path.dirname(at), { recursive: true });
                fs.writeFileSync(at, PDF);
                return CLEAN;
            };
            expect(await recheckHeldFile(ctx('vic'), id, { scanner: { scan } })).toBe('LOST');
            const after = await fileBy(id);
            expect([after.check, after.allowedByUserId, fs.existsSync(objectAt(after.storageKey!))]).toEqual(['QUARANTINED', users.owner, true]);
        });

        it('runs as the person who asked, as they are now', async () => {
            const at = await page('Leaves');
            const id = await attached('mine.pdf', { page: at }, FOUND);
            const file = await fileBy(id);
            const job = (who: string) => runPmFileRecheck({ tenantId: A, storedFileId: file.id, attachmentId: id, requestedByUserId: users[who]! });
            await prisma.tenantMembership.updateMany({ where: { tenantId: A, userId: users.leo! }, data: { status: 'DEACTIVATED' } });
            expect(await job('leo')).toBe('REFUSED');
            await deletePage(ctx('owner'), at);
            expect(await job('vic')).toBe('NOT_HELD');
            await restorePage(ctx('owner'), at);
            process.env.PM_FILES = '';
            const closed = [await job('vic'), (await call('vic', 'recheck', id, { page: at })).status, (await call('owner', 'allow', id, { page: at, body: { reason: REASON } })).status];
            process.env.PM_FILES = '1';
            expect(closed).toEqual([null, 404, 404]);
            // The deployment's scanner, over its socket: the file holds nothing it knows.
            expect([await job('vic'), (await fileBy(id)).check]).toEqual(['CLEAN', 'CLEAN']);
        });
    });

    it.each<[string, (id: string) => Promise<string>, string]>([
        ['an allowance', (id) => reasonOf(allowHeldFile(ctx('owner'), id, { reason: REASON }, filesOfPage(ids.page!))), 'FILE_NOT_HELD'],
        ['a clean re-check', (id) => recheck(id, CLEAN), 'LOST'],
    ])('%s of a file whose record moves to the bucket meanwhile changes nothing, and can be asked again', async (_what, act, answer) => {
        const id = await attached('moving.pdf', {}, FOUND);
        const held = await fileBy(id);
        const real = LocalStorageProvider.prototype.copy;
        const copy = jest.spyOn(LocalStorageProvider.prototype, 'copy').mockImplementation(async function (this: LocalStorageProvider, from, to) {
            await real.call(this, from, to);
            // What files-rows writes, between the copy and the row.
            await prisma.$executeRaw`UPDATE pm."StoredFile" SET "provider" = 'S3' WHERE "id" = ${held.id}`;
        });
        try {
            expect(await act(id)).toBe(answer);
        } finally {
            copy.mockRestore();
        }
        // The row still names the key both stores hold, and the copy nobody names is gone.
        expect(await fileBy(id)).toMatchObject({ provider: 'S3', check: 'QUARANTINED', allowedAt: null, storageKey: held.storageKey });
        expect([fs.existsSync(objectAt(held.storageKey!)), fs.existsSync(objectAt(held.storageKey!.replace('/pm-held/', '/pm-files/')))]).toEqual([true, false]);
        await prisma.attachment.deleteMany({ where: { id } });
        await prisma.fileUpload.deleteMany({ where: { storedFileId: held.id } });
        await prisma.storedFile.deleteMany({ where: { id: held.id } });
    });

    it('the database admits those changes alone', async () => {
        const held = await fileBy(await attached('rules.pdf', {}, FOUND));
        const allowedId = await attached('rules2.pdf', {}, UNCHECKABLE);
        await allowHeldFile(ctx('owner'), allowedId, { reason: REASON }, filesOfPage(ids.page!));
        const allowed = await fileBy(allowedId);
        const set = (id: string, sql: string) =>
            prisma.$executeRawUnsafe(`UPDATE "pm"."StoredFile" SET ${sql} WHERE "id" = $1`, id).then(
                () => 'stored',
                (err: Error) => /StoredFile: [^\n`"]+|StoredFile_\w+/.exec(err.message)?.[0] ?? err.message,
            );
        const RECHECK = 'StoredFile: a finished check changes only by a re-check of a held file that is not allowed';
        expect([
            await set(held.id, `"check" = 'UNCHECKED'`),
            await set(held.id, `"check" = 'CLEAN'`),
            await set(held.id, `"storageKey" = replace("storageKey", '/pm-held/', '/pm-files/')`),
            await set(allowed.id, `"check" = 'QUARANTINED'`),
            await set(allowed.id, `"check" = 'CLEAN'`),
            await set(allowed.id, `"allowedAt" = NULL, "allowedByUserId" = NULL, "allowReason" = NULL`),
        ]).toEqual([RECHECK, 'StoredFile_storage_key_derived', 'StoredFile: a key is written once (an allowance or a clean re-check moves held/ to files/)', RECHECK, RECHECK, 'StoredFile: an allowance is never changed or taken back']);
    });

    it('keeps the audit chain whole', async () => {
        expect((await verifyAuditChain(A)).valid).toBe(true);
    });
});
