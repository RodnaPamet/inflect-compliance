/**
 * "Tidy up" and "Export" on a PM canvas, on a real tldraw (Islestone module
 * A30c; Islestone's `canvas-tools.test.tsx`, sub-phase 4.2d, same licensor; its
 * owner decisions 381 and 384):
 *
 *   1. "Tidy up" moves the selection of two or more, else the whole canvas, in
 *      one step of the undo history, and says when nothing moved.
 *   2. "Export" is recorded before a file is made; what could not be recorded
 *      gives none, and an empty canvas says so without asking.
 *   3. No other way out: tldraw's own exports, its copies as an image and its
 *      print are in none of its menus and on no shortcut.
 *   4. Each menu opens and is chosen from by keyboard; a reader may export and
 *      not tidy; axe finds nothing.
 */
import { installTldrawJsdomShims } from '../helpers/tldraw-jsdom';

installTldrawJsdomShims();

jest.mock('next-intl', () => jest.requireActual('../helpers/pm-intl-mock').pmIntlMock());
jest.mock('next/navigation', () => ({
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), prefetch: jest.fn(), refresh: jest.fn() }),
    usePathname: () => '/t/acme/pm/pages/cv-1',
    useSearchParams: () => new URLSearchParams(),
    useParams: () => ({ tenantSlug: 'acme' }),
}));
jest.mock('@/lib/tenant-context-provider', () => ({
    ...jest.requireActual('@/lib/tenant-context-provider'),
    useTenantApiUrl: () => (p: string) => `/api/t/acme${p}`,
    useTenantHref: () => (p: string) => `/t/acme${p}`,
    useTenantContext: () => ({ tenantSlug: 'acme', userId: 'u-ana' }),
}));
jest.mock('@/lib/processes/canvas-export-shared', () => ({
    ...jest.requireActual('@/lib/processes/canvas-export-shared'),
    downloadDataUrl: jest.fn(),
}));
let mockMounted: Editor | null = null;
let mockUi: { actions: Record<string, unknown> } | null = null;
jest.mock('tldraw', () => {
    const actual = jest.requireActual('tldraw') as typeof import('tldraw');
    const { Tldraw: Actual, useActions } = actual;
    function Actions() {
        mockUi = { actions: useActions() };
        return null;
    }
    return {
        ...actual,
        Tldraw: ({ onMount, children, ...props }: TldrawProps) => (
            <Actual
                {...props}
                onMount={(editor) => {
                    mockMounted = editor;
                    return onMount?.(editor);
                }}
            >
                {children}
                <Actions />
            </Actual>
        ),
    };
});

import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { axe } from 'jest-axe';
import { Box, type Editor, type TldrawProps } from 'tldraw';

import CanvasEditor from '@/components/pm/canvas/CanvasEditor';
import type { CanvasPageItems } from '@/lib/pm/canvas/work-items';
import { downloadDataUrl } from '@/lib/processes/canvas-export-shared';

import { ARROW, BINDING_END, BINDING_START, DOCUMENT, GEO, NOTE, PAGE } from '../fixtures/pm-canvas/records';
import { canvasDocumentOf, canvasRecordsOf, fakeCanvasProvider } from '../helpers/pm-canvas-document';
import { installFetch, renderTimeline, type Reply } from '../helpers/pm-timeline-harness';

const itemsOf = (tidyUp: boolean): CanvasPageItems => ({
    affordances: { placeItems: false, createWorkItems: false, addDependencies: false, tidyUp, export: true },
    projectId: null,
    create: null,
    electrical: false,
});
const EXPORT_ROUTE = 'GET /pages/cv-1/canvas/export';
const RECORDED: Reply = { body: { filename: 'workshop.svg' } };
const THIRD = { ...GEO, id: 'shape:third', x: 900, y: 700 };
/** A chain drawn backwards, and one shape apart from it. */
const DRAWN = [{ ...NOTE, x: 600, y: 500 }, { ...GEO, x: 0, y: 0 }, THIRD, ARROW, { ...BINDING_START, toId: NOTE.id }, { ...BINDING_END, toId: GEO.id }];

