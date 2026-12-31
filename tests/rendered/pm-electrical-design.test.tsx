/**
 * An electrical design's tools beside its canvas, on a real tldraw (Islestone
 * module A34e; Islestone's sub-phases 4.6a to 4.6h, same licensor; its owner
 * decisions 403, 404, 407, 408 and 411 to 414):
 *
 *   1. The panel stands beside an electrical design only where the server
 *      offers it; a symbol pressed is placed at the middle of the view, turned a
 *      quarter about its middle and given a value, each one step to undo and kept
 *      by the document.
 *   2. The checks and tables follow the drawing: a string too long for its
 *      inverter is a warning in the panel and on the canvas, and "Show" selects
 *      its shapes.
 *   3. The design basis, line style and scale are the drawing's; the scale
 *      set from a measured line redraws its array layouts.
 *   4. The starter is drawn once, on the empty canvas whose address asks for it,
 *      as one step to undo, and leaves the address.
 *   5. A symbol is linked to a work item the person picks, which the canvas's
 *      cap counts, and its key stands under it; items made from symbols are
 *      linked to them and a bill of materials line's gets a shape of its own, in
 *      one step to undo (A34f; decision 409).
 *   6. An image, chosen, dropped or pasted, is an underlay (A34i; decision 414):
 *      the canvas's own file, under everything and locked, one step to undo;
 *      they are unlocked and locked together, and taken only where the tools are
 *      offered.
 *   7. A string and an array layout take their module from the equipment library
 *      (decisions 413 and 579, #6913): the entry's values and its id, copied in one
 *      step to undo and copied again when asked.
 *   8. A reader has the panel and no way to change the drawing through it.
 */
import { installTldrawJsdomShims } from '../helpers/tldraw-jsdom';

installTldrawJsdomShims();

jest.mock('next-intl', () => jest.requireActual('../helpers/pm-intl-mock').pmIntlMock());
const mockReplace = jest.fn();
let mockSearch = '';
jest.mock('next/navigation', () => {
    const router = { push: jest.fn(), replace: (...a: unknown[]) => mockReplace(...a), prefetch: jest.fn(), refresh: jest.fn() };
    return {
        useRouter: () => router,
        usePathname: () => '/t/acme/pm/pages/cv-1',
        useSearchParams: () => new URLSearchParams(mockSearch),
        useParams: () => ({ tenantSlug: 'acme' }),
    };
});
jest.mock('@/lib/tenant-context-provider', () => ({
    ...jest.requireActual('@/lib/tenant-context-provider'),
    useTenantApiUrl: () => (p: string) => `/api/t/acme${p}`,
    useTenantHref: () => (p: string) => `/t/acme${p}`,
    useTenantContext: () => ({ tenantSlug: 'acme', userId: 'u-ana' }),
}));
const mockUpload = jest.fn<Promise<string>, [unknown, string, File]>();
jest.mock('@/components/pm/work-items/data/use-uploads', () => ({
    ...jest.requireActual('@/components/pm/work-items/data/use-uploads'),
    uploadPageImage: (...args: [unknown, string, File]) => mockUpload(...args),
}));
jest.mock('@/components/pm/pages/attachments/use-page-attachments', () => ({
    ...jest.requireActual('@/components/pm/pages/attachments/use-page-attachments'),
    waitForPageImage: async () => ({ state: 'ready', image: { imageWidth: 1600, imageHeight: 800 } }),
}));
let mockMounted: Editor | null = null;
jest.mock('tldraw', () => {
    const actual = jest.requireActual('tldraw') as typeof import('tldraw');
    const { Tldraw: Actual } = actual;
    return {
        ...actual,
        Tldraw: ({ onMount, ...props }: TldrawProps) => (
            <Actual
                {...props}
                onMount={(editor) => {
                    mockMounted = editor;
                    return onMount?.(editor);
                }}
            />
        ),
    };
});

import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { axe } from 'jest-axe';
import { Box, type Editor, getDefaultColorTheme, type TldrawProps } from 'tldraw';

import CanvasEditor from '@/components/pm/canvas/CanvasEditor';
import type { CanvasPageItems } from '@/lib/pm/canvas/work-items';
import { CORE_PITCH } from '@/lib/pm/electrical/multi-line';

