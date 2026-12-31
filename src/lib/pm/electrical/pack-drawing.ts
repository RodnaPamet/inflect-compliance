/**
 * An electrical design's drawing in its documentation pack's PDF (Islestone module
 * A34j; Islestone's `src/lib/pdf/electrical-drawing.ts`, sub-phase 4.6g, same
 * licensor; its owner decisions 408, 417 and 593).
 *
 * tldraw draws only in a browser, and nothing on the server reaches it. So the
 * worker draws the drawing itself, with PDFKit's vector operators, from the stored
 * records, each already parsed by the canvas schema; nothing the browser sent is
 * read. What it draws is what the canvas draws:
 *
 *   - a symbol, by the one drawing of each (`ElectricalSymbolGlyph`, plain SVG
 *     elements walked one by one), without its terminals' circles, its designation
 *     above it and its linked work item's key under it;
 *   - a conductor along its route, weighted and dashed by what it carries;
 *   - the title block, an array layout with its strings' colours, a text shape's
 *     plain text, a frame's outline and name, and a work item shape's key and title
 *     as the person who asked may read them;
 *   - an underlay, behind everything else at its place, crop, flips and opacity,
 *     from the bytes the caller read and re-encoded. An image the caller gives no
 *     bytes for is not drawn and takes no room; the pack names it.
 *
 * Shapes are placed as tldraw places them (each in its parent's space), drawn in
 * their order, and the whole is scaled down, never up, to fit its space. Every
 * string is drawn as text, never read as markup, and with no width, so PDFKit's
 * line wrapper and its automatic page break never run inside the drawing's
 * transform.
 */
import { Fragment, isValidElement, type ReactElement, type ReactNode } from 'react';

import { ElectricalSymbolGlyph } from '@/components/pm/canvas/electrical/symbols';
import { IMAGE_SHAPE_TYPE, richTextPlainText, WORK_ITEM_SHAPE_TYPE, type CanvasRecord } from '@/lib/pm/canvas/schema';
import { ARRAY_LAYOUT_SHAPE_TYPE, type ArrayLayoutShapeProps } from '@/lib/pm/electrical/array-layout-spec';
import { CONDUCTOR_DASH, CONDUCTOR_WEIGHT, conductorNamePoint, conductorPath, corePlace, type CorePlace, type Point } from '@/lib/pm/electrical/geometry';
import { arrayLayoutSize, drawnModuleBoxes, STRING_FILL_COLOURS } from '@/lib/pm/electrical/layout';
import { lineStyleOf } from '@/lib/pm/electrical/multi-line';
import {
    canvasScaleOf,
    CONDUCTOR_SHAPE_TYPE,
    ELECTRICAL_SHAPE_TYPE,
    electricalSize,
    TERMINAL_BINDING_TYPE,
    TITLE_BLOCK_FIELDS,
    TITLE_BLOCK_SHAPE_TYPE,
    TITLE_BLOCK_SIZE,
    type ConductorShapeProps,
    type ElectricalShapeProps,
    type LineStyle,
    type TerminalSystem,
    type TitleBlockField,
} from '@/lib/pm/electrical/spec';

import { FONT } from '@/lib/pdf/pdfKitFactory';
import { line } from '@/lib/pm/pdf-draw';

/** The ink every line and letter of the drawing is drawn in. */
const INK = '#1d1d1d';
const PAPER = '#ffffff';
const MUTED = '#9ca3af';

/** tldraw 3.15.6's text sizes (`s`, `m`, `l`, `xl`), and its line height. */
const TEXT_SIZES: Record<string, number> = { s: 18, m: 24, l: 36, xl: 44 };
const TEXT_LINE = 1.35;
/** The title block's face, as the canvas draws it (`electrical-tldraw.tsx`). */
const TITLE_BLOCK_LABEL_WIDTH = 96;
const TITLE_BLOCK_SHOWN = 40;
/** A work item shape's title, as the canvas's export cuts it. */
const ITEM_TITLE_SHOWN = 40;
/** A text shape's line, cut. */
const TEXT_LINE_SHOWN = 200;

