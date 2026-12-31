/**
 * What a canvas is for (Islestone module A34d; Islestone's
 * `tests/integration/electrical-canvas.test.ts`, sub-phase 4.6a, same licensor;
 * its owner decisions 401 and 411), against a real database, as `app_user`:
 *
 *   - The database: a canvas made without a kind is a whiteboard, a text page
 *     has none, and the kind never changes, for any writer.
 *   - The create: an electrical design only while the workspace's setting is on;
 *     a whiteboard whatever it says; the kind read back, and in the audit entry.
 *   - The store path and the version read keep what the canvas's own kind holds,
 *     also after the setting is turned off; a symbol's item is an item mention.
 *   - The page views (A34e) offer the kind to whoever may create a page, and an
 *     electrical design's tools to whoever reads it, while the setting is on.
 *   - The print view (A34g) hands out the drawing's stored records only then, and
 *     is recorded without a word of it.
 */
import type { PrismaClient } from '@prisma/client';
import * as Y from 'yjs';

import { CreatePageSchema } from '@/app-layer/schemas/pm/page.schemas';
import { storeCanvasContent } from '@/app-layer/usecases/pm/canvas-content-store';
import { setElectricalDesignSettings } from '@/app-layer/usecases/pm/electrical-design-settings';
import { createPage, getPage } from '@/app-layer/usecases/pm/page';
import { printPage } from '@/app-layer/usecases/pm/page-export';
import { authorizeServerWrite } from '@/app-layer/usecases/pm/page-collaboration';
import { createWorkItem } from '@/app-layer/usecases/pm/work-item';
import type { RequestContext } from '@/app-layer/types';
import type { CanvasPageKind } from '@/lib/pm/canvas/kind';
import { CANVAS_RECORDS_MAP } from '@/lib/pm/canvas/schema';
import { runInPmReadContext } from '@/lib/pm/db-context';
import { pagePageContext, pageTreePageContext } from '@/lib/pm/server/page-pages.server';

import { ELECTRICAL_RECORDS, INVERTER, NOTE, WORK_ITEM } from '../fixtures/pm-canvas/records';
import { prismaTestClient } from '../helpers/db';
import { makeChecklistWorld, type ChecklistWorld } from '../helpers/pm-checklist-world';
import { DB_AVAILABLE } from './db-helper';

let mockCtx: RequestContext;
jest.mock('@/app-layer/context', () => ({ ...jest.requireActual('@/app-layer/context'), getTenantCtx: async () => mockCtx }));

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const stateOf = (records: ReadonlyArray<{ id: string }>) => {
    const doc = new Y.Doc();
    doc.transact(() => {
        for (const r of records) doc.getMap<unknown>(CANVAS_RECORDS_MAP).set(r.id, r);
    });
    return Y.encodeStateAsUpdate(doc);
};

