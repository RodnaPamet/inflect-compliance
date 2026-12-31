/**
 * "Export everything" (Islestone module 8.3a) on a real database as `app_user`, with
 * real files in the local store and the queue captured:
 *
 *   - asked by an Owner of the module, signed in, while the deployment lets exports out;
 *     nobody else, and never twice a day or two at once;
 *   - made in parts, page by page, with the rights the person has now; a run that stops
 *     is gone on with from its last part, one that was taken over writes nothing more,
 *     and one that never gets anywhere is given up;
 *   - fetched through the app, recorded each time, or by the store's own link of five
 *     minutes; no answer and no audit row holds an address in the store or a record's text;
 *   - deleted after its week, also once exports are closed; a failed one has no files;
 *   - the database holds the rest: one under way, a row finished whole, no DELETE, the
 *     workspace and the module.
 */
import type { PrismaClient } from '@prisma/client';
import fs from 'fs';
import JSZip from 'jszip';
import { NextRequest } from 'next/server';
import os from 'os';
import path from 'path';

import type { RequestContext } from '@/app-layer/types';

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-workspace-export-'));
// The Platform's local store reads its root once, when it is loaded.
process.env.FILE_STORAGE_ROOT = path.join(ROOT, 'store');

let mockCtx: RequestContext;
jest.mock('@/app-layer/context', () => ({ ...jest.requireActual('@/app-layer/context'), getTenantCtx: async () => mockCtx }));
const mockQueued: Array<{ name: string; payload: Record<string, unknown>; delay?: number }> = [];
jest.mock('@/app-layer/jobs/queue', () => ({
    ...jest.requireActual('@/app-layer/jobs/queue'),
    enqueue: async (name: string, payload: Record<string, unknown>, options?: { delay?: number }) => {
        mockQueued.push({ name, payload, ...(options?.delay ? { delay: options.delay } : {}) });
        return { id: 'job' };
    },
}));

import { buildTenantSystemJobContext } from '@/app-layer/context-system';
import { executorRegistry } from '@/app-layer/jobs/executor-registry';
import { WorkspaceExportRepository } from '@/app-layer/repositories/pm/WorkspaceExportRepository';
import { EXPORT_KEPT_MS, listWorkspaceExports, readWorkspaceExportPart, requestWorkspaceExport } from '@/app-layer/usecases/pm/workspace-export';
import { removeExpiredExports, requeueForgottenExports, runWorkspaceExport, type ExportRunOptions } from '@/app-layer/usecases/pm/workspace-export-run';
import { verifyAuditChain } from '@/lib/audit';
import { PM_EXPORT_KINDS } from '@/lib/modules/pm/exports';
import { runInPmContext } from '@/lib/pm/db-context';
import { resetStorageProvider } from '@/lib/storage';

import { prismaTestClient } from '../helpers/db';
import { PmExportWorld } from '../helpers/pm-export-world';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(300_000);

const DAY = 24 * 60 * 60 * 1000;
const MINUTE = 60_000;
const NOW = new Date('2031-03-17T09:00:00.000Z');
const later = (ms: number) => new Date(NOW.getTime() + ms);
const refusal = (status: number, reason: string) => ({ status, details: expect.objectContaining({ reason }) });
const ENV = ['PM_WORKSPACE_EXPORT', 'STORAGE_PROVIDER', 'S3_BUCKET', 'RATE_LIMIT_ENABLED'] as const;
const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));