export interface ElectricalDrawingWords {
    noAccess: string;
    notToScale: string;
    titleBlock: Record<TitleBlockField, string>;
    /** "tilt 20°, azimuth 180°": an array layout's facing. */
    facing: (tilt: number | undefined, azimuth: number | undefined) => string;
}

/** A linked or shaped work item as the requester may read it: its key and title, or `null` (no access). */
export type DrawingItemRef = { key: string; title: string } | null;

/** An underlay's picture, re-encoded by the caller from its file's checked preview copy (JPEG or PNG). */
export interface DrawingUnderlayImage {
    /** The attachment it is read from: one picture is embedded once, however many shapes draw it. */
    attachmentId: string;
    data: Buffer;
}

export interface ElectricalDrawingInput {
    records: readonly CanvasRecord[];
    itemRef: (workItemId: string) => DrawingItemRef;
    words: ElectricalDrawingWords;
    /** The underlays to draw, by image shape id; an image shape not named here is not drawn. */
    underlays?: ReadonlyMap<string, DrawingUnderlayImage>;
}

// ─── Geometry ─────────────────────────────────────────────────────────────

/** A 2D affine transform `[a, b, c, d, e, f]` (PDF's order). */
type Matrix = readonly [number, number, number, number, number, number];
const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

function multiply(m: Matrix, n: Matrix): Matrix {
    return [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
}
function placed(x: number, y: number, rotation: number): Matrix {
    const cos = Math.cos(rotation);
    const sin = Math.sin(rotation);
    return [cos, sin, -sin, cos, x, y];
}
function apply(m: Matrix, p: Point): Point {
    return { x: m[0] * p.x + m[2] * p.y + m[4], y: m[1] * p.x + m[3] * p.y + m[5] };
}

interface Box {
    x0: number;
    y0: number;
    x1: number;
    y1: number;
}

type ShapeRecord = Extract<CanvasRecord, { typeName: 'shape' }>;
const isShape = (r: CanvasRecord): r is ShapeRecord => r.typeName === 'shape';

const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const text = (v: unknown): string => (typeof v === 'string' ? v : '');
const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** A shape's local box: what it draws, its labels included. */
function localBox(shape: ShapeRecord, lines: (s: ShapeRecord) => string[], place: CorePlace | null): Box | null {
    const p = shape.props as Record<string, unknown>;
    switch (shape.type) {
        case ELECTRICAL_SHAPE_TYPE: {
            const { w, h } = electricalSize(p as ElectricalShapeProps);
            return { x0: 0, y0: -16, x1: Math.max(w, 60), y1: h + 18 };
        }
        case CONDUCTOR_SHAPE_TYPE: {
            const c = p as unknown as ConductorShapeProps;
            const pts = conductorPath(c.start, c.end, c.route, place);
            const name = conductorNamePoint(pts, place);
            const xs = pts.map((q) => q.x);
            const ys = pts.map((q) => q.y);
            return { x0: Math.min(...xs) - 6, y0: Math.min(...ys, name.y + 4) - 16, x1: Math.max(...xs, name.x - 6) + 60, y1: Math.max(...ys, name.y) + 6 };
        }
        case TITLE_BLOCK_SHAPE_TYPE:
            return { x0: 0, y0: 0, x1: TITLE_BLOCK_SIZE.w, y1: TITLE_BLOCK_SIZE.h };
        case ARRAY_LAYOUT_SHAPE_TYPE:
            return { x0: 0, y0: -16, x1: num(p.w) ?? 0, y1: (num(p.h) ?? 0) + 18 };
        case 'frame':
            return { x0: 0, y0: -18, x1: num(p.w) ?? 0, y1: num(p.h) ?? 0 };
        case WORK_ITEM_SHAPE_TYPE:
        case IMAGE_SHAPE_TYPE:
            return { x0: 0, y0: 0, x1: num(p.w) ?? 0, y1: num(p.h) ?? 0 };
        case 'text': {
            const size = (TEXT_SIZES[text(p.size)] ?? 24) * (num(p.scale) ?? 1);
            const n = lines(shape).length;
            return { x0: 0, y0: 0, x1: Math.max(num(p.w) ?? 0, 8), y1: Math.max(n, 1) * size * TEXT_LINE };
        }
        default:
            return null;
    }
}

// ─── Drawing SVG elements with PDFKit ─────────────────────────────────────

type Props = Record<string, unknown>;

/** A paint as PDFKit takes it: `currentColor` is the ink, a CSS variable its fallback (else paper). */
function paintOf(value: unknown): string | null {
    if (typeof value !== 'string' || value === 'none' || value === 'transparent') return null;
    if (value === 'currentColor') return INK;
    const fallback = /^var\(--[\w-]+,\s*([^)]+)\)$/.exec(value)?.[1]?.trim();
    if (fallback !== undefined) return fallback === 'transparent' ? null : fallback;
    return /^#[0-9a-fA-F]{3,8}$/.test(value) ? value : INK;
}

