/**
 * An electrical design's shapes on tldraw (Islestone module A34d; Islestone's
 * `src/components/canvas/electrical/electrical-tldraw.tsx`, sub-phases 4.6a, 4.6d,
 * 4.6e and 4.6h, same licensor; its owner decisions 401 to 404, 408, 411 and
 * 414).
 *
 *   - `ElectricalShapeUtil` (`islestone-electrical`): one symbol, drawn by
 *     `ElectricalSymbolGlyph` in the box its spec gives it; never resized or
 *     edited in place; turned a quarter at a time (the inspector's "Turn a
 *     quarter"), so its terminals stay on the grid a single-line diagram is drawn
 *     on. On a multi-line drawing (`meta.lineStyle`) its cores are its terminals.
 *   - `ConductorShapeUtil` (`islestone-conductor`): a line between two handles,
 *     straight or orthogonal; a dragged end joins the nearest terminal within
 *     `TERMINAL_JOIN_RADIUS` and is bound to it.
 *   - `TerminalBindingUtil` (`islestone-terminal`): a conductor's end held on one
 *     terminal of one symbol. Moving, turning or changing the symbol moves the end
 *     with it; a terminal the symbol no longer has lets the end go; deleting the
 *     symbol leaves the conductor.
 *   - `ConductorTool`: press on a terminal, or anywhere, and drag.
 *   - `TitleBlockShapeUtil` (`islestone-title-block`): the drawing's project, site,
 *     designer, revision and date in a fixed box, edited in the inspector.
 *   - `ArrayLayoutShapeUtil` (`islestone-array-layout`): a grid of modules, each in
 *     the colour of the string it belongs to and named by its designation; its
 *     size is the grid's at the drawing's scale, so it is never resized by hand,
 *     and it turns freely to lie along a roof.
 *   - `MeasureTool`: a line pressed and dragged across a known distance ("Set
 *     scale").
 *
 * Every prop is validated by the spec's generated validators, the table the canvas
 * schema's own are made from, so what tldraw accepts is what the server keeps. The
 * utils are registered on every canvas, whatever its kind and the workspace's
 * setting, so a stored drawing is always drawn. tldraw's runtime is handed in by
 * `CanvasEditor.tsx`, the one door to it
 * (`tests/guards/pm-canvas-editor-single-seam.test.ts`): this file imports its
 * types alone. The conductor tool follows tldraw 3.15.6's own line tool.
 */
import type { ReactNode } from 'react';
import type * as TL from 'tldraw';

import {
    canvasScaleOf,
    CONDUCTOR_SHAPE_PROPS,
    CONDUCTOR_SHAPE_TYPE,
    defaultConductorProps,
    defaultElectricalProps,
    defaultTitleBlockProps,
    ELECTRICAL_SHAPE_PROPS,
    ELECTRICAL_SHAPE_TYPE,
    electricalSize,
    TERMINAL_BINDING_PROPS,
    TERMINAL_BINDING_TYPE,
    TERMINAL_JOIN_RADIUS,
    TITLE_BLOCK_FIELDS,
    TITLE_BLOCK_SHAPE_PROPS,
    TITLE_BLOCK_SHAPE_TYPE,
    TITLE_BLOCK_SIZE,
    type ConductorShapeProps,
    type ElectricalShapeProps,
    type ElectricalSymbolId,
    type TerminalBindingProps,
    type TerminalSystem,
    type TitleBlockField,
    type TitleBlockShapeProps,
} from '@/lib/pm/electrical/spec';
import { ARRAY_LAYOUT_SHAPE_PROPS, ARRAY_LAYOUT_SHAPE_TYPE, type ArrayLayoutShapeProps } from '@/lib/pm/electrical/array-layout-spec';
import { CONDUCTOR_DASH, CONDUCTOR_WEIGHT, conductorNamePoint, conductorPath, corePlace, type CorePlace, type Point } from '@/lib/pm/electrical/geometry';
import { lineStyleOf, symbolTerminals } from '@/lib/pm/electrical/multi-line';
import { arrayLayoutSize, defaultArrayLayoutProps, drawnModuleBoxes, STRING_FILL_COLOURS } from '@/lib/pm/electrical/layout';

import { LinkedItemKey } from './LinkedItem';
import { ElectricalSymbolGlyph } from './symbols';

/** The conductor tool's id (the palette's "Conductor" button selects it). */
export const CONDUCTOR_TOOL_ID = 'islestone-conductor';
/** The measuring tool's id (the panel's "Set scale" selects it). */
export const MEASURE_TOOL_ID = 'islestone-measure';