describeFn("a canvas's kind (PM)", () => {
    let w: ChecklistWorld;
    beforeAll(async () => {
        w = await makeChecklistWorld(prisma, 'ckind');
    });
    afterAll(() => w.end());
    afterEach(() => prisma.tenantElectricalDesignSettings.deleteMany({ where: { tenantId: { in: [w.a, w.b] } } }));

    const make = (title: string, canvasKind?: CanvasPageKind) => createPage(w.member(), { projectId: null, title, kind: 'CANVAS', canvasKind });
    const turn = (enabled: boolean) => setElectricalDesignSettings(w.owner(), { enabled });
    const storedIds = async (pageId: string) => {
        const row = await runInPmReadContext(w.member(), (db) => db.pageContent.findFirstOrThrow({ where: { pageId }, select: { contentJson: true } }));
        return (JSON.parse(row.contentJson!) as { records: Array<{ id: string }> }).records.map((r) => r.id);
    };

    it('is a whiteboard when nothing names one, none on a text page, and never changes, for any writer', async () => {
        const text = await createPage(w.member(), { projectId: null, title: 'Notes' });
        const board = await make('Board');
        expect([text.canvasKind, board.canvasKind]).toEqual([null, 'WHITEBOARD']);

        // The previous image creates a canvas without the column.
        const { id: _id, canvasKind: _kind, ...row } = await prisma.page.findUniqueOrThrow({ where: { id: board.id } });
        const old = await prisma.page.create({ data: { ...row, title: 'From the previous image' } });
        expect(old.canvasKind).toBe('WHITEBOARD');

        await expect(prisma.page.create({ data: { ...row, kind: 'TEXT', canvasKind: 'WHITEBOARD' } })).rejects.toThrow(/Page_canvas_kind_on_canvas/);
        await expect(prisma.page.update({ where: { id: board.id }, data: { canvasKind: 'ELECTRICAL_DESIGN' } })).rejects.toThrow(/PAGE_CANVAS_KIND_IMMUTABLE/);
        await expect(prisma.$executeRaw`UPDATE "pm"."Page" SET "canvasKind" = NULL WHERE "id" = ${board.id}`).rejects.toThrow(/PAGE_CANVAS_KIND_IMMUTABLE/);
        expect((await prisma.page.update({ where: { id: board.id }, data: { title: 'Board still' } })).canvasKind).toBe('WHITEBOARD');
    });

    it('is an electrical design only while the setting is on, and a whiteboard whatever it says', async () => {
        const count = () => prisma.page.count({ where: { tenantId: w.a, canvasKind: 'ELECTRICAL_DESIGN' } });
        const before = await count();
        await expect(make('Roof', 'ELECTRICAL_DESIGN')).rejects.toMatchObject({ status: 409, details: { reason: 'ELECTRICAL_DESIGN_OFF' } });
        expect(await count()).toBe(before);
        expect((await make('Workshop', 'WHITEBOARD')).canvasKind).toBe('WHITEBOARD');

        await turn(true);
        const roof = await make('Roof', 'ELECTRICAL_DESIGN');
        expect(roof.canvasKind).toBe('ELECTRICAL_DESIGN');
        const audit = await prisma.auditLog.findFirstOrThrow({ where: { tenantId: w.a, action: 'PAGE_CREATED', entityId: roof.id } });
        expect(audit.metadataJson).toMatchObject({ kind: 'CANVAS', canvasKind: 'ELECTRICAL_DESIGN' });

        // Turned off, the drawing opens and is edited as before; only a new one is refused.
        await turn(false);
        expect((await getPage(w.viewer(), roof.id)).page.canvasKind).toBe('ELECTRICAL_DESIGN');
        expect(await authorizeServerWrite({ tenantId: w.a, userId: w.users.max!, pageId: roof.id })).toMatchObject({ kind: 'CANVAS', canvasKind: 'electricalDesign' });
        await expect(make('Yard', 'ELECTRICAL_DESIGN')).rejects.toMatchObject({ details: { reason: 'ELECTRICAL_DESIGN_OFF' } });
    });

    it('is asked for a canvas alone', () => {
        const parse = (over: Record<string, unknown>) => CreatePageSchema.safeParse({ projectId: null, title: 'x', ...over }).success;
        expect([parse({ kind: 'CANVAS', canvasKind: 'ELECTRICAL_DESIGN' }), parse({ kind: 'CANVAS' }), parse({})]).toEqual([true, true, true]);
        expect([parse({ canvasKind: 'WHITEBOARD' }), parse({ kind: 'TEXT', canvasKind: 'WHITEBOARD' }), parse({ kind: 'CANVAS', canvasKind: 'electricalDesign' })]).toEqual([false, false, false]);
    });

    it('is offered by the page views only while the setting is on, its tools beside an electrical design alone', async () => {
        await turn(true);
        const drawing = await make('Array B', 'ELECTRICAL_DESIGN');
        const board = await make('Board B');
        const text = await createPage(w.member(), { projectId: null, title: 'Notes B' });
        const offered = async (ctx: RequestContext) => {
            mockCtx = ctx;
            const tools = async (id: string) => (await pagePageContext(w.a, id, 'Workspace')).canvas?.electrical;
            return [(await pageTreePageContext(w.a, null, 'Workspace')).electricalDesign, await tools(drawing.id), await tools(board.id), await tools(text.id)];
        };
        expect(await offered(w.member())).toEqual([true, true, false, undefined]);
        // A reader is offered no new canvas, and reads the drawing's checks and tables.
        expect(await offered(w.viewer())).toEqual([false, true, false, undefined]);
        await turn(false);
        expect(await offered(w.member())).toEqual([false, false, false, undefined]);
    });

    it("is printed as its drawing while the setting is on, else as its words, and recorded without them", async () => {
        await turn(true);
        const drawing = await make('Array C', 'ELECTRICAL_DESIGN');
        const board = await make('Board C');
        const printed = async (id: string) => (await printPage(w.viewer(), id)).electrical?.records.map((r) => r.id).sort() ?? null;
        expect(await printed(drawing.id)).toEqual([]);
        for (const { id } of [drawing, board]) await storeCanvasContent({ tenantId: w.a, pageId: id, state: stateOf(ELECTRICAL_RECORDS), auditFor: [] });
        expect(await printed(drawing.id)).toEqual(ELECTRICAL_RECORDS.map((r) => r.id).sort());
        expect(await printed(board.id)).toBeNull();
        await turn(false);
        const off = await printPage(w.viewer(), drawing.id);
        expect([off.electrical, JSON.stringify(off.content).includes(String(INVERTER.props.designation))]).toEqual([null, true]);

        const recorded = await prisma.auditLog.findMany({ where: { tenantId: w.a, action: 'PAGE_EXPORTED', entityId: drawing.id } });
        expect(recorded.map((e) => (e.metadataJson as { format?: string }).format)).toEqual(['print', 'print', 'print']);
        expect(JSON.stringify(recorded)).not.toContain(String(INVERTER.props.designation));
        await expect(printPage(w.outsider(), drawing.id)).rejects.toMatchObject({ status: 404 });
    });

    it("decides what the store path keeps, also once the setting is off; a symbol's item is an item mention", async () => {
        await turn(true);
        const drawing = await make('Array A', 'ELECTRICAL_DESIGN');
        const board = await make('Array A, sketched');
        await turn(false);
        const item = await createWorkItem(w.member(), { projectId: w.projectId, typeId: w.typeId, title: 'Mount the inverter' });
        const records = [...ELECTRICAL_RECORDS.filter((r) => r.id !== INVERTER.id && r.id !== WORK_ITEM.id), { ...INVERTER, props: { ...INVERTER.props, workItemId: item.id } }, NOTE];
        const store = (pageId: string) => storeCanvasContent({ tenantId: w.a, pageId, state: stateOf(records), auditFor: [] });

        expect((await store(drawing.id)).drops.kind).toBe(1);
        const kept = await storedIds(drawing.id);
        expect(kept).toEqual(records.filter((r) => r.id !== NOTE.id).map((r) => r.id).sort());
        expect((await prisma.pageItemMention.findMany({ where: { pageId: drawing.id }, select: { workItemId: true } })).map((m) => m.workItemId)).toEqual([item.id]);

        expect((await store(board.id)).drops.kind).toBeGreaterThan(1);
        const sketched = await storedIds(board.id);
        expect(sketched).toContain(NOTE.id);
        expect(sketched.filter((id) => id === INVERTER.id || id.startsWith('binding:'))).toEqual([]);
        expect(await prisma.pageItemMention.count({ where: { pageId: board.id } })).toBe(0);
    });
});
