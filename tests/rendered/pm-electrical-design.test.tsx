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
 *   5. A reader has the panel and no way to change the drawing through it.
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

import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { axe } from 'jest-axe';
import { Box, type Editor, type TldrawProps } from 'tldraw';

import CanvasEditor from '@/components/pm/canvas/CanvasEditor';
import type { CanvasPageItems } from '@/lib/pm/canvas/work-items';

import { ARRAY_LAYOUT, CONDUCTOR, DOCUMENT, INVERTER, PAGE, PV_STRING, TERMINAL_END, TERMINAL_START } from '../fixtures/pm-canvas/records';
import { canvasDocumentOf, canvasRecordsOf, fakeCanvasProvider } from '../helpers/pm-canvas-document';
import { BASIS, INVERTER as INVERTER_VALUES, MODULE } from '../helpers/pm-electrical-drawing';
import { installFetch, renderTimeline } from '../helpers/pm-timeline-harness';

const ITEMS: CanvasPageItems = {
    affordances: { placeItems: false, createWorkItems: false, addDependencies: false, tidyUp: false, export: true },
    projectId: null,
    create: null,
    electrical: true,
};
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
async function mount(records: ReadonlyArray<{ id: string }> = [], over: Partial<React.ComponentProps<typeof CanvasEditor>> = {}) {
    mockMounted = null;
    const { calls } = installFetch({ 'GET /electrical-equipment': { body: { entries: [], limit: 2000 } }, 'POST /pages/cv-1/canvas/export': { status: 201, body: { filename: 'roof.csv' } } });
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
        await press("Show String voltage against the inverter's maximum on the canvas");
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
        expect(calls.filter((c) => c.method === 'POST').map((c) => c.body)).toEqual([{ format: 'csv', scope: 'billOfMaterials' }]);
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
