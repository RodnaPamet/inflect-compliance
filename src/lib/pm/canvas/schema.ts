/**
 * The canvas schema: the records a canvas may hold, shared by the browser and
 * the collaboration server (Islestone module A29a, A30a, A32h, A34d; Islestone's
 * `src/lib/canvas/schema.ts`, sub-phases 4.2b, 4.2c and 4.6a to 4.6h, same
 * licensor; its ADR 0016 §2, §3 and §10, owner decisions 387 to 389, 392, 401,
 * 413 and 505).
 *
 * The module's own allowlist, written with Zod: no tldraw code, so the
 * collaboration server and the worker image hold none
 * (`tests/guards/pm-canvas-editor-single-seam.test.ts`). It mirrors the record
 * shapes tldraw 3.15.6 writes (`@tldraw/tlschema`), narrowed:
 *
 *   - Record types: the `document`, one `page` (tldraw's page record; a canvas
 *     has one, `maxPages: 1`), shapes, and `binding` of type `arrow` (a
 *     connector's attachment) or `islestone-terminal` (a conductor's end on a
 *     terminal) and, since revision 4 (A32h), an image's `asset`, which names
 *     one embedded file of the canvas. Never a camera, an instance, a pointer or
 *     a presence record: those stay in the person's own session (presence goes
 *     through awareness, decision 390).
 *   - Shape kinds (decision 388): `text`, `note` (shown as Sticky), `geo`,
 *     `frame`, `arrow` (shown as Connector), `draw` (freehand), `line` and,
 *     since revision 2 (A30a), `workItem`: a work item's id and the shape's
 *     size, nothing else, so a canvas never holds what an item says; since
 *     revision 4 (A32h) `image`, by its asset. Not `video`, `embed`,
 *     `bookmark`, `highlight` or `group`: nothing on a canvas fetches from
 *     another host.
 *   - Props: every kind's props by name, strict (an unknown prop refuses the
 *     record); positions and sizes finite within ±10,000,000; styles from
 *     tldraw's own closed lists; `meta` empty but the document record's, which
 *     may hold a drawing's own settings (below).
 *   - Text: tldraw's rich text (Tiptap JSON) restricted to paragraphs, hard
 *     breaks, bullet and ordered lists nested at most three deep (decision
 *     505), bold, italic, code, highlight and links whose target passes the
 *     pages' rule (`isAllowedPageUri`: `http`, `https`, `mailto`, `tel`, a
 *     path); a shape's `url` the same rule within tldraw's own `linkUrl`, which
 *     refuses `tel` (`isAllowedCanvasUrl`); at most 2,000 characters of text
 *     per shape (decision 389).
 *
 * A record that does not parse is refused whole: the browser does not apply it
 * (`yjs-binding.ts`), the store path drops and counts it (`projection.ts`).
 * Content from a client is untrusted (Islestone's ADR 0005 §6.7): a forged
 * `javascript:` link never reaches a projection or the renderer.
 *
 * Shape sets per canvas kind (decision 401): every shape stays registered
 * whatever the kind, so a canvas renders anywhere; a kind decides what the
 * toolbar offers and what the store path and the browser's binding admit
 * (`CANVAS_KIND_SHAPES`, `CANVAS_KIND_BINDINGS`). A canvas's kind is
 * `Page.canvasKind` (`kind.ts`). An electrical design holds symbols, conductors
 * and the terminal bindings that join them, title blocks and array layouts, with
 * text, frames, work item shapes and images; their props come from one table
 * (`src/lib/pm/electrical/spec.ts`, `array-layout-spec.ts`), as do the settings
 * the document record's `meta` may hold: the design basis, the bill of
 * materials' margin, the scale and the line style.
 *
 * `CANVAS_SCHEMA_REVISION` is `PageContent.schemaRevision` for a canvas, and
 * travels in the document's `meta` map beside tldraw's own store schema; a
 * change to the allowlist raises it and adds a step to `schema-upgrade.ts`.
 * Client-safe and pure.
 */
import { z } from 'zod';

