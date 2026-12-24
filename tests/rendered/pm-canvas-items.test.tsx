/**
 * Work items on a PM canvas, on a real tldraw (Islestone module A30a;
 * Islestone's `canvas-items.test.tsx`, sub-phase 4.2c, same licensor; its owner
 * decisions 392 to 394):
 *
 *   1. A card is the item as this reader may see it now; one they may not see
 *      leaves nothing of it on the page, in its name to a screen reader or in
 *      an exported picture.
 *   2. "Add work item" and a pasted key or address place a shape that holds the
 *      id alone; a pasted key nobody here can see says so and places nothing.
 *   3. "Create work items" sends one create with a title a shape, and the
 *      shapes become the items' with their connectors; a refusal is shown with
 *      the titles kept, a type that requires a description is not offered.
 *   4. "Make it a dependency" asks first and names the connector's direction.
 *   5. What the server did not offer is not on the bar; axe finds nothing.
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
import { Box, type Editor, type TldrawProps } from 'tldraw';

import CanvasEditor from '@/components/pm/canvas/CanvasEditor';
import type { CanvasPageItems } from '@/lib/pm/canvas/work-items';

import { ARROW, BINDING_END, BINDING_START, DOCUMENT, GEO, NOTE, PAGE, WORK_ITEM } from '../fixtures/pm-canvas/records';
import { canvasDocumentOf, canvasRecordsOf, fakeCanvasProvider } from '../helpers/pm-canvas-document';
import { CONFIG, installFetch, PROJECT, renderTimeline, row, type Reply } from '../helpers/pm-timeline-harness';

const ALL = { placeItems: true, createWorkItems: true, addDependencies: true, tidyUp: true, export: true };
const EDITOR: CanvasPageItems = {
    affordances: ALL,
    projectId: PROJECT,
    electrical: false,
    create: { config: CONFIG, affordances: { create: true, edit: true, assign: true, comment: true, delete: true, manageCustomFields: false } },
};
const ref = (n: number, over: Record<string, unknown> = {}) => ({
    id: `wi-${n}`, access: 'read', key: `WEB-${n}`, title: `Item ${n}`, stateName: 'Todo', stateCategory: 'UNSTARTED', assigneeId: null, dueDate: null, review: null, ...over,
});
const REFS: Reply = ({ search }) => ({
    body: { refs: (search.get('ids') ?? '').split(',').map((id) => (id === 'wi-1' ? ref(1, { assigneeId: 'u-bob', dueDate: '2026-12-20' }) : /^wi-\d$/.test(id) ? ref(Number(id.slice(3))) : id === 'cmitem9' ? { ...ref(9), id } : { id, access: 'none' })) },
});
const ROUTES: Record<string, Reply> = {
    'GET /work-items/refs': REFS,
    'GET /members': { body: [{ id: 'u-bob', name: 'Bob Builder', email: 'bob@acme.test' }] },
    'GET /work-items': { body: { items: [row(1, { title: 'Item 1' }), row(2)], nextCursor: null } },
    [`GET /projects/${PROJECT}/custom-fields`]: { body: [] },
    [`GET /projects/${PROJECT}/type-fields`]: { body: [] },
};
const card = (n: number, workItemId: string, over: Record<string, unknown> = {}) => ({ ...WORK_ITEM, id: `shape:item${n}`, y: 20 + n * 150, props: { ...WORK_ITEM.props, workItemId }, ...over });
const joined = (from: string, to: string) => [ARROW, { ...BINDING_START, toId: from }, { ...BINDING_END, toId: to }];

async function mount(records: ReadonlyArray<{ id: string }>, over: Partial<React.ComponentProps<typeof CanvasEditor>> = {}, routes: Record<string, Reply> = {}) {
    mockMounted = null;
    const { calls } = installFetch({ ...ROUTES, ...routes });
    const doc = canvasDocumentOf([DOCUMENT, PAGE, ...records]);
    renderTimeline(
        <div style={{ width: 1200, height: 800 }}>
            <CanvasEditor pageId="cv-1" kind="whiteboard" theme="light" doc={doc} provider={fakeCanvasProvider().provider} userId="u-ana" editable variant="editor" items={EDITOR} onStatus={() => undefined} {...over} />
        </div>,
    );
    const editor = await waitFor(() => {
        if (!mockMounted) throw new Error('not mounted yet');
        return mockMounted;
    });
    // jsdom lays nothing out, and tldraw hides a shape outside the view.
    await act(async () => void editor.updateViewportScreenBounds(new Box(0, 0, 1200, 800)));
    const items = () => canvasRecordsOf(doc).filter((r) => r.type === 'workItem');
    return { editor, doc, calls, items, posted: () => calls.filter((c) => c.method === 'POST'), select: (...ids: string[]) => act(async () => void editor.select(...(ids as never[]))) };
}
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const bar = () => within(screen.getByRole('group', { name: 'Work items on this canvas' }));

describe('a work item on the canvas', () => {
    it('is the item as this reader may see it now, and nothing at all of one they may not', async () => {
        const { editor } = await mount([card(1, 'wi-1'), card(2, 'wi-secret')]);
        const link = await screen.findByRole('link', { name: 'WEB-1 Item 1' });
        expect(link).toHaveAttribute('href', '/t/acme/pm/work-items/WEB-1');
        const shown = within(link.closest('[data-testid="pm-canvas-item"]') as HTMLElement);
        expect(await shown.findByText('Bob Builder')).toBeInTheDocument();
        expect([shown.getByText('Todo'), shown.getByText(/^Due .*2026/)]).toHaveLength(2);
        const hidden = screen.getAllByTestId('pm-canvas-item').filter((el) => el.dataset.access === 'none');
        expect(hidden.map((el) => el.textContent)).toEqual(['No access']);
        expect(document.body.innerHTML).not.toContain('wi-secret');

        const words = (id: string) => {
            const shape = editor.getShape(id as never)!;
            const util = editor.getShapeUtil(shape);
            const { container } = render(<svg>{util.toSvg!(shape, { isDarkMode: false } as never) as React.ReactElement}</svg>);
            return [util.getAriaDescriptor(shape), [...container.querySelectorAll('text')].map((t) => t.textContent)];
        };
        expect(words('shape:item1')).toEqual(['WEB-1 Item 1', ['WEB-1', 'Item 1']]);
        expect(words('shape:item2')).toEqual(['No access', ['No access']]);
    });

    it('is opened from the keyboard by the link the bar offers for the one selected, when it may be read', async () => {
        const { select } = await mount([card(1, 'wi-1'), card(2, 'wi-secret')]);
        await screen.findByRole('link', { name: 'WEB-1 Item 1' });
        await select('shape:item1');
        expect(bar().getByRole('link', { name: 'Open WEB-1' })).toHaveAttribute('href', '/t/acme/pm/work-items/WEB-1');
        await select('shape:item2');
        expect(bar().queryByRole('link')).toBeNull();
    });

    it('is placed from the search, its id alone in the document', async () => {
        const { items } = await mount([]);
        fireEvent.click(button('Add work item'));
        const dialog = within(await screen.findByRole('dialog'));
        expect(dialog.getByText('A canvas holds at most 500 work items: 500 more fit on this one.')).toBeInTheDocument();
        fireEvent.click(dialog.getByRole('combobox', { name: 'Find work items' }));
        fireEvent.click(await screen.findByRole('option', { name: /WEB-2/ }));
        await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Place 1 work item' })));
        expect(items().map((r) => r.props)).toEqual([{ workItemId: 'wi-2', w: 240, h: 96 }]);
        expect(await screen.findByRole('link', { name: 'WEB-2 Item 2' })).toBeInTheDocument();
    });

    it('is placed from a pasted key or address, when this person may see the item', async () => {
        const { editor, items } = await mount([], {}, { 'GET /work-items/by-key/WEB-2': { body: { item: row(2), canonicalKey: 'WEB-2', redirected: false } } });
        const paste = (content: Record<string, unknown>) => act(async () => void (await editor.putExternalContent({ point: { x: 0, y: 0 }, ...content } as never)));
        await paste({ type: 'text', text: 'WEB-2' });
        await waitFor(() => expect(items()).toHaveLength(1));
        await paste({ type: 'url', url: `${window.location.origin}/t/acme/pm/work-items/cmitem9` });
        await waitFor(() => expect(items().map((r) => r.props!.workItemId).sort()).toEqual(['cmitem9', 'wi-2']));
        await paste({ type: 'text', text: 'WEB-99' });
        expect(await screen.findByText('WEB-99 is not a work item you can see.')).toBeInTheDocument();
        await paste({ type: 'text', text: 'Write to WEB-2' });
        expect(editor.getCurrentPageShapes().map((s) => s.type as string).sort()).toEqual(['text', 'workItem', 'workItem']);
    });
});

describe('"Create work items"', () => {
    const CREATED: Reply = ({ body }) => ({
        status: 201,
        body: { items: (body as { items: Array<{ shapeId: string; title: string }> }).items.map((i, n) => ({ ...i, workItemId: `wi-${n + 3}`, key: `WEB-${n + 3}` })) },
    });

    it("sends one create with a title a shape, and the shapes become the items' with their connectors, in one undo", async () => {
        const { editor, doc, items, posted, select } = await mount([NOTE, GEO, ...joined(NOTE.id, GEO.id)], {}, { 'POST /pages/cv-1/canvas/work-items': CREATED });
        expect(button('Create work items')).toBeDisabled();
        await select(NOTE.id, GEO.id, ARROW.id);
        fireEvent.click(button('Create work items (2)'));
        const dialog = within(await screen.findByRole('dialog'));
        expect(dialog.getAllByRole('textbox').map((r) => (r as HTMLInputElement).value)).toEqual(['A sticky', 'Box']);
        fireEvent.change(dialog.getByRole('textbox', { name: 'Title 2' }), { target: { value: ' Book   the room ' } });
        await act(async () => void fireEvent.click(dialog.getByRole('button', { name: 'Create 2 work items' })));
        await waitFor(() => expect(items()).toHaveLength(2));
        expect(posted().map((c) => c.body)).toEqual([
            { projectId: PROJECT, typeId: 'type-1', stateId: 'st-todo', items: [{ shapeId: NOTE.id, title: 'A sticky' }, { shapeId: GEO.id, title: 'Book the room' }] },
        ]);
        const byItem = Object.fromEntries(items().map((r) => [r.props!.workItemId as string, r]));
        // A drawn shape keeps its size; a sticky takes the card's.
        expect([byItem['wi-3'], byItem['wi-4']].map((r) => [r!.x, r!.y, r!.props!.w, r!.props!.h])).toEqual([[NOTE.x, NOTE.y, 240, 96], [GEO.x, GEO.y, GEO.props.w, GEO.props.h]]);
        const ends = () => canvasRecordsOf(doc).filter((r) => r.id.startsWith('binding:')).map((b) => [b.props!.terminal, b.toId]).sort();
        expect(ends()).toEqual([['end', byItem['wi-4']!.id], ['start', byItem['wi-3']!.id]]);
        expect(await screen.findByText('2 work items created: WEB-3, WEB-4')).toBeInTheDocument();
        await act(async () => void editor.undo());
        expect(items()).toEqual([]);
        expect(ends()).toEqual([['end', GEO.id], ['start', NOTE.id]]);
    });

    it('offers the item of a shape somebody deleted meanwhile a place of its own', async () => {
        const { editor, items, select } = await mount([NOTE], {}, { 'POST /pages/cv-1/canvas/work-items': CREATED });
        await select(NOTE.id);
        fireEvent.click(button('Create work items (1)'));
        const dialog = within(await screen.findByRole('dialog'));
        await act(async () => void editor.store.mergeRemoteChanges(() => editor.store.remove([NOTE.id as never])));
        await act(async () => void fireEvent.click(dialog.getByRole('button', { name: 'Create 1 work item' })));
        expect(await screen.findByText('1 work item was created but is not on the canvas: WEB-3')).toBeInTheDocument();
        expect(items()).toEqual([]);
        await act(async () => void fireEvent.click(button('Place them')));
        expect(items().map((r) => r.props!.workItemId)).toEqual(['wi-3']);
    });

    it('keeps the titles beside a refusal, sends no empty title, and takes no type that requires a description', async () => {
        const refusal = { status: 409, body: { error: { code: 'CONFLICT', message: 'The project is archived.' } } };
        const { items, posted, select } = await mount([NOTE], {}, { 'POST /pages/cv-1/canvas/work-items': refusal });
        await select(NOTE.id);
        fireEvent.click(button('Create work items (1)'));
        const dialog = within(await screen.findByRole('dialog'));
        const title = dialog.getByRole('textbox', { name: 'Title 1' });
        fireEvent.change(title, { target: { value: '  ' } });
        await act(async () => void fireEvent.click(dialog.getByRole('button', { name: 'Create 1 work item' })));
        expect(dialog.getByRole('alert')).toHaveTextContent('Give every work item a title.');
        expect(posted()).toEqual([]);
        fireEvent.change(title, { target: { value: 'Kept' } });
        await act(async () => void fireEvent.click(dialog.getByRole('button', { name: 'Create 1 work item' })));
        expect(dialog.getByRole('alert')).toHaveTextContent('The project is archived.');
        expect(title).toHaveValue('Kept');
        expect(items()).toEqual([]);
    });

    it('takes no type that requires a description', async () => {
        const described = { ...CONFIG, fieldSetEntries: [{ typeId: 'type-1', projectId: null, builtInField: 'description', customFieldId: null, requirement: 'REQUIRED' as const }] };
        const { select } = await mount([NOTE], { items: { ...EDITOR, create: { ...EDITOR.create!, config: described } } });
        await select(NOTE.id);
        fireEvent.click(button('Create work items (1)'));
        const dialog = within(await screen.findByRole('dialog'));
        expect(dialog.getByText(/^This type requires a description/)).toBeInTheDocument();
        expect(dialog.getByRole('button', { name: 'Create 1 work item' })).toBeDisabled();
    });
});

describe('the bar', () => {
    it('makes a connector between two readable items a dependency, asking first', async () => {
        const { posted, select } = await mount([card(1, 'wi-1'), card(2, 'wi-2'), ...joined('shape:item1', 'shape:item2')], {}, { 'POST /work-items/wi-1/relations': { status: 201, body: {} } });
        await screen.findByRole('link', { name: 'WEB-2 Item 2' });
        expect(button('Make it a dependency')).toBeDisabled();
        await select(ARROW.id);
        fireEvent.click(button('Make it a dependency'));
        const dialog = within(await screen.findByRole('dialog'));
        expect(posted()).toEqual([]);
        await act(async () => void fireEvent.click(dialog.getByTestId('pm-add-dependency-question').ownerDocument.getElementById('pm-add-dependency-confirm')!));
        await waitFor(() => expect(posted().map((c) => [c.path, c.body])).toEqual([['/work-items/wi-1/relations', { type: 'BLOCKS', toId: 'wi-2' }]]));
        expect(await screen.findByText('WEB-1 now blocks WEB-2.')).toBeInTheDocument();
    });

    it('offers no dependency on an item this reader may not see, and nothing the server did not offer', async () => {
        const { select } = await mount([card(1, 'wi-1'), card(2, 'wi-secret'), ...joined('shape:item1', 'shape:item2')], {
            items: { affordances: { placeItems: false, createWorkItems: false, addDependencies: true, tidyUp: false, export: false }, projectId: null, create: null, electrical: false },
        });
        await screen.findByRole('link', { name: 'WEB-1 Item 1' });
        await select(ARROW.id);
        expect(button('Make it a dependency')).toBeDisabled();
        expect(bar().getAllByRole('button').map((b) => b.textContent)).toEqual(['Make it a dependency']);
    });

    it('takes no edit while the canvas is read only, and has no accessibility violation', async () => {
        await mount([card(1, 'wi-1')], { editable: false });
        await screen.findByRole('link', { name: 'WEB-1 Item 1' });
        expect([button('Add work item'), button('Create work items')].filter((b) => !(b as HTMLButtonElement).disabled)).toEqual([]);
        expect(await axe(screen.getByTestId('pm-canvas-items-bar'))).toHaveNoViolations();
        expect(await axe(screen.getByTestId('pm-canvas-item'))).toHaveNoViolations();
    });
});
