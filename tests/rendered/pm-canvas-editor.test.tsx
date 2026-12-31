/**
 * The PM canvas's editor on a real tldraw (Islestone module A29b; Islestone's
 * decisions 379 to 390):
 *
 *   1. The whiteboard's tools stand on the toolbar and no other; every file
 *      tldraw loads is this app's own; the icon list is the installed one.
 *   2. What the person draws goes to the document, and what another person
 *      writes there is drawn; without the right to edit it is read-only.
 *   3. Shapes copied from another tldraw canvas lose what this one does not
 *      hold, and the person is told how many; an address becomes a text shape,
 *      a link only when the rule takes it.
 *   4. tldraw speaks the product's language; its menu offers neither a language
 *      nor a colour scheme; a changed theme keeps the same editor.
 *   5. An electrical design (A34d) has select, hand, text and Frame, draws its
 *      symbols and conductors in the reader's language, and refuses what a
 *      whiteboard holds; a whiteboard refuses a symbol.
 *
 * Its work items are `pm-canvas-items.test.tsx`.
 *
 * jsdom draws nothing: this is the wiring, not the look (`tldraw-jsdom.ts`).
 */
import { installTldrawJsdomShims } from '../helpers/tldraw-jsdom';

installTldrawJsdomShims();

let mockLocale = 'en';
jest.mock('next-intl', () => ({ useTranslations: () => (key: string) => key, useLocale: () => mockLocale }));
jest.mock('@/lib/tenant-context-provider', () => ({
    ...jest.requireActual('@/lib/tenant-context-provider'),
    useTenantApiUrl: () => (p: string) => `/api/t/acme${p}`,
    useTenantHref: () => (p: string) => `/t/acme${p}`,
    useTenantContext: () => ({ tenantSlug: 'acme', userId: 'u-ana' }),
}));
/** The editor tldraw mounted last, taken as it hands it to the component. */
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

const mockUpload = jest.fn<Promise<string>, [unknown, string, File]>();
jest.mock('@/components/pm/work-items/data/use-uploads', () => ({
    ...jest.requireActual('@/components/pm/work-items/data/use-uploads'),
    uploadPageImage: (...args: [unknown, string, File]) => mockUpload(...args),
}));
const mockWait = jest.fn<Promise<unknown>, unknown[]>();
jest.mock('@/components/pm/pages/attachments/use-page-attachments', () => ({
    ...jest.requireActual('@/components/pm/pages/attachments/use-page-attachments'),
    waitForPageImage: (...args: unknown[]) => mockWait(...args),
}));
const mockToast = { error: jest.fn(), success: jest.fn(), info: jest.fn() };
jest.mock('@/components/ui/hooks', () => ({ ...jest.requireActual('@/components/ui/hooks'), useToast: () => mockToast }));

import * as fs from 'node:fs';
import * as path from 'node:path';

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { allDefaultFontFaces, type Editor, type TldrawProps } from 'tldraw';
import * as Y from 'yjs';

import CanvasEditor from '@/components/pm/canvas/CanvasEditor';
import { TLDRAW_ICONS } from '@/components/pm/canvas/tldraw-icons';
import { CANVAS_RECORDS_MAP } from '@/lib/pm/canvas/schema';
import type { CanvasBindingStatus } from '@/lib/pm/canvas/yjs-binding';

import { ARRAY_LAYOUT, CONDUCTOR, DOCUMENT, GEO, IMAGE, IMAGE_ASSET, INVERTER, NOTE, PAGE, PV_STRING, TERMINAL_END, TERMINAL_START, TITLE_BLOCK } from '../fixtures/pm-canvas/records';
import { canvasDocumentOf, canvasRecordsOf, fakeCanvasProvider } from '../helpers/pm-canvas-document';

const VENDOR = '/vendor/tldraw/3.15.6/';