import { ARRAY_LAYOUT_SHAPE_TYPE, arrayLayoutPropsSchema, type ArrayLayoutShapeProps } from '@/lib/pm/electrical/array-layout-spec';
import {
    canvasDocumentMetaSchema,
    CONDUCTOR_SHAPE_TYPE,
    conductorPropsSchema,
    ELECTRICAL_SHAPE_TYPE,
    electricalPropsSchema,
    electricalText,
    TERMINAL_BINDING_TYPE,
    terminalBindingPropsSchema,
    TITLE_BLOCK_SHAPE_TYPE,
    titleBlockPropsSchema,
    titleBlockText,
    type ConductorShapeProps,
    type ElectricalShapeProps,
    type TitleBlockShapeProps,
} from '@/lib/pm/electrical/spec';
import { IMAGE_CONTENT_TYPES } from '@/lib/pm/files/attachments';
import { isAllowedPageUri } from '@/lib/pm/link-uri';
import { isRefId } from '@/lib/pm/ref-id';

import type { CanvasKind } from './kind';

export { CANVAS_KINDS, canvasKindOf, type CanvasKind } from './kind';

/**
 * The canvas schema's revision (`PageContent.schemaRevision` of a canvas): 1,
 * the whiteboard's shapes; 2, the work item shape; 3, an electrical design's
 * shapes, its terminal bindings and the document record's settings; 4, images; 5,
 * the library entry an array layout's module was copied from (#6913). The
 * collaboration server carries a stored document to it when it loads it
 * (`schema-upgrade.ts`).
 */
export const CANVAS_SCHEMA_REVISION = 5;

/** The Yjs document's two maps (Islestone's ADR 0016 §3): one entry per record, and the schema. */
export const CANVAS_RECORDS_MAP = 'records';
export const CANVAS_META_MAP = 'meta';
/** The `meta` keys: tldraw's serialised store schema, and the module's revision. */
export const CANVAS_META_TLDRAW_SCHEMA = 'tldrawSchema';
export const CANVAS_META_REVISION = 'revision';

/** The caps (decision 389), beside the page's own 4 MB state and 1 MB message (`../collab/limits.ts`). A work item shape counts among the shapes too. */
export const CANVAS_LIMITS = {
    shapes: 2_000,
    bindings: 4_000,
    workItemShapes: 500,
    textPerShape: 2_000,
} as const;
/** How deep lists in a shape's text may nest: a list inside a list inside a list (decision 505). */
export const CANVAS_LIST_DEPTH = 3;
export type CanvasCap = 'shapes' | 'bindings' | 'workItemShapes';

/** The work item shape's tldraw type (A30a). */
export const WORK_ITEM_SHAPE_TYPE = 'workItem';
/** tldraw's own image shape (A32h): it draws one embedded file of the canvas. */
export const IMAGE_SHAPE_TYPE = 'image';
/**
 * How an asset names its file in the stored document (A32h; Islestone's ADR 0005
 * §6.7): `islestone-file:<attachment id>`, never a URL or a `data:` URI.
 */
export const CANVAS_FILE_SRC_PREFIX = 'islestone-file:';
/**
 * The same reference in tldraw's store, whose validator takes only `http:`,
 * `https:`, `data:` and `asset:`. The last names no network address, so the
 * binding writes that one there (`canvasRecordForStore`, `canvasRecordForDoc`).
 */
export const CANVAS_STORE_SRC_PREFIX = 'asset:';

/** The tldraw shape types the schema knows (all registered whatever the kind, decision 401). */
export const CANVAS_SHAPE_TYPES = [
    'text', 'note', 'geo', 'frame', 'arrow', 'draw', 'line', WORK_ITEM_SHAPE_TYPE,
    ELECTRICAL_SHAPE_TYPE, CONDUCTOR_SHAPE_TYPE, TITLE_BLOCK_SHAPE_TYPE, ARRAY_LAYOUT_SHAPE_TYPE,
    IMAGE_SHAPE_TYPE,
] as const;
export type CanvasShapeType = (typeof CANVAS_SHAPE_TYPES)[number];
/** The binding types: a connector's, and a conductor end's (A34d). */
export const CANVAS_BINDING_TYPES = ['arrow', TERMINAL_BINDING_TYPE] as const;
export type CanvasBindingType = (typeof CANVAS_BINDING_TYPES)[number];