export type ElectricalShape = TL.TLBaseShape<typeof ELECTRICAL_SHAPE_TYPE, ElectricalShapeProps>;
export type ConductorShape = TL.TLBaseShape<typeof CONDUCTOR_SHAPE_TYPE, ConductorShapeProps>;
export type TerminalBinding = TL.TLBaseBinding<typeof TERMINAL_BINDING_TYPE, TerminalBindingProps>;
export type TitleBlockShape = TL.TLBaseShape<typeof TITLE_BLOCK_SHAPE_TYPE, TitleBlockShapeProps>;
export type ArrayLayoutShape = TL.TLBaseShape<typeof ARRAY_LAYOUT_SHAPE_TYPE, ArrayLayoutShapeProps>;

/** A line being measured, or measured: its two ends on the canvas. */
export interface MeasuredLine {
    from: Point;
    to: Point;
}

/**
 * The words the shapes draw or say, in the reader's language. An export's
 * render has none of the page's providers, so the shapes read them from here.
 */
export interface ElectricalWords {
    /** The title "Create work items" proposes for a symbol (A34f). */
    itemTitle: (props: ElectricalShapeProps) => string;
    /** What a screen reader hears for a selected symbol, beside its designation. */
    symbol: (symbol: ElectricalSymbolId) => string;
    conductor: string;
    titleBlock: string;
    titleBlockFields: Record<TitleBlockField, string>;
    arrayLayout: string;
    notToScale: string;
    /** An array layout's tilt and azimuth as a line; empty for neither. */
    facing: (tiltDeg: number | undefined, azimuthDeg: number | undefined) => string;
}

const SILENT: ElectricalWords = {
    itemTitle: () => '',
    symbol: () => '',
    conductor: '',
    titleBlock: '',
    titleBlockFields: { project: '', site: '', designer: '', revision: '', date: '' },
    arrayLayout: '',
    notToScale: '',
    facing: () => '',
};

/** What the editor hands the shapes beyond tldraw's runtime, by editor: two canvases may be open at once. */
export interface ElectricalCanvasParts {
    words: (editor: TL.Editor) => ElectricalWords | undefined;
    /** The measuring tool's line as it is drawn (`done` false) and when it is let go (`done` true); `null` when cancelled. */
    onMeasure: (editor: TL.Editor, line: MeasuredLine | null, done: boolean) => void;
}
type ConductorEnd = 'start' | 'end';

/** The parts of tldraw's runtime these utils are built on, handed in by the editor. */
export interface ElectricalTldrawRuntime {
    ShapeUtil: typeof TL.ShapeUtil;
    BindingUtil: typeof TL.BindingUtil;
    StateNode: typeof TL.StateNode;
    Rectangle2d: typeof TL.Rectangle2d;
    Polyline2d: typeof TL.Polyline2d;
    SVGContainer: typeof TL.SVGContainer;
    Vec: typeof TL.Vec;
    createShapeId: typeof TL.createShapeId;
    createBindingId: typeof TL.createBindingId;
    getDefaultColorTheme: typeof TL.getDefaultColorTheme;
}

const SAME = 1e-6;
const samePoint = (a: Point, b: Point) => Math.abs(a.x - b.x) < SAME && Math.abs(a.y - b.y) < SAME;
const isSymbol = (shape: TL.TLShape | undefined): shape is ElectricalShape => !!shape && shape.type === ELECTRICAL_SHAPE_TYPE;
const isConductor = (shape: TL.TLShape | undefined): shape is ConductorShape => !!shape && shape.type === CONDUCTOR_SHAPE_TYPE;

/** The drawing's line style, from its document record: a multi-line drawing's symbols have their cores as terminals. */
export function drawingLineStyle(editor: TL.Editor) {
    return lineStyleOf(editor.getDocumentSettings().meta);
}

/** A terminal's point on the canvas, through the symbol's page transform (a frame's child too); `null` when it has none. */
export function terminalOnPage(editor: TL.Editor, symbol: ElectricalShape, terminalId: string): Point | null {
    const terminal = symbolTerminals(symbol.props, drawingLineStyle(editor)).find((t) => t.id === terminalId);
    if (!terminal) return null;
    const { w, h } = electricalSize(symbol.props);
    const transform = editor.getShapePageTransform(symbol);
    if (!transform) return null;
    const p = transform.applyToPoint({ x: terminal.x * w, y: terminal.y * h });
    return { x: p.x, y: p.y };
}