function dashOf(value: unknown): number[] | null {
    if (typeof value !== 'string') return null;
    const parts = value.trim().split(/[\s,]+/).map(Number);
    return parts.length > 0 && parts.every((n) => Number.isFinite(n) && n >= 0) && parts.some((n) => n > 0) ? parts : null;
}

/** Stroke and fill the path just built, as the element's props say. */
function paint(doc: PDFKit.PDFDocument, props: Props): void {
    const stroke = paintOf(props.stroke);
    const fill = paintOf(props.fill);
    const opacity = num(props.fillOpacity);
    doc.lineWidth(num(props.strokeWidth) ?? 1);
    doc.lineCap(props.strokeLinecap === 'round' ? 'round' : 'butt');
    doc.lineJoin(props.strokeLinejoin === 'round' ? 'round' : 'miter');
    const dash = dashOf(props.strokeDasharray);
    if (dash) doc.dash(dash);
    if (opacity !== undefined) doc.fillOpacity(opacity);
    if (fill && stroke) doc.fillAndStroke(fill, stroke);
    else if (fill) doc.fill(fill);
    else if (stroke) doc.stroke(stroke);
    else doc.stroke(INK);
    if (dash) doc.undash();
    if (opacity !== undefined) doc.fillOpacity(1);
}

/** The text of a `<text>` element's children. */
function childText(children: unknown): string {
    if (typeof children === 'string' || typeof children === 'number') return String(children);
    if (Array.isArray(children)) return children.map(childText).join('');
    return '';
}

/** One line of text at an SVG anchor: `x` by `textAnchor`, `y` the baseline (or the middle, `dominantBaseline: central`). */
function drawText(doc: PDFKit.PDFDocument, value: string, props: { x?: unknown; y?: unknown; fontSize?: unknown; fontWeight?: unknown; textAnchor?: unknown; dominantBaseline?: unknown; fill?: unknown }): void {
    const s = line(value);
    if (s.trim() === '') return;
    const size = num(props.fontSize) ?? 12;
    const bold = props.fontWeight === 600 || props.fontWeight === 700 || props.fontWeight === 'bold';
    doc.font(bold ? FONT.bold : FONT.regular).fontSize(size).fillColor(paintOf(props.fill) ?? INK);
    const width = doc.widthOfString(s);
    const x = num(props.x) ?? 0;
    const left = props.textAnchor === 'middle' ? x - width / 2 : props.textAnchor === 'end' ? x - width : x;
    doc.text(s, left, num(props.y) ?? 0, { lineBreak: false, baseline: props.dominantBaseline === 'central' ? 'middle' : 'alphabetic' });
}