/** The shapes each canvas kind admits on store and in the browser's binding, and offers on its toolbar (decision 401). */
export const CANVAS_KIND_SHAPES: Record<CanvasKind, readonly CanvasShapeType[]> = {
    whiteboard: ['text', 'note', 'geo', 'frame', 'arrow', 'draw', 'line', WORK_ITEM_SHAPE_TYPE, IMAGE_SHAPE_TYPE],
    electricalDesign: ['text', 'frame', WORK_ITEM_SHAPE_TYPE, ELECTRICAL_SHAPE_TYPE, CONDUCTOR_SHAPE_TYPE, TITLE_BLOCK_SHAPE_TYPE, ARRAY_LAYOUT_SHAPE_TYPE, IMAGE_SHAPE_TYPE],
};
/** The bindings each kind admits: a whiteboard's connectors, an electrical design's conductor ends. */
export const CANVAS_KIND_BINDINGS: Record<CanvasKind, readonly CanvasBindingType[]> = {
    whiteboard: ['arrow'],
    electricalDesign: [TERMINAL_BINDING_TYPE],
};
/** Whether `kind` admits a shape or binding record, by its `typeName` and `type`; other records are every kind's. */
export function kindAdmits(kind: CanvasKind, record: { typeName?: unknown; type?: unknown }): boolean {
    if (record.typeName === 'shape') return (CANVAS_KIND_SHAPES[kind] as readonly unknown[]).includes(record.type);
    if (record.typeName === 'binding') return (CANVAS_KIND_BINDINGS[kind] as readonly unknown[]).includes(record.type);
    return true;
}

// ─── Primitives ───────────────────────────────────────────────────────────

const BOUND = 10_000_000;
/** A finite coordinate within ±10,000,000 (`z.number` refuses NaN and the infinities). */
const coord = z.number().gte(-BOUND).lte(BOUND);
/** tldraw's `nonZeroNumber`: a size, more than zero. */
const size = z.number().gt(0).lte(BOUND);
/** tldraw's `positiveNumber`: zero or more. */
const nonNegative = z.number().gte(0).lte(BOUND);
const scale = z.number().gt(0).lte(1_000);
const opacity = z.number().gte(0).lte(1);
const rotation = z.number().gte(-10_000).lte(10_000);

const ID_TAIL = '[A-Za-z0-9_-]{1,64}';
const idOf = (prefix: string) => z.string().regex(new RegExp(`^${prefix}:${ID_TAIL}$`));
export const shapeId = idOf('shape');
export const bindingId = idOf('binding');
export const pageId = idOf('page');
export const assetId = idOf('asset');
const parentId = z.string().regex(new RegExp(`^(?:page|shape):${ID_TAIL}$`));
/** A work item's id as a shape holds it: the form the refs read takes (`parseRefIds`). */
const workItemId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
/** A fractional index key (tldraw's `IndexKey`): letters and digits, bounded. */
const indexKey = z.string().regex(/^[A-Za-z][0-9A-Za-z]{0,127}$/);
/** A record carrying a `meta` the module does not write is refused; only the document record's holds anything. */
const emptyMeta = z.object({}).strict();
const vec = z.object({ x: coord, y: coord, z: coord.optional() }).strict();

/** tldraw 3.15.6's style values (`@tldraw/tlschema` `styles/`). */
const COLOURS = ['black', 'grey', 'light-violet', 'violet', 'blue', 'light-blue', 'yellow', 'orange', 'green', 'light-green', 'light-red', 'red', 'white'] as const;
const colour = z.enum(COLOURS);
const dash = z.enum(['draw', 'solid', 'dashed', 'dotted']);
const fill = z.enum(['none', 'semi', 'solid', 'pattern', 'fill']);
const font = z.enum(['draw', 'sans', 'serif', 'mono']);
const horizontalAlign = z.enum(['start', 'middle', 'end', 'start-legacy', 'end-legacy', 'middle-legacy']);
const verticalAlign = z.enum(['start', 'middle', 'end']);
const textAlign = z.enum(['start', 'middle', 'end']);
const sizeStyle = z.enum(['s', 'm', 'l', 'xl']);
const geo = z.enum([
    'cloud', 'rectangle', 'ellipse', 'triangle', 'diamond', 'pentagon', 'hexagon', 'octagon', 'star', 'rhombus', 'rhombus-2',
    'oval', 'trapezoid', 'arrow-right', 'arrow-left', 'arrow-up', 'arrow-down', 'x-box', 'check-box', 'heart',
]);
const ARROWHEADS = ['arrow', 'triangle', 'square', 'dot', 'pipe', 'diamond', 'inverted', 'bar', 'none'] as const;

