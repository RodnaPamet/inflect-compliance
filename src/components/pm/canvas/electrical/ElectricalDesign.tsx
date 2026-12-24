'use client';

/**
 * An electrical design's tools beside its canvas (Islestone module A34e;
 * Islestone keeps them in its `CanvasEditor.tsx`, sub-phases 4.6a to 4.6h, same
 * licensor; its owner decisions 403, 404, 406 to 408 and 411 to 414): the side
 * panel (`ElectricalPanel.tsx`) joined to the editor.
 *
 *   - It reads the one selected shape, the tool in hand and, on every change of
 *     a value or a terminal binding, the checks and tables
 *     (`electrical-checks-editor.ts`).
 *   - It writes only while the canvas is being edited, each change one undo: a
 *     symbol placed at the middle of the view, a value set or taken off, a
 *     quarter turn, the title block, an array layout and its modules, every
 *     underlay locked or unlocked, and what the document record holds (the
 *     design basis, the conductor margin, the scale and the line style).
 *   - A symbol is linked to a work item, or the link taken off (decision 409): the
 *     item's id on the shape. Items are made by the canvas's own "Create work
 *     items", which `CanvasEditor.tsx` opens.
 *   - The starter (decision 412) is drawn once, as the person's own edit, on the
 *     empty canvas whose address asks for it (`CANVAS_STARTER_PARAM`), which is
 *     then taken out of the address.
 *
 * Loaded with `next/dynamic` where the server says the tools are offered.
 * tldraw's runtime is handed in by `CanvasEditor.tsx`, the one door to it; this
 * module imports its types only.
 */
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type * as TL from 'tldraw';

import { CANVAS_STARTER_PARAM } from '@/lib/pm/canvas/kind';
import { IMAGE_SHAPE_TYPE } from '@/lib/pm/canvas/schema';
import type { CanvasItemRow } from '@/lib/pm/canvas/work-items';
import { ARRAY_LAYOUT_SHAPE_TYPE, type ArrayLayoutShapeProps } from '@/lib/pm/electrical/array-layout-spec';
import { warnedShapes } from '@/lib/pm/electrical/checks/run';
import { assignModules, changeArrayLayout, defaultArrayLayoutProps, rescaleArrayLayout, scaleFromLine } from '@/lib/pm/electrical/layout';
import {
    canvasScaleOf,
    CONDUCTOR_SHAPE_TYPE,
    defaultElectricalProps,
    defaultTitleBlockProps,
    ELECTRICAL_SHAPE_TYPE,
    electricalSize,
    TITLE_BLOCK_SHAPE_TYPE,
    TITLE_BLOCK_SIZE,
    type ElectricalShapeProps,
    type ElectricalSymbolId,
} from '@/lib/pm/electrical/spec';
import { solarStarter } from '@/lib/pm/electrical/starter';

import { watchElectricalChecks, writeCanvasScale, writeConductorMargin, writeDesignBasis, writeLineStyle, type ElectricalReading } from './electrical-checks-editor';
import { MEASURE_LISTENERS, type ElectricalMarks } from './electrical-overlay';
import { CONDUCTOR_TOOL_ID, MEASURE_TOOL_ID, type ArrayLayoutShape, type ConductorShape, type ElectricalShape, type MeasuredLine, type TitleBlockShape } from './electrical-tldraw';
import { ElectricalPanel, type ElectricalPropsChange, type ElectricalSelection } from './ElectricalPanel';
import type { ElectricalTableName } from './ElectricalTables';
import { LinkWorkItemDialog } from './LinkedItem';
import { useElectricalWords } from './use-electrical-words';

export type ElectricalDesignRuntime = Pick<typeof TL, 'react' | 'createShapeId' | 'createBindingId'>;

export interface ElectricalDesignProps {
    pageId: string;
    editor: TL.Editor;
    runtime: ElectricalDesignRuntime;
    /** Is the canvas being edited now? */
    editable: boolean;
    /** What the tools draw over the canvas; a stable function. */
    onMarks: (marks: ElectricalMarks | null) => void;
    recordExport: (table: ElectricalTableName) => Promise<{ filename: string }>;
    /** Upload images and place each as an underlay; `null` where the canvas takes none. */
    onAddUnderlay: ((files: File[]) => void) | null;
    /** What the canvas offers with work items, and how many more it takes. */
    items: { mayLink: boolean; mayCreate: boolean; room: number; onCreate: (rows: CanvasItemRow[]) => void };
}