import { ARRAY_LAYOUT, CONDUCTOR, DOCUMENT, IMAGE, IMAGE_ASSET, INVERTER, PAGE, PV_STRING, TERMINAL_END, TERMINAL_START, TITLE_BLOCK } from '../fixtures/pm-canvas/records';
import { canvasDocumentOf, canvasRecordsOf, fakeCanvasProvider } from '../helpers/pm-canvas-document';
import { BASIS, INVERTER as INVERTER_VALUES, MODULE } from '../helpers/pm-electrical-drawing';
import { CONFIG, installFetch, PROJECT, renderTimeline, row, type Reply } from '../helpers/pm-timeline-harness';

const ITEMS: CanvasPageItems = {
    affordances: { placeItems: false, createWorkItems: false, addDependencies: false, tidyUp: false, export: true },
    projectId: null,
    create: null,
    electrical: true,
};
const MAKES: CanvasPageItems = {
    ...ITEMS,
    affordances: { ...ITEMS.affordances, placeItems: true, createWorkItems: true },
    projectId: PROJECT,
    create: { config: CONFIG, affordances: { create: true, edit: true, assign: true, comment: true, delete: true, manageCustomFields: false } },
};
const ref = (n: number) => ({ id: `wi-${n}`, access: 'read', key: `WEB-${n}`, title: `Item ${n}`, stateName: 'Todo', stateCategory: 'UNSTARTED', assigneeId: null, dueDate: null, review: null });
/** A string of 15 modules on an inverter that takes fewer, joined. */
const WARNED = [
    { ...DOCUMENT, meta: { designBasis: BASIS } },
    { ...PV_STRING, props: { ...PV_STRING.props, ...MODULE, modulesInSeries: 15 } },
    { ...INVERTER, props: { ...INVERTER.props, ...INVERTER_VALUES } },
    CONDUCTOR,
    TERMINAL_START,
    TERMINAL_END,
];

type Stored = { id: string; type?: string; x?: number; rotation?: number; props?: Record<string, unknown>; meta?: Record<string, unknown> };
async function mount(records: readonly Stored[] = [], over: Partial<React.ComponentProps<typeof CanvasEditor>> = {}, routes: Record<string, Reply> = {}) {
    mockMounted = null;
    const { calls } = installFetch({ 'GET /electrical-equipment': { body: { entries: [], limit: 2000 } }, 'GET /work-items/refs': { body: { refs: [1, 2, 3].map(ref) } }, 'GET /pages/cv-1/canvas/export': { body: { filename: 'roof.csv' } }, ...routes });
    const doc = canvasDocumentOf([...(records.some((r) => r.id === DOCUMENT.id) ? [] : [DOCUMENT]), PAGE, ...records]);
    const view = renderTimeline(
        <div style={{ width: 1200, height: 800 }}>
            <CanvasEditor pageId="cv-1" kind="electricalDesign" theme="light" doc={doc} provider={fakeCanvasProvider().provider} userId="u-ana" editable variant="editor" items={ITEMS} onStatus={() => undefined} {...over} />
        </div>,
    );
    const editor = await waitFor(() => {
        if (!mockMounted) throw new Error('not mounted yet');
        return mockMounted;
    });
    await act(async () => void editor.updateViewportScreenBounds(new Box(0, 0, 1200, 800)));
    const stored = () => canvasRecordsOf(doc) as unknown as Stored[];
    return {
        ...view,
        editor,
        calls,
        stored,
        shapes: () => stored().filter((r) => r.id.startsWith('shape:')),
        one: (id: string) => stored().find((r) => r.id === id)!,
        select: (...ids: string[]) => act(async () => void editor.select(...(ids as never[]))),
        undo: () => act(async () => void editor.undo()),
    };
}
const panel = () => screen.findByTestId('electrical-panel', undefined, { timeout: 5000 });
const press = (name: string | RegExp) => act(async () => void fireEvent.click(screen.getByRole('button', { name })));
const type = (label: string, value: string) =>
    act(async () => {
        const field = screen.getByLabelText(label);
        fireEvent.change(field, { target: { value } });
        fireEvent.blur(field);
    });