/**
 * A link target a shape may hold: the pages' rule (`isAllowedPageUri`) within
 * tldraw's own `linkUrl` (`http`, `https`, `mailto` or a path; empty is none).
 */
export function isAllowedCanvasUrl(raw: string): boolean {
    if (raw === '') return true;
    if (!isAllowedPageUri(raw)) return false;
    return !/^tel:/i.test(raw.trim());
}
const url = z.string().max(2_048).refine(isAllowedCanvasUrl);

// ─── Rich text ────────────────────────────────────────────────────────────

const noAttrs = z.object({}).strict().optional();
const markSchema = z.discriminatedUnion('type', [
    z.object({ type: z.literal('bold'), attrs: noAttrs }).strict(),
    z.object({ type: z.literal('italic'), attrs: noAttrs }).strict(),
    z.object({ type: z.literal('code'), attrs: noAttrs }).strict(),
    z.object({ type: z.literal('highlight'), attrs: noAttrs }).strict(),
    z.object({
        type: z.literal('link'),
        attrs: z.object({
            // The pages' rule (`http`, `https`, `mailto`, `tel`, the app's own paths): tldraw does not validate a mark.
            href: z.string().max(2_048).refine((href) => href !== '' && isAllowedPageUri(href)),
            target: z.string().max(16).nullable().optional(),
            rel: z.string().max(64).nullable().optional(),
            class: z.string().max(64).nullable().optional(),
        }).strict(),
    }).strict(),
]);
const marks = z.array(markSchema).max(5).optional();
const inline = z.discriminatedUnion('type', [
    z.object({ type: z.literal('text'), text: z.string().min(1).max(CANVAS_LIMITS.textPerShape), marks }).strict(),
    z.object({ type: z.literal('hardBreak'), marks }).strict(),
]);
const paragraph = z.object({
    type: z.literal('paragraph'),
    attrs: z.object({ dir: z.enum(['auto', 'ltr', 'rtl']).optional() }).strict().optional(),
    content: z.array(inline).max(CANVAS_LIMITS.textPerShape).optional(),
}).strict();
type CanvasParagraph = z.infer<typeof paragraph>;

/**
 * Lists (decision 505): tldraw 3.15.6's Tiptap 2 bullet and ordered
 * lists of list items, each item a paragraph then paragraphs or lists
 * (Tiptap's `paragraph block*`), nested at most `CANVAS_LIST_DEPTH` lists
 * deep. Built level by level, so a deeper list has no schema to parse it.
 */
export type CanvasListItem = { type: 'listItem'; content: [CanvasParagraph, ...CanvasBlock[]] };
export type CanvasList =
    | { type: 'bulletList'; content: CanvasListItem[] }
    | { type: 'orderedList'; attrs?: { start?: number; type?: string | null }; content: CanvasListItem[] };
export type CanvasBlock = CanvasParagraph | CanvasList;

function listsAtLevel(level: number): z.ZodType<CanvasList> {
    const deeper: z.ZodType<CanvasBlock> = level < CANVAS_LIST_DEPTH ? z.union([paragraph, listsAtLevel(level + 1)]) : paragraph;
    const item = z.object({
        type: z.literal('listItem'),
        // A paragraph first, then paragraphs or deeper lists. An array with a
        // refinement, not `z.tuple(…, rest)`: the tuple pulls Zod's classic
        // tuple into the shared Zod chunk every route loads (+381 gzip bytes).
        content: z.array(deeper).min(1).max(CANVAS_LIMITS.textPerShape).refine((c) => c[0]?.type === 'paragraph'),
    }).strict();
    const items = z.array(item).min(1).max(CANVAS_LIMITS.textPerShape);
    return z.union([
        z.object({ type: z.literal('bulletList'), content: items }).strict(),
        z.object({
            type: z.literal('orderedList'),
            attrs: z.object({
                start: z.number().int().min(0).max(1_000_000).optional(),
                // Tiptap 2's list-style attribute; tldraw's editor writes `null`.
                type: z.enum(['1', 'a', 'A', 'i', 'I']).nullable().optional(),
            }).strict().optional(),
            content: items,
        }).strict(),
    ]) as unknown as z.ZodType<CanvasList>;
}
const block = z.union([paragraph, listsAtLevel(1)]);
const richTextDoc = z.object({
    type: z.literal('doc'),
    attrs: noAttrs,
    content: z.array(block).max(CANVAS_LIMITS.textPerShape),
}).strict();
export type CanvasRichText = { type: 'doc'; attrs?: Record<string, never>; content: CanvasBlock[] };