type Over = Partial<React.ComponentProps<typeof CanvasEditor>>;
async function mount(doc: Y.Doc, over: Over = {}) {
    const { provider, ...awareness } = fakeCanvasProvider();
    const statuses: CanvasBindingStatus[] = [];
    const onStatus = (status: CanvasBindingStatus) => void statuses.push(status);
    const ui = (more: Over = {}) => (
        <div style={{ width: 1200, height: 800 }}>
            <CanvasEditor pageId="cv-1" kind="whiteboard" theme="light" doc={doc} provider={provider} userId="u-ana" editable variant="editor" onStatus={onStatus} {...over} {...more} />
        </div>
    );
    const view = render(ui());
    const editor = await waitFor(() => {
        if (!mockMounted || statuses.length === 0) throw new Error('not mounted yet');
        return mockMounted;
    });
    await act(async () => undefined);
    return { editor, statuses, ...awareness, again: async (more: Over) => act(async () => view.rerender(ui(more))) };
}

/** The address of every font face an editor builds. */
const fonts: string[] = [];
const ShimFontFace = (globalThis as unknown as { FontFace: new (...a: unknown[]) => object }).FontFace;
(globalThis as unknown as { FontFace: unknown }).FontFace = class extends ShimFontFace {
    constructor(family: unknown, source: unknown, descriptors?: unknown) {
        super(family, source, descriptors);
        fonts.push(String(source));
    }
};
const images: string[] = [];
const fetched: string[] = [];
const src = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src')!;
const originalFetch = window.fetch;
beforeEach(() => {
    mockLocale = 'en';
    fonts.length = 0;
    images.length = 0;
    fetched.length = 0;
    mockMounted = null;
    Object.defineProperty(HTMLImageElement.prototype, 'src', { ...src, set: (value: string) => void images.push(value) });
    window.fetch = (async (input: RequestInfo | URL) => {
        fetched.push(String(input));
        return { ok: true, status: 200, json: async () => ({ refs: [] }), text: async () => '' };
    }) as unknown as typeof window.fetch;
});
afterEach(() => {
    cleanup();
    Object.defineProperty(HTMLImageElement.prototype, 'src', src);
    window.fetch = originalFetch;
});