/** The terminal nearest a point on the canvas within the join radius (the earlier symbol, then terminal, on a tie). */
export function nearestTerminalOnPage(
    editor: TL.Editor,
    page: Point,
    radius: number = TERMINAL_JOIN_RADIUS,
): { symbol: ElectricalShape; terminalId: string; system: TerminalSystem; page: Point } | null {
    let best: { symbol: ElectricalShape; terminalId: string; system: TerminalSystem; page: Point; distance: number } | null = null;
    const lineStyle = drawingLineStyle(editor);
    for (const shape of editor.getCurrentPageShapesSorted()) {
        if (!isSymbol(shape)) continue;
        for (const terminal of symbolTerminals(shape.props, lineStyle)) {
            const at = terminalOnPage(editor, shape, terminal.id);
            if (!at) continue;
            const distance = Math.hypot(at.x - page.x, at.y - page.y);
            if (distance <= radius && (!best || distance < best.distance)) best = { symbol: shape, terminalId: terminal.id, system: terminal.system, page: at, distance };
        }
    }
    return best ? { symbol: best.symbol, terminalId: best.terminalId, system: best.system, page: best.page } : null;
}

/** A conductor end's point on the canvas. */
function endOnPage(editor: TL.Editor, conductor: ConductorShape, end: ConductorEnd): Point | null {
    const transform = editor.getShapePageTransform(conductor);
    if (!transform) return null;
    const p = transform.applyToPoint(conductor.props[end]);
    return { x: p.x, y: p.y };
}

/**
 * Bind (or unbind) one end of a conductor to the terminal it sits on: any
 * binding that end had goes, and a terminal within the join radius takes it,
 * the end moved exactly onto it. The first end bound gives the conductor the
 * terminal's system (what it carries) when the other end is free.
 */
export function bindConductorEnd(editor: TL.Editor, runtime: Pick<ElectricalTldrawRuntime, 'createBindingId'>, conductorId: TL.TLShapeId, end: ConductorEnd): void {
    const conductor = editor.getShape(conductorId);
    if (!isConductor(conductor)) return;
    const old = editor.getBindingsFromShape<TerminalBinding>(conductor, TERMINAL_BINDING_TYPE).filter((b) => b.props.end === end);
    if (old.length > 0) editor.deleteBindings(old.map((b) => b.id));
    const page = endOnPage(editor, conductor, end);
    const hit = page ? nearestTerminalOnPage(editor, page) : null;
    if (!hit) return;
    const local = editor.getPointInShapeSpace(conductor, hit.page);
    const other = editor.getBindingsFromShape<TerminalBinding>(conductor, TERMINAL_BINDING_TYPE).some((b) => b.props.end !== end);
    const props: Partial<ConductorShapeProps> = { [end]: { x: local.x, y: local.y } };
    if (!other) props.system = hit.system;
    editor.updateShape<ConductorShape>({ id: conductor.id, type: CONDUCTOR_SHAPE_TYPE, props });
    editor.createBinding<TerminalBinding>({
        id: runtime.createBindingId(),
        type: TERMINAL_BINDING_TYPE,
        fromId: conductor.id,
        toId: hit.symbol.id,
        props: { end, terminalId: hit.terminalId },
    });
}

/**
 * What a conductor takes part in (tldraw asks both shapes' utils before it
 * creates a binding): its own ends' terminal bindings, and nothing else, so
 * an arrow never binds to it.
 */
export function conductorCanBind({ fromShapeType, bindingType }: Pick<TL.TLShapeUtilCanBindOpts, 'fromShapeType' | 'bindingType'>): boolean {
    return bindingType === TERMINAL_BINDING_TYPE && fromShapeType === CONDUCTOR_SHAPE_TYPE;
}

/** What a screen reader hears for a selected shape: what it is, and its designation. */
const spoken = (what: string, designation: string): string => [what, designation].filter((part) => part !== '').join(' ');

/** The designation drawn beside a symbol (above its box) or a conductor (at its middle). */
function Designation({ x, y, text, anchor = 'start' }: { x: number; y: number; text: string; anchor?: 'start' | 'middle' }) {
    if (!text) return null;
    return (
        <text x={x} y={y} fontSize={11} fontWeight={600} fill="currentColor" textAnchor={anchor} fontFamily="inherit">
            {text}
        </text>
    );
}

/** A conductor's dash and line weight by what it carries (`geometry.ts`, shared with the pack's PDF). */
const SYSTEM_DASH: Record<TerminalSystem, string | undefined> = CONDUCTOR_DASH;
const SYSTEM_WEIGHT: Record<TerminalSystem, number> = CONDUCTOR_WEIGHT;