function paragraphText(p: CanvasParagraph): string {
    return (p.content ?? []).map((n) => (n.type === 'text' ? n.text : '\n')).join('');
}
/** Every line of a block: a paragraph's, or each list item's, `marked` with its bullet or number and indented two spaces a level. */
function blockLines(b: CanvasBlock, marked: boolean, indent: string): string[] {
    if (b.type === 'paragraph') return [indent + paragraphText(b)];
    const out: string[] = [];
    const start = b.type === 'orderedList' ? (b.attrs?.start ?? 1) : 1;
    b.content.forEach((item, n) => {
        const [first, ...rest] = item.content;
        const marker = !marked ? '' : b.type === 'bulletList' ? '- ' : `${start + n}. `;
        out.push(indent + marker + paragraphText(first));
        const inner = marked ? `${indent}  ` : indent;
        for (const child of rest) out.push(...blockLines(child, marked, inner));
    });
    return out;
}

/**
 * A rich text's plain text, the projection's and the fallback's (decision
 * 505): paragraphs on their own lines, a hard break a line break, and each
 * list item on its own line with its bullet (`- `) or number (`1. `),
 * indented two spaces for each level it is nested.
 */
export function richTextPlainText(doc: CanvasRichText): string {
    return doc.content.flatMap((b) => blockLines(b, true, '')).join('\n');
}
/** The characters a shape's text holds, the cap's count: its lines without list markers or indentation. */
export function richTextLength(doc: CanvasRichText): number {
    return doc.content.flatMap((b) => blockLines(b, false, '')).join('\n').length;
}
/** Rich text bounded by the per-shape text cap (decision 389), lists included. */
const richText = richTextDoc.refine((doc) => richTextLength(doc as CanvasRichText) <= CANVAS_LIMITS.textPerShape);
const plainShapeText = z.string().max(CANVAS_LIMITS.textPerShape);

// ─── Records ──────────────────────────────────────────────────────────────

const shapeBase = {
    id: shapeId,
    typeName: z.literal('shape'),
    x: coord,
    y: coord,
    rotation,
    index: indexKey,
    parentId,
    isLocked: z.boolean(),
    opacity,
    meta: emptyMeta,
};

const MAX_DRAW_SEGMENTS = 500;
const MAX_DRAW_POINTS = 20_000;
const MAX_LINE_POINTS = 1_000;

const shapeProps = {
    text: z.object({
        color: colour, size: sizeStyle, font, textAlign, w: size, richText, scale, autoSize: z.boolean(),
    }).strict(),
    note: z.object({
        color: colour, labelColor: colour, size: sizeStyle, font, fontSizeAdjustment: nonNegative, align: horizontalAlign,
        verticalAlign, growY: nonNegative, url, richText, scale,
    }).strict(),
    geo: z.object({
        geo, dash, url, w: size, h: size, growY: nonNegative, scale, labelColor: colour, color: colour, fill, size: sizeStyle,
        font, align: horizontalAlign, verticalAlign, richText,
    }).strict(),
    frame: z.object({ w: size, h: size, name: plainShapeText, color: colour }).strict(),
    arrow: z.object({
        kind: z.enum(['arc', 'elbow']), labelColor: colour, color: colour, fill, dash, size: sizeStyle,
        arrowheadStart: z.enum(ARROWHEADS), arrowheadEnd: z.enum(ARROWHEADS), font, start: vec, end: vec, bend: coord,
        text: plainShapeText, labelPosition: coord, scale, elbowMidPoint: coord,
    }).strict(),
    draw: z.object({
        color: colour, fill, dash, size: sizeStyle,
        segments: z
            .array(z.object({ type: z.enum(['free', 'straight']), points: z.array(vec).max(MAX_DRAW_POINTS) }).strict())
            .max(MAX_DRAW_SEGMENTS)
            .refine((segments) => segments.reduce((n, s) => n + s.points.length, 0) <= MAX_DRAW_POINTS),
        isComplete: z.boolean(), isClosed: z.boolean(), isPen: z.boolean(), scale,
    }).strict(),
    line: z.object({
        color: colour, dash, size: sizeStyle, spline: z.enum(['cubic', 'line']),
        points: z
            .record(z.string().max(128), z.object({ id: z.string().max(128), index: indexKey, x: coord, y: coord }).strict())
            .refine((points) => Object.keys(points).length <= MAX_LINE_POINTS && Object.entries(points).every(([k, p]) => k === p.id)),
        scale,
    }).strict(),
    workItem: z.object({ workItemId, w: size, h: size }).strict(),
    // An electrical design's own (A34d): each from the electrical spec's tables.
    [ELECTRICAL_SHAPE_TYPE]: electricalPropsSchema,
    [CONDUCTOR_SHAPE_TYPE]: conductorPropsSchema,
    [TITLE_BLOCK_SHAPE_TYPE]: titleBlockPropsSchema,
    [ARRAY_LAYOUT_SHAPE_TYPE]: arrayLayoutPropsSchema,
    // tldraw's image shape (A32h): its asset by id, and no address of its own (`url` is tldraw's "open this link").
    image: z.object({
        w: size, h: size, playing: z.boolean(), url: z.literal(''), assetId,
        crop: z.object({ topLeft: vec, bottomRight: vec, isCircle: z.boolean().optional() }).strict().nullable(),
        flipX: z.boolean(), flipY: z.boolean(), altText: z.string().max(500),
    }).strict(),
} as const satisfies Record<CanvasShapeType, z.ZodType>;