describe('the canvas editor', () => {
    it("offers the whiteboard's tools and no other, and loads only this app's own files", async () => {
        const { editor } = await mount(new Y.Doc());
        await waitFor(() => expect(screen.getByTestId('tools.select')).toBeInTheDocument());
        const offered = new Set([...document.querySelectorAll('[data-testid^="tools."]')].map((el) => el.getAttribute('data-testid')!.replace(/^tools\.(?:more\.)?/, '')));
        const wanted = ['select', 'hand', 'text', 'note', 'rectangle', 'ellipse', 'frame', 'arrow', 'draw', 'line', 'eraser'];
        expect(wanted.filter((tool) => !offered.has(tool))).toEqual([]);
        expect(['asset', 'embed', 'highlight', 'laser', 'cloud'].filter((tool) => offered.has(tool))).toEqual([]);
        expect(images.length).toBeGreaterThanOrEqual(TLDRAW_ICONS.length);
        expect([...images, ...fetched].filter((address) => !address.startsWith(VENDOR))).toEqual([]);
        await act(async () => void (await Promise.all(allDefaultFontFaces.map((face) => editor.fonts.ensureFontIsLoaded(face)))));
        expect(fonts.length).toBeGreaterThanOrEqual(allDefaultFontFaces.length);
        expect(fonts.filter((source) => !source.startsWith(`url("${VENDOR}`))).toEqual([]);
        expect(editor.getPages()).toHaveLength(1);
    });

    it('names every icon of the installed tldraw, each in the sprite this app serves', () => {
        const { iconTypes } = jest.requireActual(path.join(path.dirname(require.resolve('tldraw')), 'lib/ui/icon-types.js')) as { iconTypes: string[] };
        expect([...TLDRAW_ICONS]).toEqual(iconTypes);
        const sprite = fs.readFileSync(path.resolve(__dirname, '../../public', `.${VENDOR}icons/0_merged.svg`), 'utf8');
        expect(TLDRAW_ICONS.filter((name) => !sprite.includes(`id="${name}"`))).toEqual([]);
        expect(fs.existsSync(path.resolve(__dirname, '../../public', `.${VENDOR}LICENSE.md`))).toBe(true);
    });

    it("writes what the person draws to the document and draws what another person writes", async () => {
        const doc = canvasDocumentOf([DOCUMENT, PAGE, GEO]);
        const { editor, setAwarenessField, peer } = await mount(doc);
        expect(editor.getShape(GEO.id as never)).toBeDefined();
        expect(editor.getIsReadonly()).toBe(false);
        await act(async () => void editor.createShape({ type: 'note', x: 10, y: 10 }));
        expect(canvasRecordsOf(doc).filter((r) => r.type === 'note')).toHaveLength(1);
        await act(async () => doc.getMap(CANVAS_RECORDS_MAP).set(NOTE.id, NOTE));
        expect(editor.getShape(NOTE.id as never)).toBeDefined();
        // Only the person's own change is theirs to undo.
        await act(async () => void editor.undo());
        expect(editor.getShape(NOTE.id as never)).toBeDefined();

        await act(async () => void editor.select(GEO.id as never));
        await waitFor(() => expect(setAwarenessField).toHaveBeenLastCalledWith('canvas', expect.objectContaining({ selected: [GEO.id] })));
        await act(async () => peer(2, { user: { id: 'u-ben', name: 'Ben', color: '#123456' }, canvas: { cursor: { x: 5, y: 6 }, selected: [] } }));
        expect(editor.getCollaborators().map((c) => c.userName)).toEqual(['Ben']);
        expect(canvasRecordsOf(doc).filter((r) => !/^(?:document|page|shape):/.test(r.id))).toEqual([]);
    });

    it('opens where the drawing is, wherever that is, and never enlarged', async () => {
        const size = jest.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({ x: 0, y: 0, left: 0, top: 0, right: 1200, bottom: 800, width: 1200, height: 800 } as DOMRect);
        const { editor } = await mount(canvasDocumentOf([DOCUMENT, PAGE, { ...NOTE, ...{ x: 5000, y: -4000 } }]));
        expect(editor.getViewportPageBounds().collides(editor.getCurrentPageBounds()!)).toBe(true);
        expect(editor.getZoomLevel()).toBe(1);
        size.mockRestore();
    });

    it("is an electrical design by the canvas's kind: its own tools, its shapes drawn and bound, and nothing of a whiteboard (A34d)", async () => {
        const doc = canvasDocumentOf([DOCUMENT, PAGE, PV_STRING, INVERTER, CONDUCTOR, TERMINAL_START, TERMINAL_END, TITLE_BLOCK, ARRAY_LAYOUT, NOTE]);
        const { editor, statuses } = await mount(doc, { kind: 'electricalDesign' });
        await waitFor(() => expect(screen.getByTestId('tools.select')).toBeInTheDocument());
        const offered = [...new Set([...document.querySelectorAll('[data-testid^="tools."]')].map((el) => el.getAttribute('data-testid')!.replace(/^tools\.(?:more\.)?/, '')))];
        expect(['select', 'hand', 'text', 'frame'].filter((tool) => !offered.includes(tool))).toEqual([]);
        expect(['note', 'rectangle', 'ellipse', 'arrow', 'draw', 'line'].filter((tool) => offered.includes(tool))).toEqual([]);
        expect(editor.getShape(NOTE.id as never)).toBeUndefined();
        expect(statuses.at(-1)).toMatchObject({ mode: 'editing', refused: 1 });
        expect(editor.getBindingsFromShape(CONDUCTOR.id as never, 'islestone-terminal' as never)).toHaveLength(2);
        const drawn = [PV_STRING, INVERTER, CONDUCTOR, TITLE_BLOCK, ARRAY_LAYOUT].map((r) => editor.getShape(r.id as never)!);
        expect(drawn.map((s) => editor.getShapeUtil(s).getAriaDescriptor(s))).toEqual(['symbols.pv-string PV1', 'symbols.inverter INV1', 'inspector.conductor W1', expect.stringContaining('titleBlock.heading'), 'inspector.arrayLayout Roof A']);
        await act(async () => void editor.createShape({ type: 'note', x: 10, y: 10 }));
        expect(canvasRecordsOf(doc).filter((r) => r.type === 'note')).toHaveLength(1);

        // Its conductor follows the symbol it is bound to, and the document with it.
        const start = () => (canvasRecordsOf(doc).find((r) => r.id === CONDUCTOR.id) as unknown as typeof CONDUCTOR);
        const at = start().x + start().props.start.x;
        await act(async () => void editor.updateShape({ id: PV_STRING.id as never, type: PV_STRING.type as never, x: PV_STRING.x + 40 }));
        expect(start().x + start().props.start.x).toBe(at + 40);
    });

    it('refuses a symbol on a whiteboard, whoever drew it (A34d)', async () => {
        const doc = canvasDocumentOf([DOCUMENT, PAGE, GEO, INVERTER]);
        const { editor } = await mount(doc);
        expect(editor.getShape(INVERTER.id as never)).toBeUndefined();
        await act(async () => void editor.createShape({ type: PV_STRING.type as never, x: 0, y: 0 }));
        expect(canvasRecordsOf(doc).filter((r) => r.type === PV_STRING.type).map((r) => r.id)).toEqual([INVERTER.id]);
    });

    it('is read-only without the right to edit, and follows it', async () => {
        const doc = canvasDocumentOf([DOCUMENT, PAGE, GEO]);
        const { editor, statuses, again } = await mount(doc, { editable: false });
        expect(editor.getIsReadonly()).toBe(true);
        expect(statuses.at(-1)?.mode).toBe('readOnly');
        await again({ editable: true });
        expect(editor.getIsReadonly()).toBe(false);
        expect(statuses.at(-1)?.mode).toBe('editing');
    });

    it('takes from another canvas only what this one holds, and counts the rest', async () => {
        const doc = canvasDocumentOf([DOCUMENT, PAGE]);
        const { editor, statuses } = await mount(doc);
        const asset = { id: 'asset:1', typeName: 'asset', type: 'image', meta: {}, props: { w: 10, h: 10, name: 'x', isAnimated: false, mimeType: 'image/png', src: 'https://elsewhere.example/x.png', fileSize: 1 } };
        const image = { ...GEO, id: 'shape:img', type: 'image', props: { w: 10, h: 10, playing: true, url: '', assetId: 'asset:1', crop: null, flipX: false, flipY: false, altText: '' } };
        await act(async () => {
            await editor.putExternalContent({
                type: 'tldraw',
                point: { x: 0, y: 0 },
                content: { shapes: [{ ...GEO }, image], bindings: [], rootShapeIds: [GEO.id, 'shape:img'], assets: [asset], schema: editor.store.schema.serialize() } as never,
            });
        });
        expect(editor.getCurrentPageShapes().map((s) => s.type)).toEqual(['geo']);
        expect(editor.getAssets()).toEqual([]);
        expect(statuses.at(-1)?.refused).toBe(1);
        expect(images.filter((address) => address.includes('elsewhere.example'))).toEqual([]);
    });

    describe('images (A32h)', () => {
        const png = (name: string, type = 'image/png') => new File(['x'], name, { type });
        const ready = { state: 'ready', image: { imageWidth: 1600, imageHeight: 800 } };
        const drop = (editor: Editor, files: File[]) => act(async () => void (await editor.putExternalContent({ type: 'files', files, point: { x: 100, y: 100 } })));
        beforeEach(() => {
            mockUpload.mockReset().mockResolvedValue('att_new');
            mockWait.mockReset().mockResolvedValue(ready);
            mockToast.error.mockReset();
        });

        it("draws an image from the canvas's own route, at any size the preview copy, and names no other address", async () => {
            const { editor } = await mount(canvasDocumentOf([DOCUMENT, PAGE, IMAGE_ASSET, IMAGE]), { editable: false });
            const url = await editor.resolveAssetUrl(IMAGE_ASSET.id as never, { screenScale: 4 });
            expect(url).toBe('/api/t/acme/pm/pages/cv-1/files/att_1?as=preview');
        });

        it('are taken only where the server says this person may attach, and only while the canvas is editable', async () => {
            const doc = canvasDocumentOf([DOCUMENT, PAGE]);
            const { editor, again } = await mount(doc);
            await drop(editor, [png('a.png')]);
            const dialogs = jest.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => undefined);
            expect({ uploads: mockUpload.mock.calls.length, tool: screen.queryByTestId('tools.asset') }).toEqual({ uploads: 0, tool: null });
            await again({ takesImages: true });
            await act(async () => void fireEvent.click(await screen.findByTestId('tools.asset')));
            expect(dialogs).toHaveBeenCalledTimes(1);
            dialogs.mockRestore();
            await again({ takesImages: true, editable: false });
            await drop(editor, [png('a.png')]);
            expect(mockUpload).not.toHaveBeenCalled();
        });

        it("place a shape once the check let the file through, the document holding the file's id alone", async () => {
            const doc = canvasDocumentOf([DOCUMENT, PAGE]);
            const { editor, statuses } = await mount(doc, { takesImages: true });
            await drop(editor, [png('a.png'), png('plan.pdf', 'application/pdf')]);
            await waitFor(() => expect(editor.getCurrentPageShapes()).toHaveLength(1));
            expect(mockToast.error).toHaveBeenCalledWith('canvas.images.typeRefused');
            expect(mockUpload.mock.calls.map(([, pageId, file]) => [pageId, file.name])).toEqual([['cv-1', 'a.png']]);
            const records = canvasRecordsOf(doc) as unknown as Array<{ id: string; type?: string; typeName: string; props: Record<string, unknown> }>;
            const asset = records.find((r) => r.typeName === 'asset')!;
            expect(asset.props).toEqual({ w: 1600, h: 800, name: '', isAnimated: false, mimeType: null, src: 'islestone-file:att_new' });
            expect(records.find((r) => r.type === 'image' && r.typeName === 'shape')!.props).toMatchObject({ assetId: asset.id, w: 800, h: 400, url: '' });
            expect(statuses.at(-1)?.refused).toBe(0);
        });

        it.each([
            ['held', 'canvas.images.held'],
            ['missing', 'canvas.images.typeRefused'],
            ['checking', 'canvas.images.notReady'],
        ])('place nothing for a file that is %s, and say so', async (state, said) => {
            mockWait.mockResolvedValue({ state });
            const { editor } = await mount(canvasDocumentOf([DOCUMENT, PAGE]), { takesImages: true });
            await drop(editor, [png('a.png')]);
            await waitFor(() => expect(mockToast.error).toHaveBeenCalledWith(said));
            expect(editor.getCurrentPageShapes()).toEqual([]);
        });

        it('put in the place of another keep its place and its width', async () => {
            const doc = canvasDocumentOf([DOCUMENT, PAGE, IMAGE_ASSET, IMAGE]);
            const { editor } = await mount(doc, { takesImages: true });
            await act(async () => void (await editor.putExternalContent({ type: 'file-replace', file: png('b.png'), shapeId: IMAGE.id as never, isImage: true })));
            await waitFor(() => expect((editor.getShape(IMAGE.id as never)!.props as { h: number }).h).toBe(160));
            expect(editor.getShape(IMAGE.id as never)).toMatchObject({ x: IMAGE.x, y: IMAGE.y, props: { w: 320, crop: null } });
        });

        it('copied within the canvas are pasted; an asset from elsewhere never is', async () => {
            const doc = canvasDocumentOf([DOCUMENT, PAGE, IMAGE_ASSET, IMAGE]);
            const { editor } = await mount(doc);
            await act(async () => {
                const content = (await editor.getContentFromCurrentPage([IMAGE.id as never]))!;
                await editor.putExternalContent({ type: 'tldraw', point: { x: 0, y: 0 }, content });
            });
            expect(editor.getCurrentPageShapes().map((s) => s.type)).toEqual(['image', 'image']);
            expect(editor.getAssets()).toHaveLength(1);
        });
    });

    it('makes a pasted address a text shape, a link only when the rule takes it, and fetches nothing', async () => {
        const doc = canvasDocumentOf([DOCUMENT, PAGE]);
        const { editor } = await mount(doc);
        await act(async () => {
            await editor.putExternalContent({ type: 'url', url: 'https://example.com/plan', point: { x: 0, y: 0 } });
            await editor.putExternalContent({ type: 'url', url: 'ftp://example.com/plan', point: { x: 0, y: 90 } });
            await editor.putExternalContent({ type: 'embed', url: 'https://www.youtube.com/watch?v=x', embed: {} as never });
            await editor.putExternalContent({ type: 'svg-text', text: '<svg xmlns="http://www.w3.org/2000/svg"/>' });
        });
        const texts = canvasRecordsOf(doc).filter((r) => r.type === 'text').map((r) => JSON.stringify(r.props!.richText));
        expect(texts).toHaveLength(2);
        expect(texts.filter((text) => text.includes('"type":"link"'))).toEqual([expect.stringContaining('https://example.com/plan')]);
        expect(editor.getCurrentPageShapes().map((s) => s.type)).toEqual(['text', 'text']);
        expect(fetched.filter((address) => !address.startsWith(VENDOR))).toEqual([]);
    });

    it("speaks the product's language and follows its theme in the same editor", async () => {
        mockLocale = 'bg';
        const { editor, again } = await mount(new Y.Doc());
        await waitFor(() => expect(screen.getAllByTitle('Меню').length).toBeGreaterThan(0));
        expect(editor.user.getIsDarkMode()).toBe(false);
        await again({ theme: 'dark' });
        expect(editor.user.getIsDarkMode()).toBe(true);
        expect(mockMounted).toBe(editor);
        expect(window.localStorage.length).toBe(0);
    });

    it("a version's preview needs no provider, and a compare outlines what the newer one added, moved or changed (A30b)", async () => {
        const overlay = new Map([[NOTE.id, 'moved'], [GEO.id, 'unchanged'], ['shape:gone', 'removed']] as const);
        const { editor } = await mount(canvasDocumentOf([DOCUMENT, PAGE, NOTE, GEO]), { variant: 'preview', editable: false, provider: null, overlay });
        const outline = await waitFor(() => {
            const found = [...document.querySelectorAll('rect[data-diff]')];
            expect(found.map((r) => r.getAttribute('data-diff'))).toEqual(['moved']);
            return found[0]!;
        });
        const box = editor.getShapePageBounds(NOTE.id as never)!;
        expect([outline.getAttribute('x'), outline.getAttribute('width')]).toEqual([String(box.x - 6), String(box.w + 12)]);
        expect(editor.getInstanceState().isReadonly).toBe(true);
    });

    it('the preview has no tools and cannot be changed', async () => {
        const doc = canvasDocumentOf([DOCUMENT, PAGE, GEO]);
        const { editor, setAwarenessField } = await mount(doc, { variant: 'preview', editable: false });
        expect(document.querySelectorAll('[data-testid^="tools."]')).toHaveLength(0);
        expect(editor.getIsReadonly()).toBe(true);
        expect(setAwarenessField).not.toHaveBeenCalled();
    });
});