/** A conductor's place among the cores of its circuit, by the terminals it is bound to (a multi-line drawing's). */
function corePlaceOf(editor: TL.Editor, shape: ConductorShape): CorePlace | null {
    return corePlace(shape.props.system, editor.getBindingsFromShape<TerminalBinding>(shape, TERMINAL_BINDING_TYPE).map((b) => b.props.terminalId));
}

function ConductorPath({ props, place }: { props: ConductorShapeProps; place: CorePlace | null }) {
    const points = conductorPath(props.start, props.end, props.route, place);
    const d = points.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x} ${p.y}`).join(' ');
    const name = conductorNamePoint(points, place);
    return (
        <g data-conductor-system={props.system} data-route={props.route}>
            <path d={d} fill="none" stroke="currentColor" strokeWidth={SYSTEM_WEIGHT[props.system]} strokeDasharray={SYSTEM_DASH[props.system]} strokeLinecap="round" strokeLinejoin="round" />
            <Designation x={name.x} y={name.y} text={props.designation} />
        </g>
    );
}

/** What a face is filled with: the page's own variables on the canvas, plain colours in an exported picture, which has no page around it. */
interface FacePaint {
    paper: string;
    strings: readonly string[];
}
/**
 * On the canvas: tldraw's paper, and for the strings of an array layout the
 * chart series' colours, which each theme defines.
 */
const SCREEN_PAINT: FacePaint = {
    paper: 'var(--color-background, #ffffff)',
    strings: STRING_FILL_COLOURS.map((colour, i) => `var(--chart-series-${i + 1}-start, ${colour})`),
};
/** A string's fill in an array layout, in the order the layout names its strings, then again. */
const stringFillOf = (paint: FacePaint, n: number): string => paint.strings[(n - 1) % paint.strings.length]!;
export const stringFill = (n: number): string => stringFillOf(SCREEN_PAINT, n);

const TITLE_BLOCK_ROW = TITLE_BLOCK_SIZE.h / TITLE_BLOCK_FIELDS.length;
const TITLE_BLOCK_LABEL_WIDTH = 96;
/** At most this many characters a value shows; the inspector holds the whole text. */
const TITLE_BLOCK_SHOWN = 40;

/** The title block's face: a ruled box, one row a field, its name on the left and its value beside it. */
export function TitleBlockFace({ props, labels, paint = SCREEN_PAINT }: { props: TitleBlockShapeProps; labels: Record<TitleBlockField, string>; paint?: FacePaint }) {
    const { w, h } = TITLE_BLOCK_SIZE;
    return (
        <g data-title-block="">
            <rect width={w} height={h} fill={paint.paper} stroke="currentColor" strokeWidth={1.5} />
            <line x1={TITLE_BLOCK_LABEL_WIDTH} y1={0} x2={TITLE_BLOCK_LABEL_WIDTH} y2={h} stroke="currentColor" strokeWidth={1} />
            {TITLE_BLOCK_FIELDS.map((field, i) => {
                const value = props[field] ?? '';
                const shown = value.length > TITLE_BLOCK_SHOWN ? `${value.slice(0, TITLE_BLOCK_SHOWN - 1)}…` : value;
                const y = i * TITLE_BLOCK_ROW;
                return (
                    <g key={field}>
                        {i > 0 && <line x1={0} y1={y} x2={w} y2={y} stroke="currentColor" strokeWidth={1} />}
                        <text x={8} y={y + TITLE_BLOCK_ROW / 2 + 4} fontSize={11} fill="currentColor" fontFamily="inherit">
                            {labels[field]}
                        </text>
                        <text x={TITLE_BLOCK_LABEL_WIDTH + 8} y={y + TITLE_BLOCK_ROW / 2 + 4} fontSize={field === 'project' ? 13 : 12} fontWeight={field === 'project' ? 600 : 400} fill="currentColor" fontFamily="inherit">
                            {shown}
                        </text>
                    </g>
                );
            })}
        </g>
    );
}

/** The array layout's face: its modules, each in its string's colour and named by its designation, and its designation and facing above. */
export function ArrayLayoutFace({
    props,
    unitsPerMetre,
    stringName,
    words,
    paint = SCREEN_PAINT,
}: {
    props: ArrayLayoutShapeProps;
    unitsPerMetre: number | undefined;
    stringName: (shapeId: string) => string;
    words: Pick<ElectricalWords, 'notToScale' | 'facing'>;
    paint?: FacePaint;
}) {
    const boxes = drawnModuleBoxes(props, unitsPerMetre);
    const toScale = arrayLayoutSize(props, unitsPerMetre).toScale;
    const tilt = typeof props.tiltDeg === 'number' ? props.tiltDeg : undefined;
    const azimuth = typeof props.azimuthDeg === 'number' ? props.azimuthDeg : undefined;
    const facing = words.facing(tilt, azimuth);
    const heading = [props.designation, facing].filter((t) => t !== '').join(' · ');
    return (
        <g data-array-layout="" data-to-scale={toScale ? 'yes' : 'no'}>
            {boxes.map((b) => {
                const n = props.cells[b.index] ?? 0;
                const stringId = n >= 1 ? props.strings[n - 1] : undefined;
                const name = stringId ? stringName(stringId) : '';
                const size = Math.min(12, b.w * 0.32, b.h * 0.32);
                return (
                    <g key={b.index} data-module={b.index} data-string={stringId ?? ''}>
                        <rect
                            x={b.x}
                            y={b.y}
                            width={b.w}
                            height={b.h}
                            fill={stringId ? stringFillOf(paint, n) : paint.paper}
                            fillOpacity={stringId ? 0.55 : 0.7}
                            stroke="currentColor"
                            strokeWidth={Math.max(0.25, Math.min(1, b.w / 40))}
                        />
                        {name && size >= 3 && (
                            <text x={b.x + b.w / 2} y={b.y + b.h / 2 + size / 3} fontSize={size} textAnchor="middle" fill="currentColor" fontFamily="inherit">
                                {name}
                            </text>
                        )}
                    </g>
                );
            })}
            <Designation x={0} y={-4} text={heading} />
            {!toScale && (
                <text x={0} y={props.h + 13} fontSize={11} fill="currentColor" fontFamily="inherit" fontStyle="italic">
                    {words.notToScale}
                </text>
            )}
        </g>
    );
}

/** The shape and binding utils and the tool, built on tldraw's runtime. */
export function createElectricalTldraw(tl: ElectricalTldrawRuntime, parts: ElectricalCanvasParts) {
    /** The editor's words; a shape drawn before they are handed over says nothing. */
    const wordsOf = (editor: TL.Editor): ElectricalWords => parts.words(editor) ?? SILENT;
    /**
     * A shape in an exported picture (PNG, SVG): in the ink, on the paper and
     * in the letters of the theme it is exported in. All three are written out:
     * the file has neither the page's variables nor its font.
     */
    const exported = ({ isDarkMode }: Pick<TL.SvgExportContext, 'isDarkMode'>, face: (paint: FacePaint) => ReactNode) => {
        const { text, background } = tl.getDefaultColorTheme({ isDarkMode });
        return <g style={{ color: text, fontFamily: 'sans-serif' }}>{face({ paper: background, strings: STRING_FILL_COLOURS })}</g>;
    };
    class ElectricalShapeUtil extends tl.ShapeUtil<ElectricalShape> {
        static override type = ELECTRICAL_SHAPE_TYPE;
        static override props = ELECTRICAL_SHAPE_PROPS as unknown as TL.RecordProps<ElectricalShape>;
        override canEdit() {
            return false;
        }
        override canResize() {
            return false;
        }
        override getAriaDescriptor(shape: ElectricalShape) {
            return spoken(wordsOf(this.editor).symbol(shape.props.symbol), shape.props.designation);
        }
        override hideResizeHandles() {
            return true;
        }
        override hideRotateHandle() {
            return true;
        }
        override isAspectRatioLocked() {
            return true;
        }
        override getDefaultProps(): ElectricalShapeProps {
            return defaultElectricalProps('pv-module');
        }
        override getGeometry(shape: ElectricalShape) {
            const { w, h } = electricalSize(shape.props);
            return new tl.Rectangle2d({ width: w, height: h, isFilled: true });
        }
        override component(shape: ElectricalShape) {
            return (
                <tl.SVGContainer style={{ color: 'var(--color-text-1)', overflow: 'visible' }}>
                    <ElectricalSymbolGlyph props={shape.props} lineStyle={drawingLineStyle(this.editor)} />
                    <Designation x={0} y={-4} text={shape.props.designation} />
                    {shape.props.workItemId && <LinkedItemKey workItemId={shape.props.workItemId} y={electricalSize(shape.props).h + 13} />}
                </tl.SVGContainer>
            );
        }
        override indicator(shape: ElectricalShape) {
            const { w, h } = electricalSize(shape.props);
            return <rect width={w} height={h} rx={2} ry={2} />;
        }
        /** The exported symbol (PNG, SVG): its drawing and designation, no terminals' circles. */
        override toSvg(shape: ElectricalShape, ctx: TL.SvgExportContext) {
            return exported(ctx, () => (
                <>
                    <ElectricalSymbolGlyph props={shape.props} terminals={false} lineStyle={drawingLineStyle(this.editor)} />
                    <Designation x={0} y={-4} text={shape.props.designation} />
                </>
            ));
        }
    }

    class ConductorShapeUtil extends tl.ShapeUtil<ConductorShape> {
        static override type = CONDUCTOR_SHAPE_TYPE;
        static override props = CONDUCTOR_SHAPE_PROPS as unknown as TL.RecordProps<ConductorShape>;
        override canEdit() {
            return false;
        }
        override canResize() {
            return false;
        }
        override canBind(opts: TL.TLShapeUtilCanBindOpts) {
            return conductorCanBind(opts);
        }
        override getAriaDescriptor(shape: ConductorShape) {
            return spoken(wordsOf(this.editor).conductor, shape.props.designation);
        }
        override hideResizeHandles() {
            return true;
        }
        override hideRotateHandle() {
            return true;
        }
        override hideSelectionBoundsBg() {
            return true;
        }
        override hideSelectionBoundsFg() {
            return true;
        }
        override getDefaultProps(): ConductorShapeProps {
            return defaultConductorProps();
        }
        override getGeometry(shape: ConductorShape) {
            const points = conductorPath(shape.props.start, shape.props.end, shape.props.route, corePlaceOf(this.editor, shape)).map((p) => new tl.Vec(p.x, p.y));
            if (points.length < 2 || samePoint(points[0]!, points[points.length - 1]!)) {
                return new tl.Rectangle2d({ x: shape.props.start.x - 1, y: shape.props.start.y - 1, width: 2, height: 2, isFilled: true });
            }
            return new tl.Polyline2d({ points });
        }
        override getHandles(shape: ConductorShape): TL.TLHandle[] {
            return [
                { id: 'start', type: 'vertex', index: 'a1' as TL.IndexKey, x: shape.props.start.x, y: shape.props.start.y, canSnap: true },
                { id: 'end', type: 'vertex', index: 'a2' as TL.IndexKey, x: shape.props.end.x, y: shape.props.end.y, canSnap: true },
            ];
        }
        /** A dragged end follows the pointer, and joins the nearest terminal within the radius. */
        override onHandleDrag(shape: ConductorShape, { handle }: TL.TLHandleDragInfo<ConductorShape>) {
            const end = handle.id === 'start' ? 'start' : 'end';
            let point: Point = { x: handle.x, y: handle.y };
            const transform = this.editor.getShapePageTransform(shape);
            if (transform) {
                const page = transform.applyToPoint(point);
                const hit = nearestTerminalOnPage(this.editor, { x: page.x, y: page.y });
                if (hit) {
                    const local = this.editor.getPointInShapeSpace(shape, hit.page);
                    point = { x: local.x, y: local.y };
                }
            }
            return { id: shape.id, type: shape.type, props: { [end]: point } };
        }
        /** A dropped end is bound to the terminal it sits on, or to nothing. */
        override onHandleDragEnd(shape: ConductorShape, { handle }: TL.TLHandleDragInfo<ConductorShape>) {
            bindConductorEnd(this.editor, tl, shape.id, handle.id === 'start' ? 'start' : 'end');
            return undefined;
        }
        override component(shape: ConductorShape) {
            return (
                <tl.SVGContainer style={{ color: 'var(--color-text-1)', overflow: 'visible' }}>
                    <ConductorPath props={shape.props} place={corePlaceOf(this.editor, shape)} />
                </tl.SVGContainer>
            );
        }
        override indicator(shape: ConductorShape) {
            const points = conductorPath(shape.props.start, shape.props.end, shape.props.route, corePlaceOf(this.editor, shape));
            return <path d={points.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x} ${p.y}`).join(' ')} />;
        }
        override toSvg(shape: ConductorShape, ctx: TL.SvgExportContext) {
            return exported(ctx, () => <ConductorPath props={shape.props} place={corePlaceOf(this.editor, shape)} />);
        }
    }

    class TerminalBindingUtil extends tl.BindingUtil<TerminalBinding> {
        static override type = TERMINAL_BINDING_TYPE;
        static override props = TERMINAL_BINDING_PROPS as unknown as TL.RecordProps<TerminalBinding>;
        override getDefaultProps(): Partial<TerminalBindingProps> {
            return { end: 'start' };
        }
        /** Hold the bound end on its terminal; let it go when the symbol no longer has that terminal. */
        private hold(binding: TerminalBinding): void {
            const conductor = this.editor.getShape(binding.fromId);
            const symbol = this.editor.getShape(binding.toId);
            if (!isConductor(conductor) || !isSymbol(symbol)) return;
            const page = terminalOnPage(this.editor, symbol, binding.props.terminalId);
            if (!page) {
                this.editor.deleteBinding(binding.id);
                return;
            }
            const local = this.editor.getPointInShapeSpace(conductor, page);
            const at = { x: local.x, y: local.y };
            if (samePoint(at, conductor.props[binding.props.end])) return;
            this.editor.updateShape<ConductorShape>({ id: conductor.id, type: CONDUCTOR_SHAPE_TYPE, props: { [binding.props.end]: at } });
        }
        override onAfterCreate({ binding }: TL.BindingOnCreateOptions<TerminalBinding>): void {
            this.hold(binding);
        }
        override onAfterChangeToShape({ binding }: TL.BindingOnShapeChangeOptions<TerminalBinding>): void {
            this.hold(binding);
        }
        override onAfterChangeFromShape({ binding }: TL.BindingOnShapeChangeOptions<TerminalBinding>): void {
            this.hold(binding);
        }
    }

    class Idle extends tl.StateNode {
        static override id = 'idle';
        override onEnter() {
            this.editor.setCursor({ type: 'cross', rotation: 0 });
        }
        override onPointerDown() {
            this.parent.transition('pointing');
        }
        override onCancel() {
            this.editor.setCurrentTool('select');
        }
    }

    class Pointing extends tl.StateNode {
        static override id = 'pointing';
        private shapeId: TL.TLShapeId | null = null;
        private markId: string | undefined;
        override onEnter() {
            const at = this.editor.inputs.currentPagePoint;
            const snapped = nearestTerminalOnPage(this.editor, { x: at.x, y: at.y });
            const origin = snapped?.page ?? { x: at.x, y: at.y };
            const id = tl.createShapeId();
            this.markId = this.editor.markHistoryStoppingPoint(`creating_conductor:${id}`);
            this.editor.createShape<ConductorShape>({ id, type: CONDUCTOR_SHAPE_TYPE, x: origin.x, y: origin.y, props: defaultConductorProps({ x: 0, y: 0 }) });
            if (!this.editor.getShape(id)) {
                this.cancel();
                return;
            }
            this.shapeId = id;
            bindConductorEnd(this.editor, tl, id, 'start');
            this.editor.select(id);
        }
        override onPointerMove() {
            const shape = this.shapeId ? this.editor.getShape<ConductorShape>(this.shapeId) : undefined;
            if (!shape || !this.editor.inputs.isDragging) return;
            const handle = this.editor.getShapeHandles(shape)?.find((h) => h.id === 'end');
            if (!handle) return;
            this.editor.setCurrentTool('select.dragging_handle', {
                shape,
                isCreating: true,
                creatingMarkId: this.markId,
                handle,
                onInteractionEnd: CONDUCTOR_TOOL_ID,
            });
        }
        /** A press with no drag makes no conductor. */
        override onPointerUp() {
            this.cancel();
        }
        override onCancel() {
            this.cancel();
        }
        override onInterrupt() {
            this.cancel();
        }
        private cancel() {
            if (this.markId) this.editor.bailToMark(this.markId);
            this.shapeId = null;
            this.parent.transition('idle');
        }
    }

    class ConductorTool extends tl.StateNode {
        static override id = CONDUCTOR_TOOL_ID;
        static override initial = 'idle';
        static override children(): TL.TLStateNodeConstructor[] {
            return [Idle, Pointing];
        }
        override shapeType = CONDUCTOR_SHAPE_TYPE;
    }

    class TitleBlockShapeUtil extends tl.ShapeUtil<TitleBlockShape> {
        static override type = TITLE_BLOCK_SHAPE_TYPE;
        static override props = TITLE_BLOCK_SHAPE_PROPS as unknown as TL.RecordProps<TitleBlockShape>;
        override canEdit() {
            return false;
        }
        override canResize() {
            return false;
        }
        override hideResizeHandles() {
            return true;
        }
        override hideRotateHandle() {
            return true;
        }
        override getAriaDescriptor() {
            return wordsOf(this.editor).titleBlock;
        }
        override getDefaultProps(): TitleBlockShapeProps {
            return defaultTitleBlockProps();
        }
        override getGeometry() {
            return new tl.Rectangle2d({ width: TITLE_BLOCK_SIZE.w, height: TITLE_BLOCK_SIZE.h, isFilled: true });
        }
        override component(shape: TitleBlockShape) {
            return (
                <tl.SVGContainer style={{ color: 'var(--color-text-1)', overflow: 'visible' }}>
                    <TitleBlockFace props={shape.props} labels={wordsOf(this.editor).titleBlockFields} />
                </tl.SVGContainer>
            );
        }
        override indicator() {
            return <rect width={TITLE_BLOCK_SIZE.w} height={TITLE_BLOCK_SIZE.h} />;
        }
        override toSvg(shape: TitleBlockShape, ctx: TL.SvgExportContext) {
            return exported(ctx, (paint) => <TitleBlockFace props={shape.props} labels={wordsOf(this.editor).titleBlockFields} paint={paint} />);
        }
    }

    class ArrayLayoutShapeUtil extends tl.ShapeUtil<ArrayLayoutShape> {
        static override type = ARRAY_LAYOUT_SHAPE_TYPE;
        static override props = ARRAY_LAYOUT_SHAPE_PROPS as unknown as TL.RecordProps<ArrayLayoutShape>;
        override canEdit() {
            return false;
        }
        // Its size is the grid's at the drawing's scale (the inspector's rows, columns and module), never dragged.
        override canResize() {
            return false;
        }
        override hideResizeHandles() {
            return true;
        }
        override getAriaDescriptor(shape: ArrayLayoutShape) {
            return spoken(wordsOf(this.editor).arrayLayout, shape.props.designation);
        }
        override getDefaultProps(): ArrayLayoutShapeProps {
            return defaultArrayLayoutProps();
        }
        override getGeometry(shape: ArrayLayoutShape) {
            return new tl.Rectangle2d({ width: shape.props.w, height: shape.props.h, isFilled: true });
        }
        private face(shape: ArrayLayoutShape, paint?: FacePaint) {
            const editor = this.editor;
            const stringName = (id: string) => {
                const s = editor.getShape(id as TL.TLShapeId);
                return isSymbol(s) ? s.props.designation : '';
            };
            return <ArrayLayoutFace props={shape.props} unitsPerMetre={canvasScaleOf(editor.getDocumentSettings().meta).unitsPerMetre} stringName={stringName} words={wordsOf(editor)} paint={paint} />;
        }
        override component(shape: ArrayLayoutShape) {
            return <tl.SVGContainer style={{ color: 'var(--color-text-1)', overflow: 'visible' }}>{this.face(shape)}</tl.SVGContainer>;
        }
        override indicator(shape: ArrayLayoutShape) {
            return <rect width={shape.props.w} height={shape.props.h} />;
        }
        override toSvg(shape: ArrayLayoutShape, ctx: TL.SvgExportContext) {
            return exported(ctx, (paint) => this.face(shape, paint));
        }
    }

    class MeasureIdle extends tl.StateNode {
        static override id = 'idle';
        override onEnter() {
            this.editor.setCursor({ type: 'cross', rotation: 0 });
        }
        override onPointerDown() {
            this.parent.transition('measuring');
        }
        override onCancel() {
            parts.onMeasure(this.editor, null, true);
            this.editor.setCurrentTool('select');
        }
    }

    class Measuring extends tl.StateNode {
        static override id = 'measuring';
        private from: Point | null = null;
        override onEnter() {
            const at = this.editor.inputs.currentPagePoint;
            this.from = { x: at.x, y: at.y };
            parts.onMeasure(this.editor, { from: this.from, to: this.from }, false);
        }
        override onPointerMove() {
            if (!this.from) return;
            const at = this.editor.inputs.currentPagePoint;
            parts.onMeasure(this.editor, { from: this.from, to: { x: at.x, y: at.y } }, false);
        }
        /** The line let go: its length goes to the panel, and the select tool comes back. */
        override onPointerUp() {
            const from = this.from;
            this.from = null;
            if (!from) return;
            const at = this.editor.inputs.currentPagePoint;
            parts.onMeasure(this.editor, { from, to: { x: at.x, y: at.y } }, true);
            this.editor.setCurrentTool('select');
        }
        override onCancel() {
            this.cancel();
        }
        override onInterrupt() {
            this.cancel();
        }
        private cancel() {
            this.from = null;
            parts.onMeasure(this.editor, null, true);
            this.parent.transition('idle');
        }
    }

    class MeasureTool extends tl.StateNode {
        static override id = MEASURE_TOOL_ID;
        static override initial = 'idle';
        static override children(): TL.TLStateNodeConstructor[] {
            return [MeasureIdle, Measuring];
        }
    }

    return {
        shapeUtils: [ElectricalShapeUtil, ConductorShapeUtil, TitleBlockShapeUtil, ArrayLayoutShapeUtil],
        bindingUtils: [TerminalBindingUtil],
        tools: [ConductorTool, MeasureTool],
    };
}