describeFn('the export of a whole workspace', () => {
    const prisma: PrismaClient = prismaTestClient();
    const w = new PmExportWorld(prisma, 'pm-wex');
    const other = new PmExportWorld(prismaTestClient(), 'pm-wey');
    let owner: RequestContext;

    const rowOf = (id: string) => prisma.workspaceExport.findUniqueOrThrow({ where: { id } });
    const system = (world = w) => buildTenantSystemJobContext({ tenantId: world.tenantId, job: 'pm-workspace-export' });
    const audits = (action: string, id: string) => prisma.auditLog.findMany({ where: { tenantId: w.tenantId, action, entityId: id }, orderBy: { createdAt: 'asc' } });
    /** Every file in the store. */
    const stored = (): string[] => (fs.existsSync(path.join(ROOT, 'store')) ? (fs.readdirSync(path.join(ROOT, 'store'), { recursive: true, withFileTypes: true }) as fs.Dirent[]).filter((f) => f.isFile()).map((f) => f.name) : []);
    const run = (id: string, options: ExportRunOptions = {}, world = w) => runWorkspaceExport(world.tenantId, id, { now: () => NOW, ...options });
    async function bytesOf(id: string, part: number, now = NOW): Promise<Buffer> {
        const read = await readWorkspaceExportPart(owner, id, part, now);
        if (read.kind !== 'stream') throw new Error(read.kind);
        const chunks: Buffer[] = [];
        for await (const chunk of read.body) chunks.push(Buffer.from(chunk as Buffer));
        expect(Buffer.concat(chunks).byteLength).toBe(read.byteCount);
        return Buffer.concat(chunks);
    }
    /** The export's files, unpacked into one folder as a person would. */
    async function unpacked(id: string): Promise<Record<string, string>> {
        const { exports } = await listWorkspaceExports(owner, NOW);
        const files: Record<string, string> = {};
        for (const part of exports.find((e) => e.id === id)!.parts) {
            const zip = await JSZip.loadAsync(await bytesOf(id, part.number));
            for (const file of Object.values(zip.files)) {
                expect(files[file.name]).toBeUndefined();
                files[file.name] = await file.async('string');
            }
        }
        return files;
    }
    const rowsIn = (files: Record<string, string>, kind: string) =>
        Object.keys(files)
            .filter((name) => name.startsWith(`${kind}.`))
            .flatMap((name) => files[name]!.trimEnd().split('\n'))
            .map((line) => JSON.parse(line) as Record<string, unknown>);

    beforeAll(async () => {
        process.env.PM_WORKSPACE_EXPORT = '1';
        process.env.STORAGE_PROVIDER = 'local';
        process.env.RATE_LIMIT_ENABLED = '0';
        resetStorageProvider();
        await w.open();
        await other.open();
        process.env.MODULE_PREVIEW_PM_TENANTS = `${w.tenantId},${other.tenantId}`;
        await w.plant();
        owner = w.as('owner');
    });
    beforeEach(async () => {
        process.env.PM_WORKSPACE_EXPORT = '1';
        mockQueued.length = 0;
        fs.rmSync(path.join(ROOT, 'store'), { recursive: true, force: true });
        await prisma.workspaceExport.deleteMany({ where: { tenantId: { in: [w.tenantId, other.tenantId] } } });
    });
    afterAll(async () => {
        for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
        resetStorageProvider();
        fs.rmSync(ROOT, { recursive: true, force: true });
        await other.close();
        await w.close();
    });

    describe('asking', () => {
        it('is queued once and recorded', async () => {
            const { id } = await requestWorkspaceExport(owner, NOW);
            expect(mockQueued).toEqual([{ name: 'pm-workspace-export', payload: { tenantId: w.tenantId, exportId: id } }]);
            expect(await audits('WORKSPACE_EXPORT_REQUESTED', id)).toEqual([expect.objectContaining({ userId: owner.userId, actorType: 'USER' })]);
            expect(await listWorkspaceExports(owner, NOW)).toEqual({
                exports: [{ id, status: 'QUEUED', requestedByName: 'owner', requestedAt: NOW.toISOString(), finishedAt: null, keptUntil: null, failure: null, records: 0, parts: [] }],
                wait: { reason: 'UNDER_WAY', until: null },
                keptDays: 7,
            });
        });

        it('is once a day, one at a time, also for two who ask at once', async () => {
            const asked = await Promise.allSettled([requestWorkspaceExport(owner, NOW), requestWorkspaceExport(owner, NOW)]);
            expect(asked.map((a) => a.status).sort()).toEqual(['fulfilled', 'rejected']);
            expect((asked.find((a) => a.status === 'rejected') as PromiseRejectedResult).reason).toMatchObject(refusal(409, 'EXPORT_UNDER_WAY'));
            const { id } = (asked.find((a) => a.status === 'fulfilled') as PromiseFulfilledResult<{ id: string }>).value;
            expect(mockQueued).toHaveLength(1);
            expect(await run(id)).toMatchObject({ outcome: 'READY' });
            await expect(requestWorkspaceExport(owner, later(DAY - 1))).rejects.toMatchObject(refusal(409, 'EXPORT_DAILY'));
            expect((await listWorkspaceExports(owner, later(DAY - 1))).wait).toEqual({ reason: 'DAILY', until: later(DAY).toISOString() });
            await requestWorkspaceExport(owner, later(DAY));
            // Another workspace's day is its own.
            await requestWorkspaceExport(other.as('owner'), NOW);
        });

        it('may be asked again after one that failed, three times a day at most', async () => {
            for (const at of [0, 1, 2]) {
                const { id } = await requestWorkspaceExport(owner, later(at * MINUTE));
                await prisma.workspaceExport.update({ where: { id }, data: { status: 'FAILED', failureCode: 'GAVE_UP', finishedAt: later(at * MINUTE) } });
            }
            await expect(requestWorkspaceExport(owner, later(3 * MINUTE))).rejects.toMatchObject(refusal(409, 'EXPORT_DAILY'));
            await requestWorkspaceExport(owner, later(DAY));
        });

        it('is for the module’s Owners alone, signed in, and each refusal is recorded', async () => {
            const { id } = await requestWorkspaceExport(owner, NOW);
            await run(id);
            const before = await prisma.auditLog.count({ where: { tenantId: w.tenantId, action: 'AUTHZ_DENIED' } });
            for (const key of ['admin', 'member', 'viewer', 'guest']) {
                const ctx = w.as(key);
                await expect(requestWorkspaceExport(ctx, later(DAY))).rejects.toMatchObject({ status: 403 });
                await expect(listWorkspaceExports(ctx, NOW)).rejects.toMatchObject({ status: 403 });
                await expect(readWorkspaceExportPart(ctx, id, 1, NOW)).rejects.toMatchObject({ status: 403 });
            }
            for (const by of [{ apiKeyId: 'key' }, { agentId: 'agent-1' }, { actorType: 'JOB' as const }]) {
                await expect(requestWorkspaceExport({ ...owner, ...by } as RequestContext, later(DAY))).rejects.toMatchObject({ status: 403 });
                await expect(readWorkspaceExportPart({ ...owner, ...by } as RequestContext, id, 1, NOW)).rejects.toMatchObject({ status: 403 });
            }
            expect(await prisma.auditLog.count({ where: { tenantId: w.tenantId, action: 'AUTHZ_DENIED' } })).toBe(before + 18);
            expect(await prisma.workspaceExport.count({ where: { tenantId: w.tenantId } })).toBe(1);
        });

        it('is an unknown address while the deployment lets no export out', async () => {
            const { id } = await requestWorkspaceExport(owner, NOW);
            await run(id);
            process.env.PM_WORKSPACE_EXPORT = '0';
            for (const asked of [requestWorkspaceExport(owner, later(DAY)), listWorkspaceExports(owner), readWorkspaceExportPart(owner, id, 1, NOW)]) await expect(asked).rejects.toMatchObject({ status: 404 });
        });
    });

    describe('making it', () => {
        it('holds every kind’s rows once, in however many files, and says what is in it and what is not', async () => {
            const { id } = await requestWorkspaceExport(owner, NOW);
            const outcome = await run(id, { partBytes: 4000, pageRows: 3 });
            expect(outcome.outcome).toBe('READY');
            const files = await unpacked(id);
            const manifest = JSON.parse(files['manifest.json']!) as { contract: string; zips: number; kinds: { kind: string; records: number; files: string[] }[]; leftOut: Record<string, string>; exportId: string };
            expect(manifest).toMatchObject({ contract: 'inflect-pm-export/1', exportId: id });
            expect(manifest.zips).toBeGreaterThan(3);
            expect(manifest.kinds.map((k) => k.kind)).toEqual([...PM_EXPORT_KINDS]);
            for (const { kind, records, files: named } of manifest.kinds) {
                const rows = rowsIn(files, kind);
                expect({ kind, rows: rows.length }).toEqual({ kind, rows: records });
                expect(records).toBeGreaterThan(0);
                expect(new Set(rows.map((r) => JSON.stringify(r))).size).toBe(records);
                expect(named).toEqual(Object.keys(files).filter((name) => name.startsWith(`${kind}.`)));
            }
            expect(Object.keys(manifest.leftOut)).toContain('WorkspaceExport');
            const text = Object.values(files).join('\n');
            expect(text.match(/(GONE|MINE|SECRET)[^"]*/g) ?? []).toEqual([]);
            expect(text).toContain('KEPT item „Ремонт“');
            expect(text).not.toContain('tenants/');
            const { records } = (await listWorkspaceExports(owner, NOW)).exports[0]!;
            expect(records).toBe(manifest.kinds.reduce((sum, k) => sum + k.records, 0));
        });

        it('is recorded by counts and hashes, never by a record’s text or an address in the store', async () => {
            const { id } = await requestWorkspaceExport(owner, NOW);
            await run(id);
            await bytesOf(id, 1);
            const [made] = await audits('WORKSPACE_EXPORT_MADE', id);
            expect(made!.metadataJson).toMatchObject({ contract: 'inflect-pm-export/1', rowCounts: { teams: 2 }, parts: [{ number: 1, sha256: expect.stringMatching(/^[0-9a-f]{64}$/) }] });
            const [fetched] = await audits('WORKSPACE_EXPORT_DOWNLOADED', id);
            expect(fetched).toMatchObject({ userId: owner.userId, metadataJson: { part: 1, parts: 1 } });
            const trail = JSON.stringify(await prisma.auditLog.findMany({ where: { tenantId: w.tenantId, entityId: id } }));
            expect(trail).not.toMatch(/KEPT|tenants\//);
            expect(JSON.stringify(await listWorkspaceExports(owner, NOW))).not.toMatch(/tenants\/|sha256|[0-9a-f]{64}/);
            expect((await verifyAuditChain(w.tenantId)).valid).toBe(true);
        });

        it('goes on in another run from the last part stored', async () => {
            const { id } = await requestWorkspaceExport(owner, NOW);
            const whole = await run(id, { partBytes: 4000, pageRows: 3 });
            const once = await unpacked(id);
            await prisma.workspaceExport.deleteMany({ where: { tenantId: w.tenantId } });
            mockQueued.length = 0;

            const { id: again } = await requestWorkspaceExport(owner, NOW);
            let turns = 0;
            let outcome = await run(again, { partBytes: 4000, pageRows: 3, runMs: 0 });
            while (outcome.outcome === 'GOES_ON' && turns++ < 100) outcome = await run(again, { partBytes: 4000, pageRows: 3, runMs: 0 });
            expect(turns).toBeGreaterThan(3);
            expect(outcome).toEqual(whole);
            // Asked for once by the person, and once by each run that did not finish.
            expect(mockQueued).toHaveLength(1 + turns);
            const inTurns = await unpacked(again);
            for (const name of Object.keys(once)) if (name !== 'manifest.json') expect({ name, text: inTurns[name] }).toEqual({ name, text: once[name] });
            expect(await run(again)).toEqual({ outcome: 'NOT_WAITING' });
        });

        it('goes on after a store that failed, keeping what was stored and deleting nothing twice', async () => {
            const { LocalStorageProvider } = await import('@/lib/storage/local-provider');
            const { id } = await requestWorkspaceExport(owner, NOW);
            expect(await run(id, { partBytes: 4000, pageRows: 3, runMs: 0 })).toEqual({ outcome: 'GOES_ON' });
            const write = jest.spyOn(LocalStorageProvider.prototype, 'write').mockRejectedValueOnce(new Error('the disk is full'));
            await expect(run(id, { partBytes: 4000, pageRows: 3 })).rejects.toThrow('the disk is full');
            write.mockRestore();
            const row = await rowOf(id);
            expect(row).toMatchObject({ status: 'QUEUED', runNumber: 2, runsWithoutPart: 1 });
            // Named before it was written, so whatever reached the store is found.
            expect((row.partsJson as { number: number | null }[]).map((p) => p.number)).toEqual([1, null]);
            expect(await run(id, { partBytes: 4000, pageRows: 3 })).toMatchObject({ outcome: 'READY' });
            const parts = (await listWorkspaceExports(owner, NOW)).exports[0]!.parts.map((p) => p.number);
            expect(parts).toEqual(parts.map((_, i) => i + 1));
            expect(JSON.parse((await unpacked(id))['manifest.json']!).zips).toBe(parts.length);
        });

        it('is given up after runs that got nowhere', async () => {
            const { id } = await requestWorkspaceExport(owner, NOW);
            await prisma.workspaceExport.update({ where: { id }, data: { runNumber: 5, runsWithoutPart: 5 } });
            expect(await run(id)).toEqual({ outcome: 'FAILED', failure: 'GAVE_UP' });
            expect(await rowOf(id)).toMatchObject({ status: 'FAILED', failureCode: 'GAVE_UP', finishedAt: NOW, removedAt: NOW, partsJson: [] });
            expect(await audits('WORKSPACE_EXPORT_FAILED', id)).toHaveLength(1);
        });

        it('is made with the rights the person has now: one who left, or lost the key, is given nothing', async () => {
            // An Owner of the module who is no owner of the workspace: the role is a row, and it can be taken back.
            const mine = { tenantId: w.tenantId, userId: w.users.member! };
            const grant = () => prisma.tenantModuleRole.create({ data: { ...mine, module: 'PM', role: 'OWNER' } });
            for (const [lose, back] of [
                [() => prisma.tenantModuleRole.deleteMany({ where: mine }), grant],
                [() => prisma.tenantMembership.updateMany({ where: mine, data: { status: 'DEACTIVATED' } }), () => prisma.tenantMembership.updateMany({ where: mine, data: { status: 'ACTIVE' } })],
            ] as const) {
                await prisma.tenantModuleRole.deleteMany({ where: mine });
                await grant();
                await prisma.workspaceExport.deleteMany({ where: { tenantId: w.tenantId } });
                const { id } = await requestWorkspaceExport(w.as('member', 'OWNER'), NOW);
                expect(await run(id, { partBytes: 4000, pageRows: 3, runMs: 0 })).toEqual({ outcome: 'GOES_ON' });
                expect(stored()).toHaveLength(1);
                await lose();
                try {
                    expect(await run(id)).toEqual({ outcome: 'FAILED', failure: 'NOT_ALLOWED' });
                    expect(await rowOf(id)).toMatchObject({ status: 'FAILED', failureCode: 'NOT_ALLOWED', partsJson: [] });
                    expect(stored()).toEqual([]);
                } finally {
                    await back();
                }
            }
            await prisma.tenantModuleRole.deleteMany({ where: mine });
        });

        it('is one run’s at a time: the one that was taken over writes nothing more and leaves no bytes', async () => {
            const { id } = await requestWorkspaceExport(owner, NOW);
            const { LocalStorageProvider } = await import('@/lib/storage/local-provider');
            const real = LocalStorageProvider.prototype.write;
            // While the bytes are on their way, the night ends the export and clears its row.
            const write = jest.spyOn(LocalStorageProvider.prototype, 'write').mockImplementationOnce(async function (this: InstanceType<typeof LocalStorageProvider>, ...args) {
                await prisma.workspaceExport.update({ where: { id }, data: { status: 'FAILED', failureCode: 'STOPPED', finishedAt: NOW, removedAt: NOW, partsJson: [] } });
                return real.apply(this, args);
            });
            try {
                expect(await run(id)).toEqual({ outcome: 'TAKEN_OVER' });
            } finally {
                write.mockRestore();
            }
            expect(await rowOf(id)).toMatchObject({ status: 'FAILED', failureCode: 'STOPPED', partsJson: [] });
            expect(stored()).toEqual([]);
            expect(await audits('WORKSPACE_EXPORT_MADE', id)).toEqual([]);
        });

        it('is not begun twice while a run is alive, and is taken over from one that went silent', async () => {
            const { id } = await requestWorkspaceExport(owner, NOW);
            await prisma.workspaceExport.update({ where: { id }, data: { status: 'RUNNING', runNumber: 1, runsWithoutPart: 1, progressedAt: later(-29 * MINUTE) } });
            expect(await run(id)).toEqual({ outcome: 'NOT_WAITING' });
            await prisma.workspaceExport.update({ where: { id }, data: { progressedAt: later(-31 * MINUTE) } });
            expect(await run(id)).toMatchObject({ outcome: 'READY' });
            expect(await runInPmContext(owner, (db) => WorkspaceExportRepository.progress(db, owner, { id, runNumber: 1 }, { status: 'QUEUED' }))).toBe(false);
        });

        it('keeps one export at a time in one worker, and asks again in a minute', async () => {
            const { id } = await requestWorkspaceExport(owner, NOW);
            const { id: theirs } = await requestWorkspaceExport(other.as('owner'), NOW);
            mockQueued.length = 0;
            const [first, second] = await Promise.all([run(id), run(theirs, {}, other)]);
            expect([first.outcome, second.outcome]).toEqual(['READY', 'BUSY']);
            expect(mockQueued).toEqual([{ name: 'pm-workspace-export', payload: { tenantId: other.tenantId, exportId: theirs }, delay: MINUTE }]);
            // The other workspace's export holds the other workspace's rows.
            expect(await run(theirs, {}, other)).toMatchObject({ outcome: 'READY' });
            expect((await prisma.workspaceExport.findUniqueOrThrow({ where: { id: theirs } })).rowCountsJson).toMatchObject({ teams: 2, items: 0 });
        });

        it('makes nothing once the switch is closed, and the quarter hour asks for what was lost', async () => {
            const { id } = await requestWorkspaceExport(owner, NOW);
            process.env.PM_WORKSPACE_EXPORT = '0';
            expect(await run(id)).toEqual({ outcome: 'CLOSED' });
            expect(await requeueForgottenExports(await system(), later(DAY))).toEqual({ asked: 0 });
            process.env.PM_WORKSPACE_EXPORT = '1';
            mockQueued.length = 0;
            expect(await requeueForgottenExports(await system(), later(9 * MINUTE))).toEqual({ asked: 0 });
            expect(await requeueForgottenExports(await system(), later(11 * MINUTE))).toEqual({ asked: 1 });
            expect(mockQueued).toEqual([{ name: 'pm-workspace-export', payload: { tenantId: w.tenantId, exportId: id } }]);
        });

        it('runs as the worker’s job', async () => {
            const { id } = await requestWorkspaceExport(owner, new Date());
            expect(await executorRegistry.execute('pm-workspace-export', { tenantId: w.tenantId, exportId: id })).toMatchObject({ success: true, details: expect.objectContaining({ status: 'READY', parts: 1 }) });
            expect(await executorRegistry.execute('pm-workspace-export', { tenantId: w.tenantId })).toMatchObject({ success: true, itemsScanned: 0, details: expect.objectContaining({ status: 'SWEPT' }) });
            // Given up is an error nobody tries again, and the next one may be asked for.
            await prisma.workspaceExport.deleteMany({ where: { tenantId: w.tenantId } });
            const { id: stuck } = await requestWorkspaceExport(owner, new Date());
            await prisma.workspaceExport.update({ where: { id: stuck }, data: { runNumber: 5, runsWithoutPart: 5 } });
            expect(await executorRegistry.execute('pm-workspace-export', { tenantId: w.tenantId, exportId: stuck })).toMatchObject({ success: false, noRetry: true, errorMessage: 'workspace export: GAVE_UP' });
        });
    });

    describe('fetching it', () => {
        const route = async (id: string, part: string, headers: Record<string, string> = {}) => {
            const { GET } = await import('@/app/api/t/[tenantSlug]/pm/exports/[exportId]/parts/[part]/route');
            return GET(new NextRequest(`http://localhost/api/t/x/pm/exports/${id}/parts/${part}`, { headers }), { params: Promise.resolve({ tenantSlug: w.tenantId, exportId: id, part }) } as never);
        };

        it('answers the bytes as a file to save, kept in no cache', async () => {
            mockCtx = owner;
            const { GET, POST } = await import('@/app/api/t/[tenantSlug]/pm/exports/route');
            const params = { params: Promise.resolve({ tenantSlug: w.tenantId }) } as never;
            const asked = await POST(new NextRequest('http://localhost/api/t/x/pm/exports', { method: 'POST' }), params);
            expect(asked.status).toBe(202);
            const { id } = (await asked.json()) as { id: string };
            await runWorkspaceExport(w.tenantId, id);
            expect(((await (await GET(new NextRequest('http://localhost/api/t/x/pm/exports'), params)).json()) as { exports: { status: string }[] }).exports[0]!.status).toBe('READY');
            const res = await route(id, '1');
            expect(res.status).toBe(200);
            expect(Object.fromEntries(res.headers)).toMatchObject({ 'content-type': 'application/zip', 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' });
            expect(res.headers.get('content-disposition')).toMatch(/^attachment; filename="islestone-export-\d{4}-\d\d-\d\d-1\.zip"/);
            expect(Object.keys((await JSZip.loadAsync(await res.arrayBuffer())).files)).toContain('manifest.json');
            expect((await route(id, '1', { 'sec-fetch-site': 'cross-site' })).status).toBe(403);
            for (const part of ['0', '-1', '1.5', '../1', '1 OR 1=1', '999999']) expect((await route(id, part)).status).toBe(400);
            for (const [at, part] of [[id, '2'], ['nothing', '1']] as const) expect((await route(at, part)).status).toBe(404);
            mockCtx = w.as('admin');
            expect((await route(id, '1')).status).toBe(403);
        });

        it('is another workspace’s 404, though its Owner asks by the export’s id', async () => {
            const { id } = await requestWorkspaceExport(owner, NOW);
            await run(id);
            await expect(readWorkspaceExportPart(other.as('owner'), id, 1, NOW)).rejects.toMatchObject(refusal(404, 'EXPORT_NOT_THERE'));
            expect((await listWorkspaceExports(other.as('owner'), NOW)).exports).toEqual([]);
        });

        it('in a store that signs, is the store’s own link of five minutes', async () => {
            const { S3StorageProvider } = await import('@/lib/storage/s3-provider');
            const signed = jest.spyOn(S3StorageProvider.prototype, 'createSignedDownloadUrl').mockResolvedValue('https://store.example/signed');
            const written = jest.spyOn(S3StorageProvider.prototype, 'write').mockImplementation(async (pathKey, input) => ({ pathKey, sha256: 'd'.repeat(64), sizeBytes: (input as Buffer).length }) as never);
            process.env.STORAGE_PROVIDER = 's3';
            process.env.S3_BUCKET = 'test-bucket';
            resetStorageProvider();
            try {
                const { id } = await requestWorkspaceExport(owner, NOW);
                await run(id);
                expect(await readWorkspaceExportPart(owner, id, 1, NOW)).toEqual({ kind: 'link', url: 'https://store.example/signed' });
                const key = written.mock.calls[0]![0];
                expect(key.startsWith(`tenants/${w.tenantId}/exports/`)).toBe(true);
                expect(signed.mock.calls).toEqual([[key, { expiresIn: 300, downloadFilename: 'islestone-export-2031-03-17-1.zip' }]]);
                expect(await audits('WORKSPACE_EXPORT_DOWNLOADED', id)).toHaveLength(1);
            } finally {
                signed.mockRestore();
                written.mockRestore();
                process.env.STORAGE_PROVIDER = 'local';
                resetStorageProvider();
            }
        });
    });

    describe('its end', () => {
        it('is deleted by the night after its week, also once exports are closed', async () => {
            const { id } = await requestWorkspaceExport(owner, NOW);
            await run(id, { partBytes: 4000, pageRows: 3 });
            const parts = (await listWorkspaceExports(owner, NOW)).exports[0]!.parts.length;
            expect(stored()).toHaveLength(parts);
            const over = later(EXPORT_KEPT_MS);
            expect(await removeExpiredExports(await system(), later(EXPORT_KEPT_MS))).toEqual({ exports: 0, left: 0 });
            // Its week is over at once for whoever asks, before the night has come.
            await expect(readWorkspaceExportPart(owner, id, 1, over)).rejects.toMatchObject(refusal(404, 'EXPORT_NOT_THERE'));
            expect((await listWorkspaceExports(owner, over)).exports[0]).toMatchObject({ status: 'EXPIRED', parts: [], keptUntil: null });
            process.env.PM_WORKSPACE_EXPORT = '0';
            expect(await removeExpiredExports(await system(), later(EXPORT_KEPT_MS + 1))).toEqual({ exports: 1, left: 0 });
            expect(stored()).toEqual([]);
            expect(await rowOf(id)).toMatchObject({ status: 'EXPIRED', partsJson: [], removedAt: later(EXPORT_KEPT_MS + 1) });
            expect(await audits('WORKSPACE_EXPORT_REMOVED', id)).toEqual([expect.objectContaining({ detailsJson: expect.objectContaining({ recordCount: parts }) })]);
            expect(await removeExpiredExports(await system(), later(EXPORT_KEPT_MS + DAY))).toEqual({ exports: 0, left: 0 });
        });

        it('says so when the store would not delete a file, and tries again the next night', async () => {
            const { LocalStorageProvider } = await import('@/lib/storage/local-provider');
            const { id } = await requestWorkspaceExport(owner, new Date(Date.now() - EXPORT_KEPT_MS - DAY));
            await run(id, { now: () => new Date(Date.now() - EXPORT_KEPT_MS - DAY) });
            const remove = jest.spyOn(LocalStorageProvider.prototype, 'delete').mockRejectedValue(new Error('no'));
            try {
                expect(await executorRegistry.execute('pm-attachment-purge', { tenantId: w.tenantId })).toMatchObject({ success: false, errorMessage: 'expired exports whose files are still there: 1' });
                expect((await rowOf(id)).status).toBe('READY');
            } finally {
                remove.mockRestore();
            }
            expect(await executorRegistry.execute('pm-attachment-purge', { tenantId: w.tenantId })).toMatchObject({ success: true });
            expect(stored()).toEqual([]);
        });

        it('comes after two days for an export nobody finished', async () => {
            const { id } = await requestWorkspaceExport(owner, NOW);
            await run(id, { partBytes: 4000, pageRows: 3, runMs: 0 });
            await removeExpiredExports(await system(), later(2 * DAY));
            expect((await rowOf(id)).status).toBe('QUEUED');
            await removeExpiredExports(await system(), later(2 * DAY + 1));
            expect(await rowOf(id)).toMatchObject({ status: 'FAILED', failureCode: 'STOPPED', partsJson: [] });
            expect(stored()).toEqual([]);
        });
    });

    describe('in the database', () => {
        const insert = (data: Record<string, unknown>) => prisma.workspaceExport.create({ data: { tenantId: w.tenantId, requestedByUserId: owner.userId, ...data } as never });

        it('a row is finished whole, names its failure, and holds JSON of its shape', async () => {
            for (const [data, constraint] of [
                [{ status: 'READY' }, 'WorkspaceExport_finished_whole'],
                [{ status: 'RUNNING', finishedAt: NOW }, 'WorkspaceExport_finished_whole'],
                [{ status: 'FAILED', finishedAt: NOW }, 'WorkspaceExport_failure_named'],
                [{ status: 'FAILED', finishedAt: NOW, failureCode: 'Ana left' }, 'WorkspaceExport_failure_named'],
                [{ status: 'EXPIRED', finishedAt: NOW }, 'WorkspaceExport_expired_removed'],
                [{ runNumber: 1, runsWithoutPart: 2 }, 'WorkspaceExport_runs_counted'],
                [{ partsJson: {} }, 'WorkspaceExport_json_shapes'],
                [{ rowCountsJson: [] }, 'WorkspaceExport_json_shapes'],
            ] as const) await expect(insert(data)).rejects.toThrow(constraint);
            await insert({});
            await expect(insert({})).rejects.toMatchObject({ code: 'P2002' });
            await insert({ status: 'FAILED', finishedAt: NOW, failureCode: 'STOPPED' });
        });

        it('is no request’s to delete, no other workspace’s to see, and nobody’s without the module', async () => {
            const { id } = await insert({});
            await expect(runInPmContext(owner, (db) => db.workspaceExport.deleteMany({ where: { id } }))).rejects.toThrow(/permission denied/);
            const seen = (ctx: RequestContext) => runInPmContext(ctx, (db) => db.workspaceExport.findMany({ where: { id } }));
            expect(await seen(owner)).toHaveLength(1);
            expect(await seen(other.as('owner'))).toEqual([]);
            const { runInTenantContext } = await import('@/lib/db-context');
            expect(await runInTenantContext({ ...owner, heldModules: [] } as RequestContext, (db) => db.workspaceExport.findMany({ where: { id } }))).toEqual([]);
            await expect(runInPmContext(other.as('owner'), (db) => db.workspaceExport.create({ data: { tenantId: w.tenantId, requestedByUserId: owner.userId } }))).rejects.toThrow(/row-level security/);
        });
    });
});