/** The one selected electrical shape, as the inspector reads it. */
function electricalSelectionOf(editor: TL.Editor): ElectricalSelection | null {
    const only = editor.getOnlySelectedShape() as TL.TLShape | null;
    switch (only?.type as string | undefined) {
        case ELECTRICAL_SHAPE_TYPE:
            return { kind: 'symbol', id: only!.id, props: (only as unknown as ElectricalShape).props };
        case CONDUCTOR_SHAPE_TYPE:
            return { kind: 'conductor', id: only!.id, props: (only as unknown as ConductorShape).props };
        case TITLE_BLOCK_SHAPE_TYPE:
            return { kind: 'titleBlock', id: only!.id, props: (only as unknown as TitleBlockShape).props };
        case ARRAY_LAYOUT_SHAPE_TYPE:
            return { kind: 'arrayLayout', id: only!.id, props: (only as unknown as ArrayLayoutShape).props };
        default:
            return null;
    }
}

/** Every image on an electrical design is an underlay (decision 414). */
const underlaysOf = (editor: TL.Editor) => editor.getCurrentPageShapes().filter((s) => s.type === IMAGE_SHAPE_TYPE);

const NOTHING_HELD = { selection: null as ElectricalSelection | null, selected: 0, tool: '', underlays: 0, underlaysLocked: true, arrayLayouts: 0 };
const NOT_MEASURING = { line: null as MeasuredLine | null, done: false };
const NO_READING: ElectricalReading | null = null;
/** Between the starter's middle and the top of its diagram, in canvas units. */
const STARTER_RISE = 340;

