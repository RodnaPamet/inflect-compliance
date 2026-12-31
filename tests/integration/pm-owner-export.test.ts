/**
 * The PM module's exporter (Islestone module 8.3a) on a real database as `app_user`,
 * through both of its readers, the page function and the Platform's owner export:
 *
 *   - a workspace with something of every kind gives it back, readable, each row once
 *     however small the pages are, and each naming the others by id;
 *   - what a person deleted is not in it, whichever way it was deleted; nor is what is one
 *     person's own, a draft, a secret, or another workspace's;
 *   - the Platform's door opens for the workspace's OWNER while the deployment lets exports
 *     out, also once the workspace switched the module off, and closes with the grant.
 */
import type { PrismaClient } from '@prisma/client';

import { exportModuleRecordsPage, readModuleExportStatus } from '@/app-layer/usecases/module-owner-export';
import { createPage } from '@/app-layer/usecases/pm/page';
import { exportedProject, readPmExportPage } from '@/app-layer/usecases/pm/owner-export';
import type { ModuleExportPage } from '@/lib/modules/export-types';
import { PM_EXPORT_KINDS, type PmExportKind } from '@/lib/modules/pm/exports';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';
import { resolveTenantContext } from '@/lib/tenant-context';
import type { RequestContext } from '@/app-layer/types';

import { prismaTestClient } from '../helpers/db';
import { PmExportWorld } from '../helpers/pm-export-world';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(300_000);

type Row = Record<string, unknown>;