/** Draw a React element tree of intrinsic SVG elements (a symbol's drawing). */
function drawSvgElements(doc: PDFKit.PDFDocument, node: ReactNode): void {
    if (node === null || node === undefined || typeof node === 'boolean' || typeof node === 'string' || typeof node === 'number') return;
    if (Array.isArray(node)) {
        for (const child of node) drawSvgElements(doc, child as ReactNode);
        return;
    }
    if (!isValidElement(node)) return;
    const el = node as ReactElement<Props>;
    const props = el.props;
    if (el.type === Fragment || el.type === 'g') {
        drawSvgElements(doc, props.children as ReactNode);
        return;
    }
    if (typeof el.type === 'function') {
        // A hook-free function component of the drawing (none today), drawn as it renders.
        drawSvgElements(doc, (el.type as (p: Props) => ReactNode)(props));
        return;
    }
    switch (el.type) {
        case 'line':
            doc.moveTo(num(props.x1) ?? 0, num(props.y1) ?? 0).lineTo(num(props.x2) ?? 0, num(props.y2) ?? 0);
            paint(doc, { ...props, fill: 'none' });
            return;
        case 'rect': {
            const rx = num(props.rx);
            if (rx) doc.roundedRect(num(props.x) ?? 0, num(props.y) ?? 0, num(props.width) ?? 0, num(props.height) ?? 0, rx);
            else doc.rect(num(props.x) ?? 0, num(props.y) ?? 0, num(props.width) ?? 0, num(props.height) ?? 0);
            paint(doc, props);
            return;
        }
        case 'circle':
            doc.circle(num(props.cx) ?? 0, num(props.cy) ?? 0, num(props.r) ?? 0);
            paint(doc, props);
            return;
        case 'ellipse':
            doc.ellipse(num(props.cx) ?? 0, num(props.cy) ?? 0, num(props.rx) ?? 0, num(props.ry) ?? 0);
            paint(doc, props);
            return;
        case 'path':
            if (typeof props.d === 'string') {
                doc.path(props.d);
                paint(doc, props);
            }
            return;
        case 'polyline':
        case 'polygon': {
            const pts = String(props.points ?? '')
                .trim()
                .split(/[\s,]+/)
                .map(Number);
            if (pts.length < 4 || pts.some((n) => !Number.isFinite(n))) return;
            doc.moveTo(pts[0]!, pts[1]!);
            for (let i = 2; i + 1 < pts.length; i += 2) doc.lineTo(pts[i]!, pts[i + 1]!);
            if (el.type === 'polygon') doc.closePath();
            paint(doc, el.type === 'polyline' ? { ...props, fill: 'none' } : props);
            return;
        }
        case 'text':
            drawText(doc, childText(props.children), props);
            return;
        default:
            return;
    }
}

// ─── The shapes ───────────────────────────────────────────────────────────

function drawSymbol(doc: PDFKit.PDFDocument, props: ElectricalShapeProps, input: ElectricalDrawingInput, lineStyle: LineStyle): void {
    // A multi-line drawing's symbols are drawn with their cores' leads (A34f), as the canvas draws them.
    drawSvgElements(doc, ElectricalSymbolGlyph({ props, terminals: false, lineStyle }));
    drawText(doc, props.designation, { x: 0, y: -4, fontSize: 11, fontWeight: 600 });
    if (props.workItemId) {
        const ref = input.itemRef(props.workItemId);
        drawText(doc, ref ? ref.key : input.words.noAccess, { x: 0, y: electricalSize(props).h + 13, fontSize: 11, fontWeight: 600 });
    }
}

