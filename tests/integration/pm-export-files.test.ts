/**
 * The files of a workspace whose plan has ended (Islestone module 8.1b), on a real
 * database as `app_user`, with the real routes, the local store in a directory of its own
 * and the module on sale:
 *
 *   - the module's own file route is closed with the module, and the Platform's export
 *     hands out every file it names, one by one, for as long as the export is open: while
 *     the module may only be read, and in the exit window after its plan ended;
 *   - it is the export and nothing more: the workspace's OWNER, in person, and only files
 *     the export names. A file somebody deleted, another workspace's, one still being
 *     checked and a held one are handed to nobody;
 *   - past the window, without a grant, and while the deployment lets no export out or keeps
 *     no files, there are no bytes;
 *   - each file is recorded by its id before it leaves, never by its name.
 */
import fs from 'fs';
import os from 'os';
import path from 'path';

import type { PrismaClient } from '@prisma/client';
import { NextRequest } from 'next/server';

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-export-files-'));
// Platform's local store reads its root once, when it is loaded.
process.env.FILE_STORAGE_ROOT = path.join(ROOT, 'store');

const mockSession = jest.fn();
jest.mock('@/lib/auth', () => ({ __esModule: true, ...jest.requireActual('@/lib/auth'), getSessionOrThrow: (...a: unknown[]) => mockSession(...a) }));
let mockBillingMode: 'SAAS' | 'SELFHOSTED' = 'SAAS';
jest.mock('@/lib/billing/billing-mode', () => ({ getBillingMode: () => mockBillingMode }));

import type { RequestContext } from '@/app-layer/types';
import { exportModuleFile, exportModuleRecordsPage, readModuleExportStatus } from '@/app-layer/usecases/module-owner-export';
import * as exportRoute from '@/app/api/t/[tenantSlug]/admin/module-exports/[moduleId]/route';
import * as fileRoute from '@/app/api/t/[tenantSlug]/pm/files/[attachmentId]/route';
import { runInPmContext } from '@/lib/pm/db-context';
import { storedFileKey } from '@/lib/pm/files/keys';
import { resetStorageProvider } from '@/lib/storage';

import { prismaTestClient } from '../helpers/db';
import { withModuleOnSale } from '../helpers/module-on-sale';
import { PmExportWorld } from '../helpers/pm-export-world';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(300_000);

const APP = 'http://localhost:3000';
const DAY = 86_400_000;
const inDays = (n: number) => new Date(Date.now() + n * DAY);
const ENV = ['PM_WORKSPACE_EXPORT', 'PM_FILES', 'STORAGE_PROVIDER', 'RATE_LIMIT_ENABLED'] as const;

