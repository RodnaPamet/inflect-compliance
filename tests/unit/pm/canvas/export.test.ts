/**
 * A canvas exported as a picture (Islestone module A30c; Islestone's
 * `tests/unit/canvas/canvas-export.test.ts`, sub-phase 4.2d, same licensor; its
 * owner decision 384): what is drawn and with which background, that the export
 * is recorded before a file is made, and the file's name. The drawing itself is
 * tldraw's, and the PNG's background the process canvas's
 * (`tests/unit/processes/tldraw-canvas-export.test.ts`); both are stood in for.
 */
import { EmptyCanvasExportError, exportCanvas, type ExportEditorLike } from '@/lib/pm/canvas/export';
import { canvasFilename } from '@/lib/pm/canvas/export-record';
import { blobToDataUrl, downloadDataUrl, EXPORT_BG_DARK, EXPORT_BG_LIGHT } from '@/lib/processes/canvas-export-shared';
import { compositeOntoBackground } from '@/lib/processes/tldraw-canvas-export';

jest.mock('@/lib/processes/canvas-export-shared', () => ({
    ...jest.requireActual('@/lib/processes/canvas-export-shared'),
    blobToDataUrl: jest.fn(async () => 'data:image/png;base64,AA=='),
    downloadDataUrl: jest.fn(),
}));
jest.mock('@/lib/processes/tldraw-canvas-export', () => ({
    ...jest.requireActual('@/lib/processes/tldraw-canvas-export'),
    compositeOntoBackground: jest.fn(async (blob: Blob) => blob),
}));

const SVG = '<svg viewBox="0 0 10 10"><g/></svg>';
function editorOf({ shapes = ['shape:a', 'shape:b'], selected = [], svg = SVG }: { shapes?: string[]; selected?: string[]; svg?: string | null } = {}) {
    const getSvgString = jest.fn(async (_ids: string[], _options: Record<string, unknown>) => (svg === null ? undefined : { svg }));
    const toImage = jest.fn(async (_ids: string[], _options: Record<string, unknown>) => ({ blob: new Blob(['png']) }));
    const editor = { getCurrentPageShapes: () => shapes.map((id) => ({ id })), getSelectedShapeIds: () => selected, getSvgString, toImage };
    return { editor: editor as unknown as ExportEditorLike, getSvgString, toImage };
}
const downloads = () => jest.mocked(downloadDataUrl).mock.calls;
beforeEach(() => jest.clearAllMocks());

describe('exportCanvas', () => {
    it('records the whole canvas as an SVG, then hands out the drawing on the light background', async () => {
        const { editor, getSvgString } = editorOf();
        const record = jest.fn(async () => {
            expect(getSvgString).not.toHaveBeenCalled();
            return { filename: 'workshop.svg' };
        });
        await exportCanvas(editor, { format: 'svg', theme: 'light' }, record);
        expect(record.mock.calls).toEqual([[{ format: 'svg', scope: 'canvas' }]]);
        expect(getSvgString.mock.calls).toEqual([[['shape:a', 'shape:b'], expect.objectContaining({ darkMode: false, background: false })]]);
        const [[url, name]] = downloads() as [[string, string]];
        expect(name).toBe('workshop.svg');
        expect(decodeURIComponent(url)).toBe(`data:image/svg+xml;utf8,<svg viewBox="0 0 10 10"><rect x="0" y="0" width="100%" height="100%" fill="${EXPORT_BG_LIGHT}"/><g/></svg>`);
    });

    it('takes the selection when there is one, as a dark PNG on the dark background', async () => {
        const { editor, toImage } = editorOf({ selected: ['shape:b'] });
        const record = jest.fn(async () => ({ filename: 'workshop.png' }));
        await exportCanvas(editor, { format: 'png', theme: 'dark' }, record);
        expect(record.mock.calls).toEqual([[{ format: 'png', scope: 'selection' }]]);
        expect(toImage.mock.calls).toEqual([[['shape:b'], expect.objectContaining({ darkMode: true, format: 'png' })]]);
        expect(jest.mocked(compositeOntoBackground).mock.calls.map((c) => c[1])).toEqual([EXPORT_BG_DARK]);
        expect(downloads()).toEqual([['data:image/png;base64,AA==', 'workshop.png']]);
    });

    it('hands out nothing that was not recorded', async () => {
        const { editor, getSvgString } = editorOf();
        await expect(exportCanvas(editor, { format: 'svg', theme: 'light' }, () => Promise.reject(new Error('refused')))).rejects.toThrow('refused');
        expect(getSvgString).not.toHaveBeenCalled();
        expect(downloads()).toEqual([]);
    });

    it('asks for no record of an empty canvas, and hands out no file tldraw drew nothing in', async () => {
        const record = jest.fn(async () => ({ filename: 'x.svg' }));
        await expect(exportCanvas(editorOf({ shapes: [] }).editor, { format: 'png', theme: 'light' }, record)).rejects.toThrow(EmptyCanvasExportError);
        expect(record).not.toHaveBeenCalled();
        await expect(exportCanvas(editorOf({ svg: null }).editor, { format: 'svg', theme: 'light' }, record)).rejects.toThrow(EmptyCanvasExportError);
        expect(downloads()).toEqual([]);
        expect(jest.mocked(blobToDataUrl)).not.toHaveBeenCalled();
    });
});

describe("the file's name", () => {
    it.each([
        ['Q3 plan: "draft" / v2', 'q3-plan-draft-v2.png'],
        ['Работилница за идеи', 'работилница-за-идеи.png'],
        ['  ../../etc/passwd  ', 'etc-passwd.png'],
        ['🙂', 'canvas.png'],
        ['', 'canvas.png'],
        [`${'a'.repeat(59)} b`, `${'a'.repeat(59)}.png`],
    ])('of %j is %s', (title, name) => {
        expect(canvasFilename(title, 'png')).toBe(name);
    });
});