function drawConductor(doc: PDFKit.PDFDocument, props: ConductorShapeProps, place: CorePlace | null): void {
    const pts = conductorPath(props.start, props.end, props.route, place);
    const system = props.system as TerminalSystem;
    const d = pts.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x} ${p.y}`).join(' ');
    doc.path(d);
    paint(doc, { fill: 'none', stroke: 'currentColor', strokeWidth: CONDUCTOR_WEIGHT[system] ?? 2, strokeDasharray: CONDUCTOR_DASH[system], strokeLinecap: 'round', strokeLinejoin: 'round' });
    drawText(doc, props.designation, { ...conductorNamePoint(pts, place), fontSize: 11, fontWeight: 600 });
}

function drawTitleBlock(doc: PDFKit.PDFDocument, props: Record<string, unknown>, words: ElectricalDrawingWords): void {
    const { w, h } = TITLE_BLOCK_SIZE;
    const row = h / TITLE_BLOCK_FIELDS.length;
    doc.rect(0, 0, w, h);
    paint(doc, { fill: PAPER, stroke: 'currentColor', strokeWidth: 1.5 });
    doc.moveTo(TITLE_BLOCK_LABEL_WIDTH, 0).lineTo(TITLE_BLOCK_LABEL_WIDTH, h);
    paint(doc, { stroke: 'currentColor', strokeWidth: 1 });
    TITLE_BLOCK_FIELDS.forEach((field, i) => {
        const y = i * row;
        if (i > 0) {
            doc.moveTo(0, y).lineTo(w, y);
            paint(doc, { stroke: 'currentColor', strokeWidth: 1 });
        }
        drawText(doc, words.titleBlock[field], { x: 8, y: y + row / 2 + 4, fontSize: 11 });
        drawText(doc, cut(text(props[field]), TITLE_BLOCK_SHOWN), { x: TITLE_BLOCK_LABEL_WIDTH + 8, y: y + row / 2 + 4, fontSize: field === 'project' ? 13 : 12, fontWeight: field === 'project' ? 600 : 400 });
    });
}

function drawArrayLayout(doc: PDFKit.PDFDocument, props: ArrayLayoutShapeProps, unitsPerMetre: number | undefined, stringName: (id: string) => string, words: ElectricalDrawingWords): void {
    const boxes = drawnModuleBoxes(props, unitsPerMetre);
    const toScale = arrayLayoutSize(props, unitsPerMetre).toScale;
    for (const b of boxes) {
        const n = props.cells[b.index] ?? 0;
        const stringId = n >= 1 ? props.strings[n - 1] : undefined;
        doc.rect(b.x, b.y, b.w, b.h);
        paint(doc, {
            fill: stringId ? STRING_FILL_COLOURS[(n - 1) % STRING_FILL_COLOURS.length] : PAPER,
            fillOpacity: stringId ? 0.55 : 0.7,
            stroke: 'currentColor',
            strokeWidth: Math.max(0.25, Math.min(1, b.w / 40)),
        });
        const name = stringId ? stringName(stringId) : '';
        const size = Math.min(12, b.w * 0.32, b.h * 0.32);
        if (name && size >= 3) drawText(doc, name, { x: b.x + b.w / 2, y: b.y + b.h / 2 + size / 3, fontSize: size, textAnchor: 'middle' });
    }
    const heading = [props.designation, words.facing(typeof props.tiltDeg === 'number' ? props.tiltDeg : undefined, typeof props.azimuthDeg === 'number' ? props.azimuthDeg : undefined)]
        .filter((t) => t !== '')
        .join(' · ');
    drawText(doc, heading, { x: 0, y: -4, fontSize: 11, fontWeight: 600 });
    if (!toScale) drawText(doc, words.notToScale, { x: 0, y: props.h + 13, fontSize: 11 });
}

function drawTextShape(doc: PDFKit.PDFDocument, props: Record<string, unknown>, lines: string[]): void {
    const size = (TEXT_SIZES[text(props.size)] ?? 24) * (num(props.scale) ?? 1);
    lines.forEach((line, i) => drawText(doc, cut(line, TEXT_LINE_SHOWN), { x: 0, y: (i + 0.8) * size * TEXT_LINE, fontSize: size }));
}

function drawFrame(doc: PDFKit.PDFDocument, props: Record<string, unknown>): void {
    doc.rect(0, 0, num(props.w) ?? 0, num(props.h) ?? 0);
    paint(doc, { stroke: MUTED, strokeWidth: 1 });
    drawText(doc, cut(text(props.name), 80), { x: 0, y: -6, fontSize: 12, fill: MUTED });
}

function drawWorkItem(doc: PDFKit.PDFDocument, props: Record<string, unknown>, input: ElectricalDrawingInput): void {
    doc.roundedRect(0, 0, num(props.w) ?? 0, num(props.h) ?? 0, 6);
    paint(doc, { fill: PAPER, stroke: MUTED, strokeWidth: 1 });
    const ref = input.itemRef(text(props.workItemId));
    if (ref) drawText(doc, ref.key, { x: 10, y: 22, fontSize: 12, fontWeight: 600 });
    drawText(doc, ref ? cut(ref.title, ITEM_TITLE_SHOWN) : input.words.noAccess, { x: 10, y: ref ? 42 : 22, fontSize: 12 });
}

/**
 * A picture PDFKit has opened (`doc.openImage`, which `@types/pdfkit` does not
 * declare): `doc.image` takes it back and embeds it once however often it is drawn.
 */
type OpenedPicture = { width: number; height: number };
const openPicture = (doc: PDFKit.PDFDocument, data: Buffer): OpenedPicture => (doc as unknown as { openImage(src: Buffer): OpenedPicture }).openImage(data);

type ImageProps = { w: number; h: number; crop: { topLeft: Point; bottomRight: Point; isCircle?: boolean } | null; flipX: boolean; flipY: boolean };

/** An underlay at its shape's size: its crop of the picture filling the shape, flipped and faded as the canvas draws it. */
function drawUnderlay(doc: PDFKit.PDFDocument, props: ImageProps, picture: OpenedPicture, opacity: number): void {
    const w = num(props.w) ?? 0;
    const h = num(props.h) ?? 0;
    if (w <= 0 || h <= 0) return;
    const tl = props.crop?.topLeft ?? { x: 0, y: 0 };
    const br = props.crop?.bottomRight ?? { x: 1, y: 1 };
    const cw = br.x - tl.x;
    const ch = br.y - tl.y;
    if (!(cw > 0) || !(ch > 0)) return;
    doc.save();
    if (props.crop?.isCircle) doc.ellipse(w / 2, h / 2, w / 2, h / 2).clip();
    else doc.rect(0, 0, w, h).clip();
    if (props.flipX) doc.transform(-1, 0, 0, 1, w, 0);
    if (props.flipY) doc.transform(1, 0, 0, -1, 0, h);
    const fullW = w / cw;
    const fullH = h / ch;
    if (opacity < 1) doc.fillOpacity(opacity);
    doc.image(picture as unknown as Buffer, -tl.x * fullW, -tl.y * fullH, { width: fullW, height: fullH });
    doc.restore();
}

// ─── The drawing ──────────────────────────────────────────────────────────

/** The shapes the PDF draws, in the order tldraw draws them, each with its page transform; a conductor with its place among its circuit's cores. */
interface PlacedDrawingShape {
    shape: ShapeRecord;
    matrix: Matrix;
    place: CorePlace | null;
}

/**
 * Every drawn shape with its page transform, parents before children and
 * siblings by `index`; an image only when `underlays` names it.
 */
export function placeDrawingShapes(records: readonly CanvasRecord[], underlays: ReadonlySet<string> = new Set()): PlacedDrawingShape[] {
    const shapes = records.filter(isShape);
    const byId = new Map(shapes.map((s) => [s.id, s]));
    const children = new Map<string, ShapeRecord[]>();
    for (const s of shapes) {
        const parent = byId.has(s.parentId) ? s.parentId : 'page';
        children.set(parent, [...(children.get(parent) ?? []), s]);
    }
    const order = (a: ShapeRecord, b: ShapeRecord) => (a.index < b.index ? -1 : a.index > b.index ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    const joined = new Map<string, string[]>();
    for (const r of records) {
        if (r.typeName === 'binding' && r.type === TERMINAL_BINDING_TYPE) joined.set(r.fromId, [...(joined.get(r.fromId) ?? []), r.props.terminalId]);
    }
    const placeOf = (s: ShapeRecord) => (s.type === CONDUCTOR_SHAPE_TYPE ? corePlace((s.props as unknown as ConductorShapeProps).system, joined.get(s.id) ?? []) : null);
    const out: PlacedDrawingShape[] = [];
    const seen = new Set<string>();
    const visit = (parent: string, m: Matrix) => {
        for (const s of [...(children.get(parent) ?? [])].sort(order)) {
            if (seen.has(s.id)) continue;
            seen.add(s.id);
            const matrix = multiply(m, placed(s.x, s.y, s.rotation));
            if (s.type !== IMAGE_SHAPE_TYPE || underlays.has(s.id)) out.push({ shape: s, matrix, place: placeOf(s) });
            visit(s.id, matrix);
        }
    };
    visit('page', IDENTITY);
    return out;
}

/** The page-space bounds of the drawn shapes; `null` when there are none. */
function drawingBounds(placed: readonly PlacedDrawingShape[]): Box | null {
    let box: Box | null = null;
    for (const { shape, matrix, place } of placed) {
        const local = localBox(shape, linesOf, place);
        if (!local) continue;
        for (const corner of [
            { x: local.x0, y: local.y0 },
            { x: local.x1, y: local.y0 },
            { x: local.x0, y: local.y1 },
            { x: local.x1, y: local.y1 },
        ]) {
            const p = apply(matrix, corner);
            box = box ? { x0: Math.min(box.x0, p.x), y0: Math.min(box.y0, p.y), x1: Math.max(box.x1, p.x), y1: Math.max(box.y1, p.y) } : { x0: p.x, y0: p.y, x1: p.x, y1: p.y };
        }
    }
    return box;
}

function linesOf(shape: ShapeRecord): string[] {
    if (shape.type !== 'text') return [];
    try {
        return richTextPlainText((shape.props as { richText: Parameters<typeof richTextPlainText>[0] }).richText).split('\n');
    } catch {
        return [];
    }
}

/** The scale the drawing is drawn at in a space of this size: down to fit, never up; `null` when there is nothing to draw. */
function drawingScale(placed: readonly PlacedDrawingShape[], area: { width: number; height: number }): { bounds: Box; scale: number } | null {
    const bounds = drawingBounds(placed);
    if (!bounds || placed.length === 0) return null;
    const bw = Math.max(bounds.x1 - bounds.x0, 1);
    const bh = Math.max(bounds.y1 - bounds.y0, 1);
    return { bounds, scale: Math.min(1, area.width / bw, area.height / bh) };
}

/** The room of these the drawing is largest in; the first of them where another gives it no more. */
export function roomiest<T extends { width: number; height: number }>(records: readonly CanvasRecord[], underlays: ReadonlySet<string>, first: T, ...others: readonly T[]): T {
    const placed = placeDrawingShapes(records, underlays);
    const scaleIn = (room: T) => drawingScale(placed, room)?.scale ?? 0;
    return others.reduce((best, room) => (scaleIn(room) > scaleIn(best) ? room : best), first);
}

/**
 * The size in pixels an underlay's picture needs to print sharp at `dpi`
 * (the whole picture, so its crop keeps that density), at most `maxEdge` an
 * edge: what the caller re-encodes its preview copy to. The drawing's scale
 * is read for `area`, the most room the drawing could have, so the size is
 * never smaller than the printed one.
 */
export function underlayPixelSizes(
    records: readonly CanvasRecord[],
    underlays: ReadonlySet<string>,
    area: { width: number; height: number },
    opts: { dpi: number; maxEdge: number },
): Map<string, { width: number; height: number }> {
    const placed = placeDrawingShapes(records, underlays);
    const fit = drawingScale(placed, area);
    const out = new Map<string, { width: number; height: number }>();
    if (!fit) return out;
    for (const { shape, matrix } of placed) {
        if (shape.type !== IMAGE_SHAPE_TYPE) continue;
        const p = shape.props as unknown as ImageProps;
        const cw = p.crop ? p.crop.bottomRight.x - p.crop.topLeft.x : 1;
        const ch = p.crop ? p.crop.bottomRight.y - p.crop.topLeft.y : 1;
        // The page transform's own scale (a frame's child is not scaled in tldraw, so this is 1; kept honest).
        const k = Math.hypot(matrix[0], matrix[1]) * fit.scale;
        const px = (v: number) => Math.max(1, Math.min(opts.maxEdge, Math.ceil(((v * k) / 72) * opts.dpi)));
        out.set(shape.id, { width: px((num(p.w) ?? 0) / (cw > 0 ? cw : 1)), height: px((num(p.h) ?? 0) / (ch > 0 ? ch : 1)) });
    }
    return out;
}

/**
 * Draw the drawing into the rectangle `(x, y, width, height)` of the current
 * page, scaled down to fit (never up), centred across: the underlays first,
 * behind everything else, then every other shape in its
 * order. Returns the height it took and the scale, or `null` when there is
 * nothing to draw.
 */
export function drawElectricalDrawing(doc: PDFKit.PDFDocument, input: ElectricalDrawingInput, area: { x: number; y: number; width: number; height: number }): { height: number; scale: number } | null {
    const underlays = input.underlays ?? new Map<string, DrawingUnderlayImage>();
    const shapes = placeDrawingShapes(input.records, new Set(underlays.keys()));
    const fit = drawingScale(shapes, area);
    if (!fit) return null;
    const { bounds, scale } = fit;
    const bw = Math.max(bounds.x1 - bounds.x0, 1);
    const bh = Math.max(bounds.y1 - bounds.y0, 1);
    const left = area.x + (area.width - bw * scale) / 2;
    const meta = input.records.find((r) => r.typeName === 'document')?.meta;
    const unitsPerMetre = canvasScaleOf(meta).unitsPerMetre;
    const lineStyle = lineStyleOf(meta);
    const designations = new Map(
        shapes.filter((p) => p.shape.type === ELECTRICAL_SHAPE_TYPE).map((p) => [p.shape.id, text((p.shape.props as Record<string, unknown>).designation)]),
    );
    const { x: savedX, y: savedY } = doc;
    doc.save();
    doc.rect(area.x, area.y, area.width, bh * scale).clip();
    doc.translate(left, area.y);
    doc.scale(scale);
    doc.translate(-bounds.x0, -bounds.y0);
    // One embedded picture per attachment, however many shapes draw it.
    const pictures = new Map<string, OpenedPicture>();
    const pictureOf = (image: DrawingUnderlayImage) => {
        const known = pictures.get(image.attachmentId);
        if (known) return known;
        const opened = openPicture(doc, image.data);
        pictures.set(image.attachmentId, opened);
        return opened;
    };
    const behind = shapes.filter((p) => p.shape.type === IMAGE_SHAPE_TYPE);
    const rest = shapes.filter((p) => p.shape.type !== IMAGE_SHAPE_TYPE);
    for (const { shape, matrix, place } of [...behind, ...rest]) {
        const props = shape.props as Record<string, unknown>;
        doc.save();
        doc.transform(...matrix);
        switch (shape.type) {
            case IMAGE_SHAPE_TYPE: {
                const image = underlays.get(shape.id);
                if (image) drawUnderlay(doc, props as unknown as ImageProps, pictureOf(image), typeof shape.opacity === 'number' ? Math.max(0, Math.min(1, shape.opacity)) : 1);
                break;
            }
            case ELECTRICAL_SHAPE_TYPE:
                drawSymbol(doc, props as unknown as ElectricalShapeProps, input, lineStyle);
                break;
            case CONDUCTOR_SHAPE_TYPE:
                drawConductor(doc, props as unknown as ConductorShapeProps, place);
                break;
            case TITLE_BLOCK_SHAPE_TYPE:
                drawTitleBlock(doc, props, input.words);
                break;
            case ARRAY_LAYOUT_SHAPE_TYPE:
                drawArrayLayout(doc, props as unknown as ArrayLayoutShapeProps, unitsPerMetre, (id) => designations.get(id) ?? '', input.words);
                break;
            case 'text':
                drawTextShape(doc, props, linesOf(shape));
                break;
            case 'frame':
                drawFrame(doc, props);
                break;
            case WORK_ITEM_SHAPE_TYPE:
                drawWorkItem(doc, props, input);
                break;
            default:
                break;
        }
        doc.restore();
    }
    doc.restore();
    doc.x = savedX;
    doc.y = savedY;
    doc.font(FONT.regular).fillColor(INK);
    return { height: bh * scale, scale };
}