const shapeRecord = z.discriminatedUnion('type', [
    z.object({ ...shapeBase, type: z.literal('text'), props: shapeProps.text }).strict(),
    z.object({ ...shapeBase, type: z.literal('note'), props: shapeProps.note }).strict(),
    z.object({ ...shapeBase, type: z.literal('geo'), props: shapeProps.geo }).strict(),
    z.object({ ...shapeBase, type: z.literal('frame'), props: shapeProps.frame }).strict(),
    z.object({ ...shapeBase, type: z.literal('arrow'), props: shapeProps.arrow }).strict(),
    z.object({ ...shapeBase, type: z.literal('draw'), props: shapeProps.draw }).strict(),
    z.object({ ...shapeBase, type: z.literal('line'), props: shapeProps.line }).strict(),
    z.object({ ...shapeBase, type: z.literal(WORK_ITEM_SHAPE_TYPE), props: shapeProps.workItem }).strict(),
    z.object({ ...shapeBase, type: z.literal(ELECTRICAL_SHAPE_TYPE), props: shapeProps[ELECTRICAL_SHAPE_TYPE] }).strict(),
    z.object({ ...shapeBase, type: z.literal(CONDUCTOR_SHAPE_TYPE), props: shapeProps[CONDUCTOR_SHAPE_TYPE] }).strict(),
    z.object({ ...shapeBase, type: z.literal(TITLE_BLOCK_SHAPE_TYPE), props: shapeProps[TITLE_BLOCK_SHAPE_TYPE] }).strict(),
    z.object({ ...shapeBase, type: z.literal(ARRAY_LAYOUT_SHAPE_TYPE), props: shapeProps[ARRAY_LAYOUT_SHAPE_TYPE] }).strict(),
    z.object({ ...shapeBase, type: z.literal(IMAGE_SHAPE_TYPE), props: shapeProps.image }).strict(),
]);

/** The embedded file a stored asset `src` names, or `null` for anything else (a URL, a `data:` URI, tldraw's own form). */
export function canvasAttachmentIdOf(src: unknown): string | null {
    if (typeof src !== 'string' || !src.startsWith(CANVAS_FILE_SRC_PREFIX)) return null;
    const id = src.slice(CANVAS_FILE_SRC_PREFIX.length);
    return isRefId(id) ? id : null;
}

/**
 * An image's asset (A32h): the file it names and the picture's dimensions. No
 * file name (the file's row holds it, encrypted), no URL and no bytes.
 */
const assetRecord = z.object({
    id: assetId,
    typeName: z.literal('asset'),
    type: z.literal(IMAGE_SHAPE_TYPE),
    props: z.object({
        w: size,
        h: size,
        name: z.literal(''),
        isAnimated: z.boolean(),
        mimeType: z.enum(IMAGE_CONTENT_TYPES).nullable(),
        src: z.string().refine((src) => canvasAttachmentIdOf(src) !== null),
        fileSize: nonNegative.optional(),
    }).strict(),
    meta: emptyMeta,
}).strict();