async function mount(records: ReadonlyArray<{ id: string }>, over: Partial<React.ComponentProps<typeof CanvasEditor>> = {}, routes: Record<string, Reply> = {}) {
    mockMounted = null;
    const { calls } = installFetch({ [EXPORT_ROUTE]: RECORDED, ...routes });
    const doc = canvasDocumentOf([DOCUMENT, PAGE, ...records]);
    renderTimeline(
        <div style={{ width: 1200, height: 800 }}>
            <CanvasEditor pageId="cv-1" kind="whiteboard" theme="light" doc={doc} provider={fakeCanvasProvider().provider} userId="u-ana" editable variant="editor" items={itemsOf(true)} onStatus={() => undefined} {...over} />
        </div>,
    );
    const editor = await waitFor(() => {
        if (!mockMounted) throw new Error('not mounted yet');
        return mockMounted;
    });
    await act(async () => void editor.updateViewportScreenBounds(new Box(0, 0, 1200, 800)));
    const drawn = jest.spyOn(editor, 'getSvgString').mockImplementation(async () => ({ svg: '<svg><g/></svg>', width: 1, height: 1 }));
    const places = () => Object.fromEntries(canvasRecordsOf(doc).filter((r) => r.id.startsWith('shape:')).map((r) => [r.id, [r.x, r.y]]));
    return { editor, drawn, places, recorded: () => calls.filter((c) => c.path.endsWith('/canvas/export')).map((c) => Object.fromEntries(c.search)), select: (...ids: string[]) => act(async () => void editor.select(...(ids as never[]))) };
}
const tools = () => within(screen.getByRole('group', { name: 'Canvas tools' }));
/** Open a menu of the bar; answers it. */
async function open(name: 'Tidy up' | 'Export') {
    await act(async () => void fireEvent.click(tools().getByRole('button', { name })));
    return screen.findByRole('menu', { name });
}
const choose = async (menu: 'Tidy up' | 'Export', item: string) => {
    const opened = await open(menu);
    await act(async () => void fireEvent.click(within(opened).getByRole('menuitem', { name: item })));
};
/** Open tldraw's own menu and one of its submenus; answers the submenu. */
async function openMain(submenu: string): Promise<HTMLElement> {
    const trigger = await screen.findByTestId('main-menu.button');
    await act(async () => void fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false }));
    const item = await screen.findByTestId(`main-menu-sub.${submenu.toLowerCase()}-button`);
    await act(async () => void fireEvent.click(item));
    return screen.findByTestId(`main-menu-sub.${submenu.toLowerCase()}-content`);
}
beforeEach(() => jest.mocked(downloadDataUrl).mockClear());

describe('"Tidy up"', () => {
    it('lays the whole canvas out along its connectors, in one step to undo', async () => {
        const { editor, places } = await mount(DRAWN);
        const before = places();
        expect(await open('Tidy up')).toHaveAccessibleDescription('Tidies the whole canvas');
        await act(async () => void fireEvent.click(screen.getByRole('menuitem', { name: 'Left to right' })));
        await waitFor(() => expect(places()).not.toEqual(before));
        expect(places()[NOTE.id]![0]!).toBeLessThan(places()[GEO.id]![0]!);
        await act(async () => void editor.undo());
        expect(places()).toEqual(before);
    });

    it('lays out only the selection when two shapes or more are selected, and says when nothing moved', async () => {
        const { places, select } = await mount(DRAWN);
        const before = places();
        await select(NOTE.id, GEO.id);
        expect(await open('Tidy up')).toHaveAccessibleDescription('Tidies the 2 selected shapes');
        await act(async () => void fireEvent.click(screen.getByRole('menuitem', { name: 'Top to bottom' })));
        await waitFor(() => expect(places()[NOTE.id]).not.toEqual(before[NOTE.id]));
        expect(places()[THIRD.id]).toEqual(before[THIRD.id]);
        expect(places()[NOTE.id]![1]!).toBeLessThan(places()[GEO.id]![1]!);
        const tidied = places();
        await choose('Tidy up', 'Top to bottom');
        expect(await screen.findByText('There is nothing to tidy: the shapes are already in place.')).toBeInTheDocument();
        expect(places()).toEqual(tidied);
    });

    it('is not taken while the canvas is read only, and is not offered to a reader', async () => {
        await mount(DRAWN, { editable: false });
        expect(tools().getAllByRole('button').map((b) => [b.textContent, (b as HTMLButtonElement).disabled])).toEqual([['Tidy up', true], ['Export', false]]);
    });
});

