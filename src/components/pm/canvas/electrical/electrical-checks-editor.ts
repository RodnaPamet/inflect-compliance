/**
 * The electrical checks and tables in the editor (sub-phases 4.6c and 4.6d;
 * owner decisions 406 to 408; its `docs/electrical.md`, "Checks" and "Tables,
 * export and print"): the drawing read from tldraw's store, the checks, the
 * string table and the bill of materials computed again whenever a symbol's,
 * conductor's or title block's values or a terminal binding changes (never when
 * a shape only moves: a move leaves a shape's props object as it was), and the
 * design basis, the conductor margin and (4.6e) the scale written to the
 * canvas's document record as the person's own edit (one undo), each beside the
 * others; the array layouts' modules are read for the string table's membership.
 * Since 4.6h (decision 404) the drawing's line style is read with it (a
 * multi-line drawing's tables through the single-line reading,
 * `electricalTableGraphOf`) and written by `writeLineStyle` while the drawing
 * holds no conductor. (Islestone module A34e; Islestone's
 * `src/components/canvas/electrical/electrical-checks-editor.ts`, same
 * licensor.)
 *
 * Nothing here is stored but the values the person types; the results live
 * in the editor's memory and are computed again on every change.
 *
 * tldraw's runtime is handed in (`react`) by `CanvasEditor.tsx`, the one door
 * to tldraw; this module imports its types only.
 */
import type * as TL from 'tldraw';

import { runElectricalChecks, type ElectricalChecksReport } from '@/lib/pm/electrical/checks/run';
import type { DrawingBinding, DrawingShape } from '@/lib/pm/electrical/checks/graph';
import {
    BILL_OF_MATERIALS_META_KEY,
    billOfMaterialsSettingsOf,
    CONDUCTOR_SHAPE_TYPE,
    DESIGN_BASIS_META_KEY,
    designBasisOf,
    ELECTRICAL_SHAPE_TYPE,
    LINE_STYLE_META_KEY,
    TERMINAL_BINDING_TYPE,
    TITLE_BLOCK_SHAPE_TYPE,
    SCALE_META_KEY,
    canvasScaleOf,
    type BillOfMaterialsSettings,
    type CanvasScale,
    type DesignBasis,
    type DesignBasisFieldName,
    type LineStyle,
} from '@/lib/pm/electrical/spec';
import { ARRAY_LAYOUT_SHAPE_TYPE } from '@/lib/pm/electrical/array-layout-spec';
import { billOfMaterialsOf, electricalTableGraphOf, stringTableOf, titleBlockOf, type ElectricalTables } from '@/lib/pm/electrical/tables';
import { layoutPlacements } from '@/lib/pm/electrical/layout';
import { lineStyleOf } from '@/lib/pm/electrical/multi-line';

/** The drawing as the checks read it, and the objects whose identity says whether it changed. */
function readDrawing(editor: TL.Editor): { shapes: DrawingShape[]; bindings: DrawingBinding[]; meta: unknown; basis: DesignBasis; lineStyle: LineStyle; identity: unknown[] } {
    const shapes: DrawingShape[] = [];
    const bindings: DrawingBinding[] = [];
    const identity: unknown[] = [];
    for (const shape of editor.store.query.records('shape').get()) {
        if (shape.type !== ELECTRICAL_SHAPE_TYPE && shape.type !== CONDUCTOR_SHAPE_TYPE && shape.type !== TITLE_BLOCK_SHAPE_TYPE && shape.type !== ARRAY_LAYOUT_SHAPE_TYPE) continue;
        shapes.push({ id: shape.id, type: shape.type, props: shape.props });
        identity.push(shape.id, shape.props);
    }
    for (const binding of editor.store.query.records('binding').get()) {
        if (binding.type !== TERMINAL_BINDING_TYPE) continue;
        bindings.push({ id: binding.id, type: binding.type, fromId: binding.fromId, toId: binding.toId, props: binding.props });
        identity.push(binding);
    }
    const meta = editor.getDocumentSettings().meta;
    identity.push(meta);
    return { shapes, bindings, meta, basis: designBasisOf(meta), lineStyle: lineStyleOf(meta), identity };
}

const sameIdentity = (a: readonly unknown[], b: readonly unknown[]) => a.length === b.length && a.every((v, i) => v === b[i]);

/** What the watcher hands on: the checks, the tables and what the person typed on the document. */
export interface ElectricalReading {
    report: ElectricalChecksReport;
    basis: DesignBasis;
    tables: ElectricalTables;
    billSettings: BillOfMaterialsSettings;
    /** The drawing's scale (4.6e), from its document record. */
    scale: CanvasScale;
    /** The drawing's PV strings and arrays (4.6e): what an array layout's modules may belong to, by id. */
    strings: LayoutStringOption[];
    /** The drawing's line style (4.6h), and how many conductors it holds (the line style changes only while it holds none). */
    lineStyle: LineStyle;
    conductors: number;
}

/** A PV string or array symbol an array layout's modules may belong to (4.6e). */
export interface LayoutStringOption {
    id: string;
    designation: string;
}