export default function ElectricalDesign({ pageId, editor, runtime, editable, onMarks, recordExport, onAddUnderlay, items }: ElectricalDesignProps) {
    const [linking, setLinking] = useState<string | null>(null);
    const words = useElectricalWords();
    const [held, setHeld] = useState(NOTHING_HELD);
    const [reading, setReading] = useState(NO_READING);
    const [measure, setMeasure] = useState(NOT_MEASURING);
    const router = useRouter();
    const pathname = usePathname();
    const starter = useSearchParams().toString() === CANVAS_STARTER_PARAM;

    useEffect(() => {
        let last = '';
        const stopHeld = runtime.react('electrical selection', () => {
            const underlays = underlaysOf(editor);
            const next = {
                selection: electricalSelectionOf(editor),
                selected: editor.getSelectedShapeIds().length,
                tool: editor.getCurrentToolId(),
                underlays: underlays.length,
                underlaysLocked: underlays.every((s) => s.isLocked),
                arrayLayouts: editor.getCurrentPageShapes().filter((s) => (s.type as string) === ARRAY_LAYOUT_SHAPE_TYPE).length,
            };
            const key = JSON.stringify(next);
            if (key === last) return;
            last = key;
            setHeld(next);
        });
        const stopReading = watchElectricalChecks(editor, runtime.react, setReading);
        MEASURE_LISTENERS.set(editor, (line, done) => setMeasure({ line, done }));
        return () => {
            stopHeld();
            stopReading();
            MEASURE_LISTENERS.delete(editor);
        };
    }, [editor, runtime]);

    const marks = useMemo<ElectricalMarks>(() => ({ warned: reading ? warnedShapes(reading.report.results) : new Set(), line: measure.line }), [reading, measure.line]);
    useEffect(() => {
        onMarks(marks);
        return () => onMarks(null);
    }, [marks, onMarks]);

    /** One undoable change of the person's own, only while the canvas is being edited. */
    const write = useCallback(
        (change: () => void): boolean => {
            if (editor.getInstanceState().isReadonly) return false;
            editor.markHistoryStoppingPoint('electrical design');
            editor.run(change);
            return true;
        },
        [editor],
    );

    /** A new shape at the middle of the view, selected. */
    const place = (shape: { type: string; props: object }, { w, h }: { w: number; h: number }) => {
        const at = editor.getViewportPageBounds().center;
        const id = runtime.createShapeId();
        write(() => {
            editor.createShapes([{ id, x: Math.round(at.x - w / 2), y: Math.round(at.y - h / 2), ...shape } as unknown as TL.TLShapePartial]);
            editor.setCurrentTool('select');
            editor.select(id);
        });
    };
    const placeSymbol = (symbol: ElectricalSymbolId) => {
        const props = defaultElectricalProps(symbol);
        place({ type: ELECTRICAL_SHAPE_TYPE, props }, electricalSize(props));
    };
    const show = (ids: readonly string[]) => {
        const present = ids.filter((id) => editor.getShape(id as TL.TLShapeId)) as TL.TLShapeId[];
        if (present.length === 0) return;
        editor.select(...present);
        editor.zoomToSelection({ animation: { duration: 200 } });
    };
    /** One a drawing: the one it has is selected and shown. */
    const placeTitleBlock = () => {
        const existing = editor.getCurrentPageShapes().find((s) => (s.type as string) === TITLE_BLOCK_SHAPE_TYPE);
        if (existing) show([existing.id]);
        else place({ type: TITLE_BLOCK_SHAPE_TYPE, props: defaultTitleBlockProps() }, TITLE_BLOCK_SIZE);
    };
    const putProps = (shape: TL.TLShape, props: object) => editor.store.put([{ ...shape, props } as unknown as TL.TLShape]);

    /** The inspector's change: a value set, or taken off the shape (never kept as an empty key). */
    const change = (id: string, next: ElectricalPropsChange) => {
        const shape = editor.getShape(id as TL.TLShapeId);
        if (!shape) return;
        const props = Object.fromEntries(Object.entries({ ...shape.props, ...next }).filter(([, value]) => value !== undefined));
        write(() => putProps(shape, props));
    };
    /** About the symbol's middle, so its terminals stay on the diagram's grid. */
    const turn = (id: string) => void write(() => editor.rotateShapesBy([id as TL.TLShapeId], Math.PI / 2));

    /** Write a layout's new props; `false` when the layout cannot take them. */
    const putLayout = (id: string, next: (props: ArrayLayoutShapeProps, unitsPerMetre: number | undefined) => ArrayLayoutShapeProps | null): boolean => {
        const shape = editor.getShape(id as TL.TLShapeId);
        const props = shape && next(shape.props as unknown as ArrayLayoutShapeProps, canvasScaleOf(editor.getDocumentSettings().meta).unitsPerMetre);
        return props ? write(() => putProps(shape, props)) : false;
    };
    /** The layout's tilt and azimuth on the PV strings and arrays its modules are in; how many took them. */
    const applyFacing = (id: string): number => {
        const props = editor.getShape(id as TL.TLShapeId)?.props as unknown as ArrayLayoutShapeProps | undefined;
        if (!props) return 0;
        const facing = {
            ...(typeof props.tiltDeg === 'number' ? { tiltDeg: props.tiltDeg } : {}),
            ...(typeof props.azimuthDeg === 'number' ? { azimuthDeg: props.azimuthDeg } : {}),
        };
        const used = new Set(props.cells.filter((c) => c >= 1).map((c) => props.strings[c - 1]));
        const strings = [...used].flatMap((stringId) => {
            const shape = stringId ? editor.getShape(stringId as TL.TLShapeId) : undefined;
            const symbol = (shape as unknown as ElectricalShape | undefined)?.props.symbol as ElectricalShapeProps['symbol'] | undefined;
            // A PV string or array faces one way; a lone module's symbol carries no facing.
            return shape && (symbol === 'pv-string' || symbol === 'pv-array') ? [shape] : [];
        });
        if (Object.keys(facing).length === 0 || strings.length === 0) return 0;
        return write(() => strings.forEach((shape) => putProps(shape, { ...shape.props, ...facing }))) ? strings.length : 0;
    };

    /** The drawing's scale; every layout is drawn again at it. */
    const setScale = (unitsPerMetre: number | undefined) => void write(() => writeCanvasScale(editor, unitsPerMetre, (props, upm) => rescaleArrayLayout(props as ArrayLayoutShapeProps, upm)));
    const measured = measure.line && Math.hypot(measure.line.to.x - measure.line.from.x, measure.line.to.y - measure.line.from.y);
    const setScaleFromLine = (metres: number): boolean => {
        const unitsPerMetre = measured === null ? null : scaleFromLine(measured, metres);
        if (unitsPerMetre === null) return false;
        setScale(unitsPerMetre);
        setMeasure(NOT_MEASURING);
        return true;
    };
    /** A locked underlay does not move under the layouts. */
    const lockUnderlays = (isLocked: boolean) => void write(() => editor.store.put(underlaysOf(editor).map((s) => ({ ...s, isLocked }))));
    const toggleTool = (tool: string) => editor.setCurrentTool(editor.getCurrentToolId() === tool ? 'select' : tool);

    useEffect(() => {
        if (!starter || !editable) return;
        if (editor.getCurrentPageShapeIds().size === 0) {
            const at = editor.getViewportPageBounds().center;
            const { shapes, bindings } = solarStarter({ x: Math.round(at.x), y: Math.round(at.y - STARTER_RISE) }, (kind) => (kind === 'shape' ? runtime.createShapeId() : runtime.createBindingId()));
            write(() => {
                editor.createShapes(shapes as unknown as TL.TLShapePartial[]);
                editor.createBindings(bindings as unknown as TL.TLBindingCreate[]);
                editor.selectNone();
            });
            editor.zoomToFit();
        }
        router.replace(pathname, { scroll: false });
    }, [starter, editable, editor, runtime, write, router, pathname]);

    return (
        <>
            <ElectricalPanel
                pageId={pageId}
                editable={editable}
                selection={held.selection}
                selectedCount={held.selected}
                conductorToolActive={held.tool === CONDUCTOR_TOOL_ID}
                onPlace={placeSymbol}
                onConductorTool={() => toggleTool(CONDUCTOR_TOOL_ID)}
                onChange={change}
                onTurn={turn}
                checks={reading?.report ?? null}
                designBasis={reading?.basis ?? {}}
                onDesignBasisChange={(name, value) => void write(() => writeDesignBasis(editor, name, value))}
                onShowShapes={show}
                onPlaceTitleBlock={placeTitleBlock}
                tables={reading?.tables ?? null}
                billSettings={reading?.billSettings ?? {}}
                onMarginChange={(value) => void write(() => writeConductorMargin(editor, value))}
                recordExport={recordExport}
                onPlaceArrayLayout={() => {
                    const props = defaultArrayLayoutProps(canvasScaleOf(editor.getDocumentSettings().meta).unitsPerMetre);
                    place({ type: ARRAY_LAYOUT_SHAPE_TYPE, props }, props);
                }}
                layout={{
                    onChange: (id, next) => putLayout(id, (props, upm) => changeArrayLayout(props, next, upm)),
                    onAssign: (id, indexes, stringId) => putLayout(id, (props) => assignModules(props, indexes, stringId)),
                    onApplyFacing: applyFacing,
                }}
                layoutStrings={reading?.strings ?? []}
                plan={{
                    scale: reading?.scale.unitsPerMetre,
                    onScaleChange: setScale,
                    measureToolActive: held.tool === MEASURE_TOOL_ID,
                    onMeasureTool: () => {
                        setMeasure(NOT_MEASURING);
                        toggleTool(MEASURE_TOOL_ID);
                    },
                    measuredUnits: measure.done ? measured : null,
                    onSetScaleFromLine: setScaleFromLine,
                    onCancelMeasure: () => setMeasure(NOT_MEASURING),
                    underlays: held.underlays,
                    underlaysLocked: held.underlaysLocked,
                    onLockUnderlays: lockUnderlays,
                    onAddUnderlay,
                    arrayLayouts: held.arrayLayouts,
                }}
                lineStyle={{
                    value: reading?.lineStyle ?? 'singleLine',
                    changeable: reading?.conductors === 0,
                    onChange: (style) => void write(() => writeLineStyle(editor, style)),
                }}
                items={{
                    ...items,
                    onLink: setLinking,
                    onUnlink: (id) => change(id, { workItemId: undefined }),
                    onCreateFrom: (id) => {
                        const symbol = editor.getShape(id as TL.TLShapeId) as unknown as ElectricalShape | undefined;
                        if (symbol) items.onCreate([{ shapeId: id, title: words.current.itemTitle(symbol.props) }]);
                    },
                }}
            />
            {linking && <LinkWorkItemDialog onLink={(workItemId) => change(linking, { workItemId })} onClose={() => setLinking(null)} />}
        </>
    );
}