beforeEach(() => {
    mockSearch = '';
    mockReplace.mockClear();
});

describe("an electrical design's panel", () => {
    it('is beside an electrical design the server offers it for, and no other canvas', async () => {
        const { container, unmount } = await mount([INVERTER]);
        expect(await panel()).toBeInTheDocument();
        expect(await axe(container.querySelector('[data-testid="electrical-panel"]')!)).toHaveNoViolations();
        unmount();
        const off = await mount([INVERTER], { items: { ...ITEMS, electrical: false } });
        expect(off.editor.getShape(INVERTER.id as never)).toBeDefined();
        expect(screen.queryByTestId('electrical-panel')).toBeNull();
    });

    it('places a symbol at the middle of the view, turns it and keeps its values, each one step to undo', async () => {
        const { editor, shapes, undo } = await mount();
        await panel();
        // jsdom lays nothing out: the panel's mount measured the view as empty.
        await act(async () => void editor.updateViewportScreenBounds(new Box(0, 0, 1200, 800)));
        const view = editor.getViewportPageBounds().center;
        await press('Inverter');
        const [placed] = shapes();
        expect(placed).toMatchObject({ type: 'islestone-electrical', props: { symbol: 'inverter' } });
        const middle = editor.getShapePageBounds(placed!.id as never)!.center;
        expect(middle.dist(view)).toBeLessThan(1);
        expect(editor.getOnlySelectedShapeId()).toBe(placed!.id);

        await press('Turn a quarter');
        expect(shapes()[0]!.rotation).toBeCloseTo(Math.PI / 2);
        expect(editor.getShapePageBounds(placed!.id as never)!.center.dist(middle)).toBeLessThan(0.01);
        await type('Rated AC power (kW)', '5,5');
        expect(shapes()[0]!.props).toMatchObject({ ratedAcPowerKw: 5.5 });
        await type('Rated AC power (kW)', '');
        expect(shapes()[0]!.props).not.toHaveProperty('ratedAcPowerKw');

        await undo();
        expect(shapes()[0]!.props).toMatchObject({ ratedAcPowerKw: 5.5 });
        await undo();
        await undo();
        await undo();
        expect(shapes()).toEqual([]);
    });

    it('turns the conductor tool on and off, and has one title block', async () => {
        const { editor, shapes, select } = await mount();
        await panel();
        await press('Conductor');
        expect(screen.getByRole('button', { name: 'Conductor' })).toHaveAttribute('aria-pressed', 'true');
        await press('Conductor');
        expect(editor.getCurrentToolId()).toBe('select');
        await press('Title block');
        await select();
        await press('Title block');
        expect(shapes().map((s) => s.type)).toEqual(['islestone-title-block']);
        expect(editor.getOnlySelectedShapeId()).toBe(shapes()[0]!.id);
    });

    it('warns of a string too long for its inverter, in the panel and on the canvas, and shows its shapes', async () => {
        const { editor, container } = await mount(WARNED);
        await panel();
        expect(Number((await screen.findByTestId('electrical-checks-badge')).textContent)).toBeGreaterThan(0);
        await waitFor(() => expect(container.querySelector(`[data-testid="electrical-marker"]`)).not.toBeNull());
        await act(async () => void fireEvent.click(screen.getByRole('radio', { name: /Checks/ })));
        await press("Show on the canvas: String voltage against the inverter's maximum");
        expect([...editor.getSelectedShapeIds()].sort()).toEqual([INVERTER.id, PV_STRING.id].sort());
    });

    it("keeps the design basis on the drawing's own record, and records a table before its file is made", async () => {
        const clicked = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
        const { one, calls } = await mount(WARNED);
        await panel();
        await act(async () => void fireEvent.click(screen.getByRole('radio', { name: /Checks/ })));
        await type('Lowest design temperature (°C)', '-20');
        expect(one(DOCUMENT.id).meta).toMatchObject({ designBasis: { ...BASIS, minDesignTempC: -20 } });
        await act(async () => void fireEvent.click(screen.getByRole('radio', { name: 'Tables' })));
        await act(async () => void fireEvent.click(within(screen.getByRole('region', { name: 'Bill of materials' })).getByRole('button', { name: 'Download CSV' })));
        await waitFor(() => expect(clicked).toHaveBeenCalled());
        expect(calls.filter((c) => c.path.endsWith('/canvas/export')).map((c) => Object.fromEntries(c.search))).toEqual([{ format: 'csv', scope: 'billOfMaterials' }]);
        expect(calls.filter((c) => c.method !== 'GET')).toEqual([]);
        clicked.mockRestore();
    });

    it('changes the line style while no conductor is drawn', async () => {
        const { one, unmount } = await mount([PV_STRING, INVERTER]);
        await panel();
        await act(async () => void fireEvent.click(await screen.findByRole('radio', { name: 'Multi-line' })));
        expect(one(DOCUMENT.id).meta).toMatchObject({ lineStyle: 'multiLine' });
        unmount();
        await mount([PV_STRING, INVERTER, CONDUCTOR, TERMINAL_START, TERMINAL_END]);
        expect(await screen.findByText("Remove the drawing's conductors to change its line style.")).toBeInTheDocument();
    });

    it('takes the core under a click, and not the one beside it that was drawn later', async () => {
        const cores = ['left', 'right'].map((id, i) => ({ ...CONDUCTOR, id: `shape:${id}`, index: `a${i + 5}`, x: 400 + i * CORE_PITCH, y: 100, props: { ...CONDUCTOR.props, start: { x: 0, y: 0 }, end: { x: 0, y: 200 } } }));
        const { editor } = await mount(cores);
        const click = (x: number) => editor.getShapeAtPoint({ x, y: 200 }, { hitInside: true, margin: editor.options.hitTestMargin / editor.getZoomLevel() })?.id;
        expect(editor.getZoomLevel()).toBe(1);
        expect([click(400), click(400 + CORE_PITCH), click(400 - CORE_PITCH / 2)]).toEqual(['shape:left', 'shape:right', 'shape:left']);
    });

    it.each([true, false])('writes its colours and letters out in an exported picture (dark: %s), which has no page around it', async (isDarkMode) => {
        const { editor } = await mount([PV_STRING, INVERTER, CONDUCTOR, TERMINAL_START, TERMINAL_END, ARRAY_LAYOUT, TITLE_BLOCK]);
        const theme = getDefaultColorTheme({ isDarkMode });
        const drawn = editor.getCurrentPageShapes().map((shape) => {
            const { container } = render(<svg>{editor.getShapeUtil(shape).toSvg!(shape, { isDarkMode } as never) as React.ReactElement}</svg>);
            return { html: container.innerHTML, ink: getComputedStyle(container.querySelector('g')!).color, letters: container.querySelector('g')!.style.fontFamily };
        });
        const ink = Object.assign(document.createElement('i').style, { color: theme.text }).color;
        expect(drawn.map(({ ink: i, letters }) => [i, letters])).toEqual(Array(5).fill([ink, 'sans-serif']));
        expect(drawn.map(({ html }) => html).join('')).not.toContain('var(');
        expect(drawn.map(({ html }) => html).join('')).toContain(`fill="${theme.background}"`);
    });

    it('sets the scale from a measured line and draws the array layouts again at it', async () => {
        const { editor, one, shapes } = await mount([PV_STRING, { ...ARRAY_LAYOUT, props: { ...ARRAY_LAYOUT.props, moduleWidthMm: 1000, moduleHeightMm: 2000 } }]);
        await panel();
        const before = (one(ARRAY_LAYOUT.id).props as { w: number }).w;
        await act(async () => void fireEvent.click(screen.getByTestId('electrical-measure-tool')));
        await act(async () => {
            const at = (x: number, y: number, name: 'pointer_down' | 'pointer_move' | 'pointer_up') =>
                editor.dispatch({ type: 'pointer', target: 'canvas', name, point: { x, y, z: 0.5 }, pointerId: 1, button: 0, isPen: false, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, accelKey: false } as never);
            at(100, 100, 'pointer_down');
            at(300, 100, 'pointer_move');
            editor.emit('tick', 16);
            at(500, 100, 'pointer_move');
            editor.emit('tick', 16);
            at(500, 100, 'pointer_up');
        });
        await type('Its real length (m)', '4');
        await act(async () => void fireEvent.click(screen.getByTestId('electrical-apply-scale')));
        expect(one(DOCUMENT.id).meta).toMatchObject({ scale: { unitsPerMetre: 100 } });
        expect((one(ARRAY_LAYOUT.id).props as { w: number }).w).not.toBe(before);
        expect(shapes()).toHaveLength(2);
    });

    describe('the equipment library', () => {
        const entry = (n: number, values: object, over: object = {}) => ({ id: `cmmodule${n}`, kind: 'pv-module', manufacturer: 'Example', model: `M${n}00`, version: 1, updatedAt: '2026-12-01T00:00:00.000Z', remark: null, values, ...over });
        const [first, second] = [entry(1, { pmaxWp: 400, moduleWidthMm: 1100 }, { model: 'M400' }), entry(2, { pmaxWp: 500, moduleWidthMm: 1000, moduleHeightMm: 2000 })];
        const LIBRARY = {
            'GET /electrical-equipment': { body: { entries: [first, second], limit: 2000 } },
            'GET /electrical-equipment/cmmodule1': { body: first },
            'GET /electrical-equipment/cmmodule2': { body: second },
        };
        const SCALED = { ...DOCUMENT, meta: { scale: { unitsPerMetre: 50 } } };
        const pick = async (name: string) => {
            await act(async () => void fireEvent.click(screen.getByRole('combobox', { name: /from the library/i })));
            await act(async () => void fireEvent.click(await screen.findByRole('option', { name })));
        };

        it("gives an array layout its module's names and size, drawn at it, in one step to undo (#6913)", async () => {
            const { calls, one, undo, select } = await mount([SCALED, PV_STRING, ARRAY_LAYOUT], {}, LIBRARY);
            await panel();
            await select(ARRAY_LAYOUT.id);
            await pick('Example M200');
            // The module's other values are no layout's; the gaps, the facing and the strings stay.
            const copied = { ...ARRAY_LAYOUT.props, manufacturer: 'Example', model: 'M200', moduleWidthMm: 1000, moduleHeightMm: 2000, equipmentId: 'cmmodule2', w: 152, h: 201 };
            await waitFor(() => expect(one(ARRAY_LAYOUT.id).props).toEqual(copied));
            expect(calls.filter((c) => c.path === '/electrical-equipment').map((c) => c.search.get('kind'))).toEqual(['pv-module']);
            await undo();
            expect(one(ARRAY_LAYOUT.id).props).toEqual(ARRAY_LAYOUT.props);
        });

        it('copies the entry again when asked, and a value the entry lost leaves the layout', async () => {
            const { one, select } = await mount([SCALED, PV_STRING, ARRAY_LAYOUT], {}, LIBRARY);
            await panel();
            await select(ARRAY_LAYOUT.id);
            expect(await screen.findByText('1 value differs from the library entry.')).toBeInTheDocument();
            await press('Update from library');
            await waitFor(() => expect(one(ARRAY_LAYOUT.id).props).not.toHaveProperty('moduleHeightMm'));
            expect(one(ARRAY_LAYOUT.id).props).toMatchObject({ model: 'M400', moduleWidthMm: 1100, equipmentId: 'cmmodule1', tiltDeg: 30 });
            await waitFor(() => expect(screen.queryByTestId('electrical-equipment-differs')).toBeNull());
        });

        it('gives a string its values, and names the entry of each shape by its own, whatever was picked last', async () => {
            const { one, select } = await mount([PV_STRING, ARRAY_LAYOUT], {}, LIBRARY);
            await panel();
            await select(PV_STRING.id);
            await pick('Example M400');
            await waitFor(() => expect(one(PV_STRING.id).props).toEqual({ symbol: 'pv-string', designation: 'PV1', modulesInSeries: 12, manufacturer: 'Example', model: 'M400', pmaxWp: 400, equipmentId: 'cmmodule1' }));
            await select(ARRAY_LAYOUT.id);
            await pick('Example M200');
            expect(await screen.findByText('Values copied from Example M200.')).toBeInTheDocument();
            await select(PV_STRING.id);
            expect(await screen.findByText(/^Values copied from/)).toHaveTextContent('Values copied from Example M400.');
        });
    });

    describe('the underlay (A34i)', () => {
        const png = (name: string) => new File(['x'], name, { type: 'image/png' });
        const under = (stored: Stored[]) => (stored.filter((r) => r.type === 'image' && r.id.startsWith('shape:')) as Array<Stored & { isLocked: boolean; index: string }>);
        beforeEach(() => mockUpload.mockReset().mockResolvedValue('att_roof'));

        it('is an image chosen or dropped: the canvas\'s own file, under everything and locked, one step to undo', async () => {
            const { editor, shapes, stored, undo } = await mount([INVERTER], { takesImages: true });
            await panel();
            expect(screen.queryByTestId('tools.asset')).toBeNull();
            await press('Plan');
            fireEvent.change(screen.getByTestId('electrical-underlay-input'), { target: { files: [png('roof.png')] } });
            await waitFor(() => expect(under(stored())).toHaveLength(1));
            expect(mockUpload.mock.calls.map(([, pageId, file]) => [pageId, file.name])).toEqual([['cv-1', 'roof.png']]);
            const [placed] = under(stored());
            expect(placed).toMatchObject({ isLocked: true, props: { w: 800, h: 400 } });
            expect(editor.getCurrentPageShapesSorted().map((s) => s.type)).toEqual(['image', INVERTER.type]);
            expect(editor.getSelectedShapeIds()).toEqual([]);
            expect(stored().find((r) => r.id.startsWith('asset:'))!.props).toMatchObject({ name: '', src: 'islestone-file:att_roof' });
            await undo();
            expect(shapes().map((r) => r.id)).toEqual([INVERTER.id]);

            await act(async () => void (await editor.putExternalContent({ type: 'files', files: [png('plan.png')], point: { x: 100, y: 100 } })));
            await waitFor(() => expect(under(stored())).toMatchObject([{ isLocked: true, x: -300 }]));
        });

        it('is unlocked and locked with every other of the drawing, one step to undo', async () => {
            const { stored, undo } = await mount([IMAGE_ASSET, { ...IMAGE, isLocked: true }, { ...IMAGE, id: 'shape:image2', index: 'aZ' }, INVERTER] as Stored[], { takesImages: true });
            await panel();
            await press('Lock 2 underlays');
            expect(under(stored()).map((r) => r.isLocked)).toEqual([true, true]);
            await press('Unlock 2 underlays');
            expect(under(stored()).map((r) => r.isLocked)).toEqual([false, false]);
            await undo();
            expect(under(stored()).map((r) => r.isLocked)).toEqual([true, true]);
        });

        it('is taken only where the tools are offered', async () => {
            const { editor } = await mount([INVERTER], { takesImages: true, items: { ...ITEMS, electrical: false } });
            await act(async () => void (await editor.putExternalContent({ type: 'files', files: [png('roof.png')], point: { x: 0, y: 0 } })));
            expect(mockUpload).not.toHaveBeenCalled();
        });
    });

    it('draws the starter once, on the empty canvas whose address asks for it, as one step to undo', async () => {
        mockSearch = 'starter=solar-sld';
        const { shapes, undo, unmount } = await mount();
        await panel();
        await waitFor(() => expect(shapes().length).toBeGreaterThan(5));
        expect(mockReplace).toHaveBeenCalledWith('/t/acme/pm/pages/cv-1', { scroll: false });
        await undo();
        expect(shapes()).toEqual([]);
        unmount();
        // A canvas with a shape on it is left as it is.
        const drawn = await mount([INVERTER]);
        await panel();
        await waitFor(() => expect(mockReplace).toHaveBeenCalledTimes(2));
        expect(drawn.shapes()).toHaveLength(1);
    });

    it('links a symbol to the item the person picks, shows its key under it, and takes the link off', async () => {
        const { one, undo, select, container } = await mount([PV_STRING], { items: MAKES }, { 'GET /work-items': { body: { items: [row(1)], nextCursor: null } } });
        await panel();
        await select(PV_STRING.id);
        await press('Link…');
        const dialog = within(await screen.findByRole('dialog', { name: 'Link to a work item' }));
        expect(dialog.getByRole('button', { name: 'Link' })).toBeDisabled();
        await act(async () => void fireEvent.click(dialog.getByRole('combobox')));
        await act(async () => void fireEvent.click(await screen.findByRole('option', { name: /WEB-1/ })));
        await act(async () => void fireEvent.click(dialog.getByRole('button', { name: 'Link' })));
        expect(one(PV_STRING.id).props).toMatchObject({ workItemId: 'wi-1' });
        await waitFor(() => expect(container.querySelector('[data-linked-item="WEB-1"]')).not.toBeNull());
        await press('Unlink');
        expect(one(PV_STRING.id).props).not.toHaveProperty('workItemId');
        await undo();
        expect(one(PV_STRING.id).props).toMatchObject({ workItemId: 'wi-1' });
    });

    it("links the items made from symbols to them, and gives a bill of materials line's a shape, each in one step to undo", async () => {
        const created: Reply = ({ body }) => ({ status: 201, body: { items: (body as { items: object[] }).items.map((i, n) => ({ ...i, workItemId: `wi-${n + 2}`, key: `WEB-${n + 2}` })) } });
        const unlinked = { ...INVERTER, props: { ...INVERTER.props, workItemId: undefined } };
        const { calls, one, undo, select, shapes } = await mount([PV_STRING, unlinked], { items: MAKES }, { 'POST /pages/cv-1/canvas/work-items': created });
        const posted = () => calls.filter((c) => c.method === 'POST').map((c) => (c.body as { items: object[] }).items);
        await panel();
        await select(PV_STRING.id, INVERTER.id);
        await press('Create work items (2)');
        const dialog = within(await screen.findByRole('dialog'));
        expect(dialog.getAllByRole('textbox').map((r) => (r as HTMLInputElement).value)).toEqual(['Install PV1 PV string (Example)', 'Install INV1 Inverter']);
        await act(async () => void fireEvent.click(dialog.getByRole('button', { name: 'Create 2 work items' })));
        await waitFor(() => expect(one(PV_STRING.id).props).toMatchObject({ workItemId: 'wi-2' }));
        expect(one(INVERTER.id).props).toMatchObject({ workItemId: 'wi-3' });
        expect(shapes()).toHaveLength(2);
        // Linked, they make no more items.
        expect(screen.getByRole('button', { name: 'Create work items' })).toBeDisabled();
        await undo();
        expect([PV_STRING.id, INVERTER.id].map((id) => one(id).props!.workItemId)).toEqual([undefined, undefined]);

        await act(async () => void fireEvent.click(screen.getByRole('radio', { name: 'Tables' })));
        const bill = within(screen.getByRole('region', { name: 'Bill of materials' }));
        fireEvent.click(bill.getAllByRole('checkbox')[0]!);
        await act(async () => void fireEvent.click(within(screen.getByTestId('electrical-tables')).getByRole('button', { name: 'Create work items (1)' })));
        await act(async () => void fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Create 1 work item' })));
        await waitFor(() => expect(shapes()).toHaveLength(3));
        expect(posted().at(-1)).toEqual([{ line: expect.any(String), title: expect.stringMatching(/^Supply /) }]);
        expect(shapes().find((s) => s.type === 'workItem')!.props).toMatchObject({ workItemId: 'wi-2' });
        await undo();
        expect(shapes()).toHaveLength(2);
    });

    it('is read-only for a reader, whom the starter does not draw for', async () => {
        mockSearch = 'starter=solar-sld';
        const { shapes, select, unmount } = await mount([INVERTER], { editable: false });
        await panel();
        expect(screen.queryByTestId('electrical-palette')).toBeNull();
        await select(INVERTER.id);
        expect(await screen.findByLabelText('Rated AC power (kW)')).toBeDisabled();
        expect(shapes()).toHaveLength(1);
        unmount();
        const empty = await mount([], { editable: false });
        await panel();
        expect(empty.shapes()).toEqual([]);
        expect(mockReplace).not.toHaveBeenCalled();
    });
});