/** The drawing's PV string and array symbols, by id. */
function layoutStringOptions(shapes: readonly DrawingShape[]): LayoutStringOption[] {
    return shapes
        .flatMap((shape) => {
            if (shape.type !== ELECTRICAL_SHAPE_TYPE) return [];
            const props = shape.props as { symbol?: unknown; designation?: unknown };
            if (props.symbol !== 'pv-string' && props.symbol !== 'pv-array') return [];
            return [{ id: shape.id, designation: typeof props.designation === 'string' ? props.designation.trim() : '' }];
        })
        .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/**
 * Run the checks and the tables now and after every change that can change
 * them, handing each new reading to `onReading`. Returns the stop.
 */
export function watchElectricalChecks(editor: TL.Editor, react: typeof TL.react, onReading: (reading: ElectricalReading) => void): () => void {
    let last: unknown[] | null = null;
    return react('canvas electrical checks', () => {
        const drawing = readDrawing(editor);
        if (last && sameIdentity(last, drawing.identity)) return;
        last = drawing.identity;
        const graph = electricalTableGraphOf(drawing);
        const billSettings = billOfMaterialsSettingsOf(drawing.meta);
        onReading({
            report: runElectricalChecks(drawing, drawing.basis),
            basis: drawing.basis,
            tables: {
                stringTable: stringTableOf(graph, drawing.basis, layoutPlacements(drawing.shapes)),
                billOfMaterials: billOfMaterialsOf(graph, billSettings),
                titleBlock: titleBlockOf(drawing.shapes),
            },
            billSettings,
            scale: canvasScaleOf(drawing.meta),
            strings: layoutStringOptions(drawing.shapes),
            lineStyle: drawing.lineStyle,
            conductors: drawing.shapes.filter((shape) => shape.type === CONDUCTOR_SHAPE_TYPE).length,
        });
    });
}

/** Put one key of the document record's `meta` (or take it off, when empty), keeping every other key, as one undoable edit. */
function writeMetaKey(editor: TL.Editor, key: string, value: Record<string, number>): void {
    const document = editor.getDocumentSettings();
    const meta: Record<string, unknown> = { ...(document.meta as Record<string, unknown>) };
    if (Object.keys(value).length > 0) meta[key] = value;
    else delete meta[key];
    editor.run(() => editor.store.put([{ ...document, meta: meta as TL.JsonObject }]));
}

/** Set (or, with `undefined`, take off) one design basis value on the canvas's document record, as one undoable edit. */
export function writeDesignBasis(editor: TL.Editor, name: DesignBasisFieldName, value: number | undefined): void {
    const basis: DesignBasis = { ...designBasisOf(editor.getDocumentSettings().meta) };
    if (value === undefined) delete basis[name];
    else basis[name] = value;
    writeMetaKey(editor, DESIGN_BASIS_META_KEY, basis);
}

/**
 * Set (or, with `undefined`, take off) the drawing's scale (4.6e), and draw
 * every array layout again at it, as one undoable edit: the person's own.
 */
export function writeCanvasScale(editor: TL.Editor, unitsPerMetre: number | undefined, resize: (props: unknown, unitsPerMetre: number | undefined) => unknown): void {
    const document = editor.getDocumentSettings();
    const meta: Record<string, unknown> = { ...(document.meta as Record<string, unknown>) };
    if (unitsPerMetre === undefined) delete meta[SCALE_META_KEY];
    else meta[SCALE_META_KEY] = { unitsPerMetre };
    const layouts = editor.getCurrentPageShapes().filter((s) => s.type === ARRAY_LAYOUT_SHAPE_TYPE);
    editor.run(() => {
        editor.store.put([{ ...document, meta: meta as TL.JsonObject }]);
        const changed = layouts.flatMap((shape) => {
            const props = resize(shape.props, unitsPerMetre);
            return props === shape.props ? [] : [{ ...shape, props } as TL.TLShape];
        });
        if (changed.length > 0) editor.store.put(changed);
    });
}

/** Set (or take off) the bill of materials' conductor margin (4.6d), as one undoable edit. */
export function writeConductorMargin(editor: TL.Editor, value: number | undefined): void {
    const settings: BillOfMaterialsSettings = { ...billOfMaterialsSettingsOf(editor.getDocumentSettings().meta) };
    if (value === undefined) delete settings.conductorMarginPct;
    else settings.conductorMarginPct = value;
    writeMetaKey(editor, BILL_OF_MATERIALS_META_KEY, settings);
}

/**
 * Set the drawing's line style (4.6h), as one undoable edit, only while it
 * holds no conductor (a binding names a terminal of one line style, so a
 * change would leave every conductor end loose): `false` when it holds one.
 * Single-line is written by taking the key off, as a drawing made before
 * 4.6h has none.
 */
export function writeLineStyle(editor: TL.Editor, lineStyle: LineStyle): boolean {
    if (editor.getCurrentPageShapes().some((shape) => shape.type === CONDUCTOR_SHAPE_TYPE)) return false;
    const document = editor.getDocumentSettings();
    const meta: Record<string, unknown> = { ...(document.meta as Record<string, unknown>) };
    if (lineStyle === 'multiLine') meta[LINE_STYLE_META_KEY] = lineStyle;
    else delete meta[LINE_STYLE_META_KEY];
    editor.run(() => editor.store.put([{ ...document, meta: meta as TL.JsonObject }]));
    return true;
}