function withSrc<T>(record: T, from: string, to: string): T {
    const asset = record as { typeName?: unknown; props?: { src?: unknown } } | null;
    const src = asset?.typeName === 'asset' ? asset.props?.src : undefined;
    return typeof src === 'string' && src.startsWith(from) ? ({ ...record, props: { ...asset!.props, src: to + src.slice(from.length) } } as T) : record;
}
/** A document record as tldraw's store takes it, and back: only an asset's `src` differs. */
export const canvasRecordForStore = <T>(record: T): T => withSrc(record, CANVAS_FILE_SRC_PREFIX, CANVAS_STORE_SRC_PREFIX);
export const canvasRecordForDoc = <T>(record: T): T => withSrc(record, CANVAS_STORE_SRC_PREFIX, CANVAS_FILE_SRC_PREFIX);

const bindingBase = { id: bindingId, typeName: z.literal('binding'), fromId: shapeId, toId: shapeId, meta: emptyMeta };
const bindingRecord = z.discriminatedUnion('type', [
    z.object({
        ...bindingBase,
        type: z.literal('arrow'),
        props: z.object({
            terminal: z.enum(['start', 'end']),
            normalizedAnchor: vec,
            isExact: z.boolean(),
            isPrecise: z.boolean(),
            snap: z.enum(['center', 'edge-point', 'edge', 'none']),
        }).strict(),
    }).strict(),
    // A conductor's end on a symbol's terminal (A34d): which end, which terminal, nothing else.
    z.object({ ...bindingBase, type: z.literal(TERMINAL_BINDING_TYPE), props: terminalBindingPropsSchema }).strict(),
]);

const documentRecord = z.object({
    id: z.literal('document:document'),
    typeName: z.literal('document'),
    gridSize: z.number().gt(0).lte(1_000),
    name: z.string().max(200),
    // Empty, or an electrical design's settings (A34d): its design basis, margin, scale and line style.
    meta: canvasDocumentMetaSchema,
}).strict();

const pageRecord = z.object({
    id: pageId,
    typeName: z.literal('page'),
    name: z.string().max(200),
    index: indexKey,
    meta: emptyMeta,
}).strict();

export type CanvasShapeRecord = z.infer<typeof shapeRecord>;
export type CanvasBindingRecord = z.infer<typeof bindingRecord>;
export type CanvasDocumentRecord = z.infer<typeof documentRecord>;
export type CanvasPageRecord = z.infer<typeof pageRecord>;
export type CanvasAssetRecord = z.infer<typeof assetRecord>;
export type CanvasRecord = CanvasShapeRecord | CanvasBindingRecord | CanvasDocumentRecord | CanvasPageRecord | CanvasAssetRecord;

/** Why a record was refused, counted (`pm.canvas.records_refused`), never with its content. */
export type CanvasRecordRefusal = 'type' | 'invalid';

/** The record types the schema allows (`typeName`). */
export const CANVAS_RECORD_TYPES = ['document', 'page', 'asset', 'shape', 'binding'] as const;

/**
 * Parse one record through the allowlist: the record, or why it was refused
 * (`type`: a record type or shape kind the schema does not hold; `invalid`:
 * a prop missing, unknown or out of bounds, a link outside the rule, text past
 * the cap). Never throws.
 */
export function parseCanvasRecord(value: unknown): { ok: true; record: CanvasRecord } | { ok: false; reason: CanvasRecordRefusal } {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return { ok: false, reason: 'invalid' };
    const typeName = (value as { typeName?: unknown }).typeName;
    let parsed;
    switch (typeName) {
        case 'document':
            parsed = documentRecord.safeParse(value);
            break;
        case 'page':
            parsed = pageRecord.safeParse(value);
            break;
        case 'asset':
            // Images only: a video or a bookmark is no asset here.
            if ((value as { type?: unknown }).type !== IMAGE_SHAPE_TYPE) return { ok: false, reason: 'type' };
            parsed = assetRecord.safeParse(value);
            break;
        case 'binding': {
            const type = (value as { type?: unknown }).type;
            if (typeof type !== 'string' || !(CANVAS_BINDING_TYPES as readonly string[]).includes(type)) return { ok: false, reason: 'type' };
            parsed = bindingRecord.safeParse(value);
            break;
        }
        case 'shape': {
            const type = (value as { type?: unknown }).type;
            if (typeof type !== 'string' || !(CANVAS_SHAPE_TYPES as readonly string[]).includes(type)) return { ok: false, reason: 'type' };
            parsed = shapeRecord.safeParse(value);
            break;
        }
        default:
            return { ok: false, reason: 'type' };
    }
    return parsed.success ? { ok: true, record: parsed.data as CanvasRecord } : { ok: false, reason: 'invalid' };
}