describeFn('the files of a workspace whose plan has ended', () => {
    const prisma: PrismaClient = prismaTestClient();
    const w = new PmExportWorld(prisma, 'pm-exf');
    const other = new PmExportWorld(prismaTestClient(), 'pm-exg');
    const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
    let organizationId = '';

    /** The bytes a stored file is given here: as many as its row says, and its id in them, so that none is taken for another. */
    const bytesOf = (storedFileId: string) => Buffer.concat([Buffer.from(`bytes of ${storedFileId}`), Buffer.alloc(1234)]).subarray(0, 1234);
    const request = async (who: string, world: PmExportWorld, url: string) => {
        const { tenantId } = world;
        mockSession.mockResolvedValue({ userId: world.users[who], tenantId, email: '', role: 'READER', membershipTenantIds: [tenantId], mfaPendingTenantIds: [] });
        return new NextRequest(`${APP}/api/t/${tenantId}/${url}`);
    };
    /** `GET` of the export's route with this query, as the signed-in person. */
    async function fromExport(query: string, who = 'owner', world = w): Promise<Response> {
        const req = await request(who, world, `admin/module-exports/PM${query}`);
        return exportRoute.GET(req, { params: Promise.resolve({ tenantSlug: world.tenantId, moduleId: 'PM' }) });
    }
    const file = (id: string, who?: string) => fromExport(`?file=${encodeURIComponent(id)}`, who);
    /** `GET` of the module's own file route. */
    async function fromModule(id: string): Promise<Response> {
        const req = await request('owner', w, `pm/files/${id}`);
        return fileRoute.GET(req, { params: Promise.resolve({ tenantSlug: w.tenantId, attachmentId: id }) });
    }
    const refusal = async (r: Response) => ({ status: r.status, ...(((await r.json()) as { error: { details?: { reason?: string; standing?: string } } }).error.details ?? {}) });
    const files = async () => ((await (await fromExport('?kind=files')).json()) as { rows: Array<{ id: string; storedFile: { id: string; fileName: string } }> }).rows;

    /** The organization's subscription for the module, as the writer of a later release leaves it. */
    async function plan(row: { status: 'ACTIVE' | 'SUSPENDED' | 'ENDED' | 'TRIALING'; exportUntil?: Date; endedAt?: Date; trialEndsAt?: Date; graceEndsAt?: Date } | null) {
        await prisma.organizationModuleSubscription.deleteMany({ where: { organizationId } });
        if (row) await prisma.organizationModuleSubscription.create({ data: { organizationId, offer: 'PM', provider: 'OPERATOR', lastEventAt: inDays(-100), ...row } });
    }
    const ENDED = { status: 'ENDED', endedAt: inDays(-2), exportUntil: inDays(28) } as const;

    beforeAll(async () => {
        Object.assign(process.env, { PM_WORKSPACE_EXPORT: '1', PM_FILES: '1', STORAGE_PROVIDER: 'local', RATE_LIMIT_ENABLED: '0' });
        resetStorageProvider();
        await w.open();
        await other.open();
        process.env.MODULE_PREVIEW_PM_TENANTS = `${w.tenantId},${other.tenantId}`;
        await w.plant();
        await other.plant();
        organizationId = (await prisma.tenant.findUniqueOrThrow({ where: { id: w.tenantId }, select: { organizationId: true } })).organizationId!;
        for (const stored of await prisma.storedFile.findMany({ where: { tenantId: { in: [w.tenantId, other.tenantId] } } })) {
            const at = path.join(process.env.FILE_STORAGE_ROOT!, stored.storageKey!);
            fs.mkdirSync(path.dirname(at), { recursive: true });
            fs.writeFileSync(at, bytesOf(stored.id));
        }
    });
    beforeEach(() => plan(ENDED));
    afterAll(async () => {
        for (const [k, v] of Object.entries(saved)) {
            if (v === undefined) delete process.env[k];
            else process.env[k] = v;
        }
        resetStorageProvider();
        await plan(null);
        await other.close();
        await w.close();
        fs.rmSync(ROOT, { recursive: true, force: true });
    });

    it('hands out every file the export names, while the module’s own route is closed', () =>
        withModuleOnSale('PM', async () => {
            expect((await fromModule(w.planted.attachmentId)).status).toBe(404);
            const named = await files();
            expect(named.length).toBeGreaterThan(1);
            for (const { id, storedFile } of named) {
                const answer = await file(id);
                expect({ status: answer.status, type: answer.headers.get('content-type'), cache: answer.headers.get('cache-control') }).toEqual({ status: 200, type: 'application/octet-stream', cache: 'private, no-store' });
                expect(answer.headers.get('content-disposition')).toBe(`attachment; filename="${storedFile.fileName}"`);
                expect(answer.headers.get('content-security-policy')).toContain("default-src 'none'");
                expect(Buffer.from(await answer.arrayBuffer())).toEqual(bytesOf(storedFile.id));
            }
            expect(await (await fromExport('')).json()).toMatchObject({ open: true, phase: 'ENDED_EXIT_WINDOW', filesKind: 'files' });
        }));

    it('does so while the module may only be read, and while it is used in full', async () => {
        for (const row of [{ status: 'SUSPENDED' }, { status: 'TRIALING', trialEndsAt: inDays(-20), graceEndsAt: inDays(-10) }, { status: 'ACTIVE' }] as const) {
            await plan(row);
            expect(await withModuleOnSale('PM', async () => (await file(w.planted.attachmentId)).status)).toBe(200);
        }
        // As it is today: not sold, and with no plan at all.
        await plan(null);
        expect((await file(w.planted.attachmentId)).status).toBe(200);
        mockBillingMode = 'SELFHOSTED';
        try {
            expect((await file(w.planted.attachmentId)).status).toBe(200);
        } finally {
            mockBillingMode = 'SAAS';
        }
    });

    it('closes with the export: past the window, without a grant, and by either switch', () =>
        withModuleOnSale('PM', async () => {
            const { attachmentId } = w.planted;
            await plan({ ...ENDED, exportUntil: inDays(-1) });
            expect(await refusal(await file(attachmentId))).toEqual({ status: 409, reason: 'MODULE_EXPORT_CLOSED', standing: 'MODULE_EXPORT_WINDOW_CLOSED' });
            await plan(ENDED);
            await prisma.organizationModuleGrant.updateMany({ where: { organizationId }, data: { revokedAt: new Date() } });
            try {
                expect(await refusal(await file(attachmentId))).toMatchObject({ status: 409, standing: 'MODULE_EXPORT_NOT_GRANTED' });
            } finally {
                await prisma.organizationModuleGrant.updateMany({ where: { organizationId }, data: { revokedAt: null } });
            }
            process.env.PM_WORKSPACE_EXPORT = '0';
            expect(await refusal(await file(attachmentId))).toMatchObject({ status: 409, standing: 'MODULE_EXPORT_NOT_RELEASED' });
            process.env.PM_WORKSPACE_EXPORT = '1';
            process.env.PM_FILES = '0';
            expect(await refusal(await file(attachmentId))).toEqual({ status: 404, reason: 'MODULE_EXPORT_NO_SUCH_FILE' });
            expect(await (await fromExport('')).json()).toMatchObject({ open: true, filesKind: null });
            process.env.PM_FILES = '1';
            expect((await file(attachmentId)).status).toBe(200);
        }));

    it('is the owner’s alone, in person', () =>
        withModuleOnSale('PM', async () => {
            for (const who of ['admin', 'member', 'viewer', 'guest']) expect({ who, status: (await file(w.planted.attachmentId, who)).status }).toEqual({ who, status: 403 });
            const owner = w.as('owner');
            for (const not of [{ apiKeyId: 'key' }, { agentId: 'agent' }, { actorType: 'JOB' }] as Array<Partial<RequestContext>>) {
                await expect(exportModuleFile({ ...owner, ...not }, 'pm', w.planted.attachmentId)).rejects.toMatchObject({ status: 403, details: { reason: 'MODULE_EXPORT_NEEDS_A_PERSON' } });
            }
            // CRM has no download, and ERP's stays shut in a workspace that never had ERP.
            await expect(exportModuleFile(owner, 'crm', w.planted.attachmentId)).rejects.toMatchObject({ status: 404 });
            await expect(exportModuleFile(owner, 'erp', w.planted.attachmentId)).rejects.toMatchObject({ status: 409, details: { reason: 'MODULE_EXPORT_CLOSED' } });
        }));

    it('hands out only what the export names', () =>
        withModuleOnSale('PM', async () => {
            const named = new Set((await files()).map((f) => f.id));
            const deleted = await prisma.attachment.findFirstOrThrow({ where: { tenantId: w.tenantId, deletedAt: { not: null } }, select: { id: true } });
            // On an item that somebody deleted, and in another workspace.
            const onDeleted = await prisma.attachment.create({
                data: { tenantId: w.tenantId, parent: 'WORK_ITEM', workItemId: w.planted.deletedItemId, createdByUserId: w.users.owner!, storedFileId: (await prisma.attachment.findUniqueOrThrow({ where: { id: w.planted.attachmentId } })).storedFileId },
            });
            for (const id of [deleted.id, onDeleted.id, other.planted.attachmentId, 'nothing', '', '../../etc/passwd']) {
                expect(named.has(id)).toBe(false);
                expect({ id, ...(await refusal(await file(id))) }).toEqual({ id, status: 404, reason: 'MODULE_EXPORT_NO_SUCH_FILE' });
            }
            await prisma.attachment.delete({ where: { id: onDeleted.id } });
        }));

    it('serves nobody a file that is being checked or held', () =>
        withModuleOnSale('PM', async () => {
            const audits = () => prisma.auditLog.count({ where: { tenantId: w.tenantId, action: 'MODULE_FILE_EXPORTED' } });
            const recorded = await audits();
            const createdAt = new Date();
            for (const [state, reason, status] of [['PENDING', 'FILE_CHECKING', 409], ['QUARANTINED', 'FILE_HELD', 403]] as const) {
                const id = `sfx${w.suite}${status}`;
                // What a check leaves behind, which a file still waiting for one has not.
                const checked =
                    state === 'PENDING'
                        ? {}
                        : { storageKey: storedFileKey({ tenantId: w.tenantId, storedFileId: id, createdAt }, 'pm-held'), checkEngine: 'clamav', checkedAt: createdAt, contentType: 'application/pdf', sha256: 'b'.repeat(64) };
                await runInPmContext(w.as('owner'), (db) =>
                    db.storedFile.create({
                        data: { id, tenantId: w.tenantId, createdAt, provider: 'LOCAL', fileName: 'KEPT unclean', byteCount: BigInt(1234), uploadedByUserId: w.users.owner!, check: state, ...checked },
                    }),
                );
                const attached = await prisma.attachment.create({ data: { tenantId: w.tenantId, storedFileId: id, createdByUserId: w.users.owner!, parent: 'WORK_ITEM', workItemId: w.planted.itemId } });
                // The export names it: that there is such a file is no secret, and its bytes stay where they are.
                expect((await files()).map((f) => f.id)).toContain(attached.id);
                expect(await refusal(await file(attached.id))).toMatchObject({ status, reason });
            }
            expect(await audits()).toBe(recorded);
        }));

    it('records each file by its id, and holds nothing for the owner afterwards', () =>
        withModuleOnSale('PM', async () => {
            const owner = { ...w.as('owner'), heldModules: [] } as RequestContext;
            const read = await exportModuleFile(owner, 'pm', w.planted.pageAttachmentId);
            if (read.kind === 'stream') read.body.destroy();
            const row = await prisma.auditLog.findFirstOrThrow({ where: { tenantId: w.tenantId, action: 'MODULE_FILE_EXPORTED' }, orderBy: { createdAt: 'desc' } });
            expect(row).toMatchObject({ userId: w.users.owner, detailsJson: { module: 'PM', contract: 'inflect-pm-export/1', kind: 'files', fileId: w.planted.pageAttachmentId, phase: 'ENDED_EXIT_WINDOW' } });
            expect(JSON.stringify(row)).not.toContain('KEPT');
            expect(owner.heldModules).toEqual([]);
            // The records themselves are read as before.
            expect((await exportModuleRecordsPage(owner, 'pm', 'items', null)).rows.length).toBeGreaterThan(0);
            expect(await readModuleExportStatus(owner, 'pm')).toMatchObject({ open: true, filesKind: 'files' });
        }));
});