describe('"Export"', () => {
    it('records the export, then downloads the file by the name the server gave', async () => {
        const { recorded, drawn, select } = await mount(DRAWN);
        await select(NOTE.id);
        expect(await open('Export')).toHaveAccessibleDescription('Exports 1 selected shape');
        await act(async () => void fireEvent.click(screen.getByRole('menuitem', { name: 'SVG, dark' })));
        await waitFor(() => expect(downloadDataUrl).toHaveBeenCalledTimes(1));
        expect(recorded()).toEqual([{ format: 'svg', scope: 'selection' }]);
        expect(drawn.mock.calls.map((c) => [c[0], c[1]?.darkMode])).toEqual([[[NOTE.id], true]]);
        expect(jest.mocked(downloadDataUrl).mock.calls[0]![1]).toBe('workshop.svg');
    });

    it('gives no file of an export that could not be recorded', async () => {
        const { drawn } = await mount(DRAWN, {}, { [EXPORT_ROUTE]: { status: 500, body: { error: { code: 'INTERNAL', message: 'x' } } } });
        await choose('Export', 'SVG, light');
        expect(await screen.findByText('The canvas could not be exported. Try again.')).toBeInTheDocument();
        expect(drawn).not.toHaveBeenCalled();
        expect(downloadDataUrl).not.toHaveBeenCalled();
    });

    it('says an empty canvas has nothing to export, and records nothing', async () => {
        const { recorded } = await mount([]);
        await choose('Export', 'PNG, light');
        expect(await screen.findByText('There is nothing on this canvas to export.')).toBeInTheDocument();
        expect(recorded()).toEqual([]);
    });

    it("is the only way out: none of tldraw's own exports, image copies or print is left", async () => {
        const { select } = await mount(DRAWN);
        await waitFor(() => expect(mockUi).not.toBeNull());
        expect(Object.keys(mockUi!.actions).filter((id) => /export|print|copy-as/.test(id))).toEqual([]);
        const main = within(await openMain('Edit'));
        expect([main.getByText('Undo'), main.getByText('Copy'), main.getByText('Unlock all'), main.getByText('Select all')]).toHaveLength(4);
        expect(main.queryByText(/export|copy as|print/i)).toBeNull();
        await act(async () => void fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' }));
        await select(NOTE.id);
        fireEvent.contextMenu(document.querySelector('.tl-canvas')!);
        const menu = await screen.findByTestId('context-menu');
        expect(within(menu).queryByText(/export as|copy as/i)).toBeNull();
        expect(within(menu).getByText('Duplicate')).toBeInTheDocument();
    });
});

it('is worked from the keyboard, by a reader too, with no accessibility violation', async () => {
    const user = userEvent.setup();
    await mount(DRAWN, { editable: false, items: itemsOf(false) });
    const button = tools().getByRole('button');
    expect(button).toHaveTextContent('Export');
    act(() => button.focus());
    await user.keyboard('{Enter}');
    const menu = await screen.findByRole('menu', { name: 'Export' });
    expect(within(menu).getAllByRole('menuitem').map((i) => i.textContent)).toEqual(['PNG, light', 'PNG, dark', 'SVG, light', 'SVG, dark']);
    expect(await axe(menu)).toHaveNoViolations();
    expect(await axe(screen.getByTestId('pm-canvas-tools'))).toHaveNoViolations();
    act(() => within(menu).getByRole('menuitem', { name: 'PNG, light' }).focus());
    await user.keyboard('{ArrowDown}{ArrowDown}');
    expect(within(menu).getByRole('menuitem', { name: 'SVG, light' })).toHaveFocus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(downloadDataUrl).toHaveBeenCalledTimes(1));
});

it('a drawing that is only shown offers "Export" where it is asked to, and "Tidy up" never', async () => {
    const { recorded } = await mount(DRAWN, { variant: 'preview', provider: null, editable: false, items: undefined, exportable: true });
    expect(tools().queryByRole('button', { name: 'Tidy up' })).toBeNull();
    await choose('Export', 'SVG, light');
    await waitFor(() => expect(downloadDataUrl).toHaveBeenCalled());
    expect(recorded()).toEqual([{ format: 'svg', scope: 'canvas' }]);
});