/**
 * A shape record's text: its rich text, a connector's label, a frame's name, a
 * symbol's designation and model, a conductor's or an array layout's designation,
 * and a title block's project, site and revision, never its designer's name.
 */
export function shapeText(record: CanvasShapeRecord): string {
    switch (record.type) {
        case 'text':
        case 'note':
        case 'geo':
            return richTextPlainText(record.props.richText);
        case 'frame':
            return record.props.name;
        case 'arrow':
            return record.props.text;
        case ELECTRICAL_SHAPE_TYPE:
            return electricalText(record.props as ElectricalShapeProps);
        case CONDUCTOR_SHAPE_TYPE:
            return (record.props as ConductorShapeProps).designation;
        case TITLE_BLOCK_SHAPE_TYPE:
            return titleBlockText(record.props as TitleBlockShapeProps);
        case ARRAY_LAYOUT_SHAPE_TYPE:
            return (record.props as ArrayLayoutShapeProps).designation;
        // A work item shape says nothing of its own: its title is the item's, read for each reader.
        default:
            return '';
    }
}

// ─── The work item shape (A30a) ───────────────────────────────────────────

/** The size a new work item shape has. */
export const WORK_ITEM_SHAPE_SIZE = { w: 240, h: 96 } as const;

/** A tldraw prop validator (`{ validate }`) over a schema of this file, so both sides take the same values. */
function validatorOf<T>(schema: z.ZodType<T>, what: string): { validate(value: unknown): T } {
    return {
        validate(value) {
            const parsed = schema.safeParse(value);
            if (!parsed.success) throw new Error(`Expected ${what}`);
            return parsed.data;
        },
    };
}

/**
 * The work item shape's props as tldraw validates them: the editor registers
 * them on its shape util and the tests on their headless store, so the record
 * tldraw takes is the record this schema takes.
 */
export const WORK_ITEM_SHAPE_PROPS = {
    workItemId: validatorOf(workItemId, 'a work item id'),
    w: validatorOf(size, 'a width'),
    h: validatorOf(size, 'a height'),
} as const;
export type WorkItemShapeProps = { workItemId: string; w: number; h: number };

/** The shapes that are the module's own, not tldraw's. */
const OWN_SHAPES: ReadonlySet<string> = new Set([WORK_ITEM_SHAPE_TYPE, ELECTRICAL_SHAPE_TYPE, CONDUCTOR_SHAPE_TYPE, TITLE_BLOCK_SHAPE_TYPE, ARRAY_LAYOUT_SHAPE_TYPE]);
/** Whether a shape of one of the module's own types has that type's props; any other shape's are tldraw's to judge. */
export const ownPropsHold = (type: string, props: unknown): boolean => !OWN_SHAPES.has(type) || shapeProps[type as CanvasShapeType].safeParse(props).success;

// ─── tldraw's store schema, as the document's `meta` holds it ─────────────

/**
 * The shape of tldraw's serialised store schema (`store.schema.serialize()`):
 * its version and one migration sequence number per record and shape type.
 * The binding writes it into the document's `meta` once and every later
 * client compares its own against it (decision 387).
 */
export const TldrawStoreSchemaSchema = z.object({
    schemaVersion: z.number().int().min(1).max(100),
    sequences: z.record(z.string().regex(/^[A-Za-z0-9_.-]{1,100}$/), z.number().int().min(0).max(100_000))
        .refine((s) => Object.keys(s).length <= 200),
}).strict();
export type TldrawStoreSchema = z.infer<typeof TldrawStoreSchemaSchema>;

/** One spelling of a serialised schema: keys sorted, so two clients compare equal. */
export function tldrawSchemaKey(schema: TldrawStoreSchema): string {
    const sequences = Object.keys(schema.sequences).sort().map((k) => [k, schema.sequences[k]]);
    return JSON.stringify({ schemaVersion: schema.schemaVersion, sequences });
}

/** The content projection (`PageContent.contentJson` of a canvas). */
export interface CanvasContent {
    revision: number;
    schema: TldrawStoreSchema | null;
    /** The validated records, sorted by id. */
    records: CanvasRecord[];
}