describeFn('the PM module export', () => {
    const prisma: PrismaClient = prismaTestClient();
    const w = new PmExportWorld(prisma, 'pm-exp');
    const other = new PmExportWorld(prismaTestClient(), 'pm-exq');
    const saved = process.env.PM_WORKSPACE_EXPORT;
    let owner: RequestContext;
    let all: Record<PmExportKind, Row[]>;

    async function readKind(kind: PmExportKind, take: number, world = w): Promise<Row[]> {
        const ctx = world.as('owner');
        const rows: Row[] = [];
        let cursor: string | null = null;
        for (let pages = 0; pages < 500; pages++) {
            const after: string | null = cursor;
            const page: ModuleExportPage = await runInPmReadContext(ctx, (db) => readPmExportPage(db, { tenantId: world.tenantId, userId: ctx.userId }, kind, after, take));
            expect(page.rows.length).toBeLessThanOrEqual(take);
            rows.push(...page.rows);
            if (page.nextCursor === null) return rows;
            expect(page.nextCursor.length).toBeLessThanOrEqual(64);
            cursor = page.nextCursor;
        }
        throw new Error(`${kind} never ends`);
    }
    async function readAll(take: number, world = w): Promise<Record<PmExportKind, Row[]>> {
        const out = {} as Record<PmExportKind, Row[]>;
        for (const kind of PM_EXPORT_KINDS) out[kind] = await readKind(kind, take, world);
        return out;
    }

    beforeAll(async () => {
        process.env.PM_WORKSPACE_EXPORT = '1';
        await w.open();
        await other.open();
        process.env.MODULE_PREVIEW_PM_TENANTS = `${w.tenantId},${other.tenantId}`;
        await w.plant();
        await other.item('KEPT but elsewhere', 'STARTED');
        owner = w.as('owner');
        all = await readAll(200);
    });
    afterAll(async () => {
        if (saved === undefined) delete process.env.PM_WORKSPACE_EXPORT;
        else process.env.PM_WORKSPACE_EXPORT = saved;
        await other.close();
        await w.close();
    });

    it('gives something of every kind', () => {
        expect(PM_EXPORT_KINDS.filter((kind) => all[kind].length === 0)).toEqual([]);
    });

    it('gives each row once, whatever the size of a page', async () => {
        const small = await readAll(1);
        for (const kind of PM_EXPORT_KINDS) expect({ kind, rows: small[kind] }).toEqual({ kind, rows: all[kind] });
    });

    it('writes what was encrypted as readable text, dates as dates and numbers as they were typed', () => {
        const item = all.items.find((r) => r.id === w.planted.itemId)!;
        expect(item).toMatchObject({ title: 'KEPT item „Ремонт“', description: 'KEPT description', dueDate: '2031-03-20', createdBy: { name: 'owner' }, number: 1 });
        expect(item.customFieldValues).toEqual([expect.objectContaining({ fieldType: 'NUMBER', numberValue: '12.5', textValue: null })]);
        expect(item.labels).toEqual([{ labelId: all.labels[0]!.id }]);
        expect(item.descriptionJson).toMatchObject({ type: 'doc' });
        expect(all.firms).toEqual([expect.objectContaining({ name: 'KEPT firm', retiredAt: null, people: [{ userId: w.users.member, name: 'member' }] })]);
        expect(all.pages.find((r) => r.id === w.planted.pageId)!.content).toMatchObject({ plainText: 'KEPT body', contentJson: { type: 'doc' } });
        expect(all.comments.map((r) => r.body).sort()).toEqual(['KEPT comment', 'KEPT page comment']);
        expect(all['imported-changes'][0]).toMatchObject({ changeJson: { field: 'KEPT field' } });
        expect(all['automation-rules'][0]).toMatchObject({ actionConfigJson: { message: 'KEPT notice' } });
        expect(all['intake-requests'][0]).toMatchObject({ requesterAddress: 'ana@example.com', requestBody: 'KEPT request text' });
        expect(JSON.stringify(all)).not.toMatch(/"(v1|v2):/);
    });

    it('leaves out what a person deleted, with everything in it', () => {
        const text = JSON.stringify(all);
        expect(text.match(/GONE[^"]*/g) ?? []).toEqual([]);
        // Not by its id either, where a row is nothing but ids.
        expect(text).not.toContain(w.planted.deletedItemId);
        // An archived project was put aside, not deleted.
        expect(all.projects.map((r) => r.keyPrefix).sort()).toEqual(['ATT', 'MOB', 'PLT']);
        expect(all['key-prefixes'].map((r) => r.prefix)).toEqual(['ATT', 'MOB', 'PLT']);
        expect(all.items.map((r) => r.title)).toContain('KEPT item of an archived project');
    });

    it('leaves out what is one person’s own, and every secret', () => {
        const text = JSON.stringify(all);
        expect(text.match(/(MINE|SECRET)[^"]*/g) ?? []).toEqual([]);
        expect(text).not.toContain('SICK');
        expect(all.webhooks[0]).toMatchObject({ name: 'KEPT webhook', urlHost: 'hooks.example.com' });
        expect(text).not.toContain('tenants/');
    });

    it('says where each file is fetched, by an address that asks who is asking', () => {
        const addressOf = (id: string) => all.files.find((r) => r.id === id)!.address;
        expect(addressOf(w.planted.attachmentId)).toBe(`pm/files/${w.planted.attachmentId}`);
        expect(addressOf(w.planted.pageAttachmentId)).toBe(`pm/pages/${w.planted.pageId}/files/${w.planted.pageAttachmentId}`);
        expect(all.files.find((r) => r.id === w.planted.attachmentId)).toMatchObject({ storedFile: { fileName: 'KEPT plan.pdf', byteCount: '1234' } });
    });

    it('names only its own workspace’s rows', async () => {
        expect(JSON.stringify(all)).not.toContain('KEPT but elsewhere');
        expect((await readKind('items', 200, other)).map((r) => r.title)).toEqual(['KEPT but elsewhere']);
        // The reader's own filter, without row-level security to help it.
        const page = await prisma.$transaction((db) => readPmExportPage(db as never, { tenantId: other.tenantId, userId: owner.userId }, 'items', null, 200));
        expect(page.rows.map((r) => r.title)).toEqual(['KEPT but elsewhere']);
    });

    it('refuses a cursor it never gave', async () => {
        const read = (kind: string, cursor: string) => runInPmReadContext(owner, (db) => readPmExportPage(db, { tenantId: w.tenantId, userId: owner.userId }, kind, cursor, 10));
        for (const cursor of ['x', "1' OR 1=1", '-1', '99999999999999999999']) await expect(read('item-history', cursor)).rejects.toMatchObject({ status: 400 });
        for (const cursor of ['x', ':1', 'a:b', 'a:99999999999999999999']) await expect(read('item-old-keys', cursor)).rejects.toMatchObject({ status: 400 });
        await expect(read('nothing', 'x')).rejects.toThrow('Unknown PM export kind');
    });

    it('ends a page of whole documents early, at eight megabytes of them', async () => {
        const ctx = other.as('owner');
        const ids: string[] = [];
        for (const title of ['One', 'Two', 'Three']) ids.push((await createPage(ctx, { projectId: null, title })).id);
        const text = 'x'.repeat(4 * 1024 * 1024);
        await runInPmContext(ctx, async (db) => {
            for (const pageId of ids) await db.pageContent.updateMany({ where: { pageId }, data: { plainText: text } });
        });
        const sizes: number[] = [];
        let cursor: string | null = null;
        do {
            const after: string | null = cursor;
            const page: ModuleExportPage = await runInPmReadContext(ctx, (db) => readPmExportPage(db, { tenantId: other.tenantId, userId: ctx.userId }, 'pages', after, 200));
            sizes.push(page.rows.length);
            cursor = page.nextCursor;
        } while (cursor !== null);
        // One of them is more than half the bound once it is encrypted, so each is a page.
        expect(sizes).toEqual([1, 1, 1]);
    });

    it('asks one place which projects are in it', () => {
        expect(exportedProject({ tenantId: w.tenantId, userId: owner.userId })).toEqual({ deletedAt: null });
    });

    describe('through the Platform’s owner export', () => {
        const ctxOf = async (key: string): Promise<RequestContext> => {
            const resolved = await resolveTenantContext({ tenantSlug: w.tenantId }, w.users[key]!);
            return { ...w.as(key as 'owner'), heldModules: resolved.heldModules } as RequestContext;
        };

        it('reads the same rows, and records each page by its count', async () => {
            const ctx = await ctxOf('owner');
            expect(await readModuleExportStatus(ctx, 'pm')).toEqual({ module: 'PM', open: true, phase: 'NOT_GOVERNED', contract: 'inflect-pm-export/1', kinds: PM_EXPORT_KINDS, filesKind: null, withheld: [], ownAccess: null });
            const page = await exportModuleRecordsPage(ctx, 'pm', 'items', null);
            expect(page.rows).toEqual(all.items);
            const audit = await prisma.auditLog.findFirstOrThrow({ where: { tenantId: w.tenantId, action: 'MODULE_RECORDS_EXPORTED' }, orderBy: { createdAt: 'desc' } });
            expect(audit.detailsJson).toMatchObject({ module: 'PM', contract: 'inflect-pm-export/1', kind: 'items', rows: all.items.length, more: false });
            expect(JSON.stringify(audit.detailsJson)).not.toContain('KEPT');
        });

        it('is the owner’s alone', async () => {
            for (const key of ['admin', 'member']) await expect(exportModuleRecordsPage(w.as(key), 'pm', 'items', null)).rejects.toMatchObject({ status: 403 });
            await expect(exportModuleRecordsPage({ ...owner, apiKeyId: 'key' }, 'pm', 'items', null)).rejects.toMatchObject({ status: 403 });
        });

        it('stays open for a workspace that switched the module off, and holds nothing for it afterwards', async () => {
            await prisma.tenantModuleOptOut.create({ data: { tenantId: w.tenantId, module: 'PM' } });
            try {
                const ctx = await ctxOf('owner');
                expect(ctx.heldModules).not.toContain('PM');
                expect((await exportModuleRecordsPage(ctx, 'pm', 'items', null)).rows).toEqual(all.items);
                expect(ctx.heldModules).not.toContain('PM');
            } finally {
                await prisma.tenantModuleOptOut.deleteMany({ where: { tenantId: w.tenantId } });
            }
        });

        it('is closed while the deployment lets no export out, and once the grant is withdrawn', async () => {
            process.env.PM_WORKSPACE_EXPORT = '0';
            expect(await readModuleExportStatus(owner, 'pm')).toEqual({ module: 'PM', open: false, reason: 'MODULE_EXPORT_NOT_RELEASED' });
            await expect(exportModuleRecordsPage(owner, 'pm', 'items', null)).rejects.toMatchObject({ status: 409, details: expect.objectContaining({ standing: 'MODULE_EXPORT_NOT_RELEASED' }) });
            process.env.PM_WORKSPACE_EXPORT = '1';
            const { organizationId } = await prisma.tenant.findUniqueOrThrow({ where: { id: w.tenantId }, select: { organizationId: true } });
            await prisma.organizationModuleGrant.updateMany({ where: { organizationId: organizationId! }, data: { revokedAt: new Date() } });
            try {
                expect(await readModuleExportStatus(owner, 'pm')).toEqual({ module: 'PM', open: false, reason: 'MODULE_EXPORT_NOT_GRANTED' });
            } finally {
                await prisma.organizationModuleGrant.updateMany({ where: { organizationId: organizationId! }, data: { revokedAt: null } });
            }
        });
    });
});
