/**
 * The string table and the bill of materials of an electrical design (Islestone
 * module A34a; Islestone's `src/lib/electrical/tables.ts`, sub-phase 4.6d, same
 * licensor; its owner decision 408, "Outputs"; the 4.6 map's "Outputs (decision
 * 408)"; its ADR 0006 "String table", "Bill of materials" and "Title block"; its
 * `docs/electrical.md`, "Tables, export and print").
 *
 * Both are computed from the drawing's records alone, by these pure functions,
 * on every read: the side panel runs them over the editor's records on every
 * change, the print view over the stored projection's. Nothing is stored.
 *
 *   - **The string table**: one row per string symbol (a PV string, a PV
 *     array standing for its strings in parallel, or a lone PV module), with
 *     the inputs it feeds (4.6c's graph and its `inputsOf`, the one reading
 *     of which strings reach which MPPT input), its module, its modules in
 *     series and strings in parallel, its orientation, its highest
 *     open-circuit voltage and its working voltage at the hottest and coldest
 *     cell (4.6c's `calculations.ts`, read as the checks read them), its
 *     module's short-circuit current, the fuses on its own branch (4.6c's
 *     `branchFuses`) and the conductors on its output. A figure whose inputs
 *     the drawing lacks is left empty. The commissioning columns (IEC
 *     62446-1's tests) are written empty for the person to fill in. Since
 *     4.6e (decision 414) a row also says how many modules the drawing's
 *     array layouts place in the string and in which layouts (the map's
 *     "the string table then reads membership from the layout",
 *     `layout.ts`'s `layoutPlacements`).
 *   - **The bill of materials**: counts by symbol and product (manufacturer
 *     and model) or, for a symbol drawn with neither, by its rating (every
 *     value it carries that describes the equipment: the spec's fields less
 *     its text and its per-design ones), PV modules counted as modules
 *     (modules in series times strings in parallel), a battery as its bank's
 *     modules (in series times in parallel, each one when not drawn), and conductors' lengths
 *     by system, cable type, cores, cross-section and material, with the
 *     margin the person sets (`meta.billOfMaterials`) and rounded up to whole
 *     metres to order. A symbol the installer does not supply (the spec's
 *     `procured: false`: the grid connection point, a load) is left out.
 *     Prices and suppliers are out (the map: procurement is not the module's).
 *
 * Every list is in a stable order (designations compared as numbers where
 * they hold numbers, then ids), so the same records give the same tables in
 * any order. Each line has a key (`BILL_OF_MATERIALS_LINE_KEY_PATTERN`) the
 * "Create work items" route takes as a row's source.
 *
 * Client-safe and pure.
 */
import { neutralizeCsvCell } from '@/lib/csv/format-csv';

import { stringVocMax, voltageAt } from './checks/calculations';
import { buildElectricalGraph, terminalKey, type DrawingBinding, type DrawingShape, type ElectricalGraph, type GraphSymbol } from './checks/graph';
import { singleLineReading } from './checks/cores';
import { lineStyleOf } from './multi-line';
import { branchFuses, GENERATORS, inputsOf, stringData } from './checks/run';
import { layoutPlacements, type LayoutPlacement, type StringPlacement } from './layout';
import {
    BILL_OF_MATERIALS_LINE_KEY_PATTERN,
    BILL_OF_MATERIALS_META_KEY,
    billOfMaterialsSettingsOf,
    CONDUCTOR_SHAPE_TYPE,
    designBasisOf,
    ELECTRICAL_FIELDS,
    ELECTRICAL_SHAPE_TYPE,
    ELECTRICAL_SYMBOL_IDS,
    ELECTRICAL_SYMBOLS,
    isTitleBlockDate,
    symbolFields,
    TERMINAL_BINDING_TYPE,
    TITLE_BLOCK_FIELDS,
    TITLE_BLOCK_SHAPE_TYPE,
    type BillOfMaterialsSettings,
    type DesignBasis,
    type ElectricalFieldName,
    type ElectricalFieldSpec,
    type ElectricalSymbolId,
    type ElectricalSymbolSpec,
    type TerminalSystem,
    type TitleBlockShapeProps,
} from './spec';
import { ARRAY_LAYOUT_SHAPE_TYPE } from './array-layout-spec';

export { BILL_OF_MATERIALS_LINE_KEY_PATTERN, BILL_OF_MATERIALS_META_KEY };

const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() !== '' ? v.trim() : undefined);
const round = (n: number, digits = 2) => Math.round(n * 10 ** digits) / 10 ** digits;
const byId = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Designations compared as a person reads them (`S2` before `S10`), then by id: the same order in the browser and on the server. */
const COLLATOR = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });
export function compareNamed(a: { name: string; id: string }, b: { name: string; id: string }): number {
    return COLLATOR.compare(a.name, b.name) || byId(a.id, b.id);
}

// ─── The string table ─────────────────────────────────────────────────────

/** An input a string feeds: its inverter's (or charge controller's) symbol and the terminal. */
export interface StringTableInput {
    id: string;
    designation: string;
    symbol: ElectricalSymbolId;
    terminalId: string;
}
export interface StringTableFuse {
    id: string;
    designation: string;
    ratedCurrentA?: number;
}
export interface StringTableCable {
    id: string;
    designation: string;
    system: TerminalSystem;
    cableType?: string;
    cores?: number;
    crossSectionMm2?: string;
    material?: string;
    lengthM?: number;
}
export interface StringTableRow {
    /** The string symbol's shape id. */
    id: string;
    designation: string;
    symbol: ElectricalSymbolId;
    inputs: StringTableInput[];
    manufacturer?: string;
    model?: string;
    modulesInSeries?: number;
    stringsInParallel?: number;
    azimuthDeg?: number;
    tiltDeg?: number;
    /** The highest open-circuit voltage, at the lowest design temperature (V). */
    vocMaxV?: number;
    /** The working voltage at the highest cell temperature (V). */
    vmpHotV?: number;
    /** The working voltage at the lowest design temperature (V). */
    vmpColdV?: number;
    iscA?: number;
    fuses: StringTableFuse[];
    cables: StringTableCable[];
    /** The array layouts that place modules in this string (4.6e), by designation then id; empty when none. */
    layouts: LayoutPlacement[];
    /** How many modules the layouts place in this string (4.6e); absent when none does. */
    placedModules?: number;
    /** The work item the string's symbol is linked to (decision 409). */
    workItemId?: string;
}

/**
 * A string's voltages as the checks read them (4.6c's `run.ts`: Voc,max at
 * the lowest design temperature; the working voltage at the hottest and
 * coldest cell with βVoc standing for Vmp's coefficient, its rule 9),
 * through the checks' own arithmetic. `tests/unit/pm/electrical/tables.test.ts`
 * holds these equal to the figures the checks report for the same drawing.
 */
function stringVoltages(values: Readonly<Record<string, unknown>>, ns: number | undefined, basis: DesignBasis): Pick<StringTableRow, 'vocMaxV' | 'vmpHotV' | 'vmpColdV'> {
    const voc = num(values.vocV);
    const vmp = num(values.vmpV);
    const beta = num(values.tempCoeffVocPctPerK);
    const tMin = num(basis.minDesignTempC);
    const tMax = num(basis.maxCellTempC);
    if (ns === undefined || beta === undefined) return {};
    return {
        ...(voc !== undefined && tMin !== undefined ? { vocMaxV: round(stringVocMax(ns, voc, beta, tMin)) } : {}),
        ...(vmp !== undefined && tMax !== undefined ? { vmpHotV: round(voltageAt(ns, vmp, beta, tMax)) } : {}),
        ...(vmp !== undefined && tMin !== undefined ? { vmpColdV: round(voltageAt(ns, vmp, beta, tMin)) } : {}),
    };
}

export function cableOf(graph: ElectricalGraph, id: string): StringTableCable | null {
    const c = graph.conductors.get(id);
    if (!c) return null;
    const v = c.values;
    return {
        id,
        designation: str(v.designation) ?? '',
        system: c.system,
        ...(str(v.cableType) ? { cableType: str(v.cableType) } : {}),
        ...(num(v.cores) !== undefined ? { cores: num(v.cores) } : {}),
        ...(str(v.crossSectionMm2) ? { crossSectionMm2: str(v.crossSectionMm2) } : {}),
        ...(str(v.material) ? { material: str(v.material) } : {}),
        ...(num(v.lengthM) !== undefined ? { lengthM: num(v.lengthM) } : {}),
    };
}

/**
 * The string table of a drawing's graph and design basis (module docblock),
 * with each string's modules in the drawing's array layouts (4.6e;
 * `layoutPlacements`), none when no placements are given.
 */
export function stringTableOf(graph: ElectricalGraph, basis: DesignBasis, placements: ReadonlyMap<string, StringPlacement> = new Map()): StringTableRow[] {
    const inputsOfString = new Map<string, StringTableInput[]>();
    for (const input of inputsOf(graph)) {
        for (const st of input.strings) {
            const list = inputsOfString.get(st.symbol.id) ?? [];
            list.push({ id: input.owner.id, designation: str(input.owner.values.designation) ?? '', symbol: input.owner.symbol, terminalId: input.terminalId });
            inputsOfString.set(st.symbol.id, list);
        }
    }
    const rows: StringTableRow[] = [];
    for (const s of graph.symbols.values()) {
        if (!GENERATORS.has(s.symbol)) continue;
        const st = stringData(s);
        const v = s.values;
        const inputs = (inputsOfString.get(s.id) ?? []).sort((a, b) => compareNamed({ name: a.designation, id: `${a.id}#${a.terminalId}` }, { name: b.designation, id: `${b.id}#${b.terminalId}` }));
        const fuses = branchFuses(graph, st)
            .map((f) => ({ id: f.id, designation: str(f.values.designation) ?? '', ...(num(f.values.ratedCurrentA) !== undefined ? { ratedCurrentA: num(f.values.ratedCurrentA) } : {}) }))
            .sort((a, b) => compareNamed({ name: a.designation, id: a.id }, { name: b.designation, id: b.id }));
        const cables = (graph.attached.get(terminalKey(s.id, 'dc')) ?? [])
            .map((id) => cableOf(graph, id))
            .filter((c): c is StringTableCable => c !== null)
            .sort((a, b) => compareNamed({ name: a.designation, id: a.id }, { name: b.designation, id: b.id }));
        rows.push({
            id: s.id,
            designation: str(v.designation) ?? '',
            symbol: s.symbol,
            inputs,
            ...(str(v.manufacturer) ? { manufacturer: str(v.manufacturer) } : {}),
            ...(str(v.model) ? { model: str(v.model) } : {}),
            ...(st.ns !== undefined ? { modulesInSeries: st.ns } : {}),
            ...(st.np !== undefined ? { stringsInParallel: st.np } : {}),
            ...(num(v.azimuthDeg) !== undefined ? { azimuthDeg: num(v.azimuthDeg) } : {}),
            ...(num(v.tiltDeg) !== undefined ? { tiltDeg: num(v.tiltDeg) } : {}),
            ...stringVoltages(v, st.ns, basis),
            ...(num(v.iscA) !== undefined ? { iscA: num(v.iscA) } : {}),
            fuses,
            cables,
            layouts: [...(placements.get(s.id)?.layouts ?? [])].sort((a, b) => compareNamed({ name: a.designation, id: a.id }, { name: b.designation, id: b.id })),
            ...(placements.get(s.id)?.modules ? { placedModules: placements.get(s.id)!.modules } : {}),
            ...(str(v.workItemId) ? { workItemId: str(v.workItemId) } : {}),
        });
    }
    return rows.sort((a, b) => compareNamed({ name: a.designation, id: a.id }, { name: b.designation, id: b.id }));
}

// ─── The bill of materials ────────────────────────────────────────────────

/** One value a line is counted by (a symbol drawn with no manufacturer or model). */
export interface BillOfMaterialsRating {
    name: ElectricalFieldName;
    value: number | string;
}
export interface BillOfMaterialsEquipmentLine {
    kind: 'equipment';
    key: string;
    /** The symbol; every PV symbol's modules are counted on a `pv-module` line. */
    symbol: ElectricalSymbolId;
    manufacturer?: string;
    model?: string;
    /** What the line is counted by when it names no product: the symbol's values, in the spec's order. */
    ratings: BillOfMaterialsRating[];
    /** How many: symbols, or PV modules for a PV line. */
    quantity: number;
    /** PV symbols on the line whose module count the drawing lacks (not in `quantity`). */
    uncounted: number;
    symbolIds: string[];
}
export interface BillOfMaterialsConductorLine {
    kind: 'conductor';
    key: string;
    system: TerminalSystem;
    cableType?: string;
    cores?: number;
    crossSectionMm2?: string;
    material?: string;
    /** The drawn lengths added up (m). */
    lengthM: number;
    /** To order: `lengthM` with the margin, rounded up to whole metres. */
    orderLengthM: number;
    /** Conductors on the line drawn with no length (not in `lengthM`). */
    unmeasured: number;
    conductorIds: string[];
}
export type BillOfMaterialsLine = BillOfMaterialsEquipmentLine | BillOfMaterialsConductorLine;

export interface BillOfMaterials {
    lines: BillOfMaterialsLine[];
    /** The conductor margin applied (%), 0 when none is set. */
    conductorMarginPct: number;
}

/** A field that describes the equipment, not how a design uses it, nor free text: what a line is counted by. */
function isRating(name: ElectricalFieldName): boolean {
    const spec = ELECTRICAL_FIELDS[name] as ElectricalFieldSpec;
    return spec.kind !== 'text' && spec.perDesign !== true;
}

/** FNV-1a over a line's grouping text, as eight hex digits: a key that names the line, stable across reads. */
function shortHash(text: string): string {
    let h = 0x811c9dc5;
    for (let i = 0; i < text.length; i += 1) {
        h ^= text.charCodeAt(i);
        h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h.toString(16).padStart(8, '0');
}

const SYMBOL_ORDER = new Map<string, number>(ELECTRICAL_SYMBOL_IDS.map((id, i) => [id, i]));
const PV_SYMBOL: ElectricalSymbolId = 'pv-module';

/** PV modules a PV symbol stands for: one module, Ns, or Ns × Np; `undefined` when the drawing lacks a count. */
function moduleCount(s: GraphSymbol): number | undefined {
    const st = stringData(s);
    return st.ns !== undefined && st.np !== undefined ? st.ns * st.np : undefined;
}

/** What one symbol is counted by on its line, and the line's grouping text. */
function equipmentIdentity(s: GraphSymbol): { symbol: ElectricalSymbolId; manufacturer?: string; model?: string; ratings: BillOfMaterialsRating[]; group: string } {
    const symbol = GENERATORS.has(s.symbol) ? PV_SYMBOL : s.symbol;
    const manufacturer = str(s.values.manufacturer);
    const model = str(s.values.model);
    if (manufacturer || model) {
        return { symbol, ...(manufacturer ? { manufacturer } : {}), ...(model ? { model } : {}), ratings: [], group: JSON.stringify([symbol, 'product', (manufacturer ?? '').toLowerCase(), (model ?? '').toLowerCase()]) };
    }
    // A PV symbol is counted by its module's datasheet, the fields a module, a string and an array share.
    const ratings = symbolFields(symbol)
        .map((f) => f.name)
        .filter(isRating)
        .flatMap((name) => {
            const value = s.values[name];
            return typeof value === 'number' || typeof value === 'string' ? [{ name, value }] : [];
        });
    return { symbol, ratings, group: JSON.stringify([symbol, 'rating', ratings.map((r) => [r.name, r.value])]) };
}

function lineLabel(line: BillOfMaterialsLine): string {
    if (line.kind === 'conductor') return [line.system, line.cableType ?? '', line.cores ?? '', line.crossSectionMm2 ?? '', line.material ?? ''].join(' ');
    return [line.manufacturer ?? '', line.model ?? '', ...line.ratings.map((r) => `${r.name} ${r.value}`)].join(' ');
}

const CROSS_SECTION = (v: string | undefined) => (v === undefined ? -1 : Number(v));

/** The bill of materials of a drawing's graph (module docblock). */
export function billOfMaterialsOf(graph: ElectricalGraph, settings: BillOfMaterialsSettings): BillOfMaterials {
    const margin = num(settings.conductorMarginPct) ?? 0;
    const equipment = new Map<string, BillOfMaterialsEquipmentLine>();
    for (const s of [...graph.symbols.values()].sort((a, b) => byId(a.id, b.id))) {
        if ((ELECTRICAL_SYMBOLS[s.symbol] as ElectricalSymbolSpec).procured === false) continue;
        const identity = equipmentIdentity(s);
        const line = equipment.get(identity.group) ?? {
            kind: 'equipment' as const,
            key: '',
            symbol: identity.symbol,
            ...(identity.manufacturer ? { manufacturer: identity.manufacturer } : {}),
            ...(identity.model ? { model: identity.model } : {}),
            ratings: identity.ratings,
            quantity: 0,
            uncounted: 0,
            symbolIds: [],
        };
        if (GENERATORS.has(s.symbol)) {
            const n = moduleCount(s);
            if (n === undefined) line.uncounted += 1;
            else line.quantity += n;
        } else if (s.symbol === 'battery') {
            // A battery symbol stands for its bank: modules in series times in parallel, each one when not drawn.
            line.quantity += (num(s.values.modulesInSeries) ?? 1) * (num(s.values.modulesInParallel) ?? 1);
        } else {
            line.quantity += 1;
        }
        line.symbolIds.push(s.id);
        equipment.set(identity.group, line);
    }
    const conductors = new Map<string, BillOfMaterialsConductorLine & { group: string }>();
    for (const c of [...graph.conductors.values()].sort((a, b) => byId(a.id, b.id))) {
        const v = c.values;
        const cableType = str(v.cableType);
        const cores = num(v.cores);
        const crossSectionMm2 = str(v.crossSectionMm2);
        const material = str(v.material);
        const group = JSON.stringify(['conductor', c.system, (cableType ?? '').toLowerCase(), cores ?? null, crossSectionMm2 ?? null, material ?? null]);
        const line = conductors.get(group) ?? {
            kind: 'conductor' as const,
            key: '',
            group,
            system: c.system,
            ...(cableType ? { cableType } : {}),
            ...(cores !== undefined ? { cores } : {}),
            ...(crossSectionMm2 ? { crossSectionMm2 } : {}),
            ...(material ? { material } : {}),
            lengthM: 0,
            orderLengthM: 0,
            unmeasured: 0,
            conductorIds: [],
        };
        const length = num(v.lengthM);
        if (length === undefined) line.unmeasured += 1;
        else line.lengthM += length;
        line.conductorIds.push(c.id);
        conductors.set(group, line);
    }
    const equipmentLines = [...equipment.entries()]
        .map(([group, line]) => ({ group, line }))
        .sort(
            (a, b) =>
                (SYMBOL_ORDER.get(a.line.symbol) ?? 0) - (SYMBOL_ORDER.get(b.line.symbol) ?? 0) ||
                // Named products first, then lines counted by their ratings.
                Number(a.line.ratings.length > 0) - Number(b.line.ratings.length > 0) ||
                COLLATOR.compare(lineLabel(a.line), lineLabel(b.line)) ||
                byId(a.group, b.group),
        );
    const conductorLines = [...conductors.values()]
        .map((line) => {
            const lengthM = round(line.lengthM);
            // Rounded up to whole metres, a hair's breadth of floating point never adding one.
            const orderLengthM = Math.ceil(round(lengthM * (1 + margin / 100), 6) - 1e-9);
            return { ...line, lengthM, orderLengthM: Math.max(0, orderLengthM) };
        })
        .sort(
            (a, b) =>
                a.system.localeCompare(b.system) ||
                COLLATOR.compare(a.cableType ?? '', b.cableType ?? '') ||
                CROSS_SECTION(a.crossSectionMm2) - CROSS_SECTION(b.crossSectionMm2) ||
                COLLATOR.compare(lineLabel(a), lineLabel(b)) ||
                byId(a.group, b.group),
        );
    const used = new Set<string>();
    const keyed = (base: string): string => {
        let key = base;
        for (let i = 2; used.has(key); i += 1) key = `${base}-${i}`;
        used.add(key);
        return key;
    };
    const lines: BillOfMaterialsLine[] = [
        ...equipmentLines.map(({ group, line }) => ({ ...line, key: keyed(`${line.symbol}-${shortHash(group)}`) })),
        ...conductorLines.map(({ group, ...line }) => ({ ...line, key: keyed(`conductor-${shortHash(group)}`) })),
    ];
    return { lines, conductorMarginPct: margin };
}

// ─── The title block ──────────────────────────────────────────────────────

/** A drawing's title block (decision 408): the first by id, its fields as typed; `null` when the drawing has none. */
export function titleBlockOf(shapes: readonly DrawingShape[]): TitleBlockShapeProps | null {
    const blocks = shapes.filter((s) => s.type === TITLE_BLOCK_SHAPE_TYPE).sort((a, b) => byId(a.id, b.id));
    const first = blocks[0];
    if (!first || !first.props || typeof first.props !== 'object') return null;
    const props = first.props as Record<string, unknown>;
    const out = {} as TitleBlockShapeProps;
    for (const field of TITLE_BLOCK_FIELDS) {
        const v = props[field];
        out[field] = typeof v === 'string' && (field !== 'date' || isTitleBlockDate(v)) ? v : '';
    }
    return out;
}

// ─── From records ─────────────────────────────────────────────────────────

/** What the tables read from a drawing: its symbols, conductors, terminal bindings and document record. */
export interface ElectricalTables {
    stringTable: StringTableRow[];
    billOfMaterials: BillOfMaterials;
    titleBlock: TitleBlockShapeProps | null;
}

/** A canvas record as the tables read it (the editor's, or a stored projection's). */
export type ElectricalSourceRecord = { typeName?: unknown; id?: unknown; type?: unknown; fromId?: unknown; toId?: unknown; props?: unknown; meta?: unknown };

/** What a drawing's records hold for the tables: its symbols, conductors, title blocks and layouts, its terminal bindings and its document `meta`. */
export interface ElectricalDrawingParts {
    shapes: DrawingShape[];
    bindings: DrawingBinding[];
    meta: unknown;
}

/** The parts of a set of canvas records the tables (and 4.6g's pack) read. */
export function electricalDrawingOf(records: ReadonlyArray<ElectricalSourceRecord>): ElectricalDrawingParts {
    const shapes: DrawingShape[] = [];
    const bindings: DrawingBinding[] = [];
    let meta: unknown = {};
    for (const r of records) {
        if (!r || typeof r.id !== 'string' || typeof r.type !== 'string') {
            if (r && r.typeName === 'document') meta = r.meta;
            continue;
        }
        if (r.typeName === 'shape' && (r.type === ELECTRICAL_SHAPE_TYPE || r.type === CONDUCTOR_SHAPE_TYPE || r.type === TITLE_BLOCK_SHAPE_TYPE || r.type === ARRAY_LAYOUT_SHAPE_TYPE)) {
            shapes.push({ id: r.id, type: r.type, props: r.props });
        } else if (r.typeName === 'binding' && r.type === TERMINAL_BINDING_TYPE && typeof r.fromId === 'string' && typeof r.toId === 'string') {
            bindings.push({ id: r.id, type: r.type, fromId: r.fromId, toId: r.toId, props: r.props });
        }
    }
    return { shapes, bindings, meta };
}

/** The tables of a drawing's parts and its graph (built once by a caller that reads the graph too). */
export function electricalTablesOfGraph(parts: ElectricalDrawingParts, graph: ElectricalGraph): ElectricalTables {
    return {
        stringTable: stringTableOf(graph, designBasisOf(parts.meta), layoutPlacements(parts.shapes)),
        billOfMaterials: billOfMaterialsOf(graph, billOfMaterialsSettingsOf(parts.meta)),
        titleBlock: titleBlockOf(parts.shapes),
    };
}

/**
 * The graph the tables (and 4.6g's pack) read: the drawing's own on a
 * single-line drawing; on a multi-line one (4.6h) its single-line reading,
 * every core read as its terminal and every drawn conductor kept (`cores.ts`),
 * so a string meets its input as 4.6c reads it and the bill of materials
 * counts each conductor as drawn.
 */
export function electricalTableGraphOf(parts: Pick<ElectricalDrawingParts, 'shapes' | 'bindings' | 'meta'>): ElectricalGraph {
    const lineStyle = lineStyleOf(parts.meta);
    const drawing = { shapes: parts.shapes, bindings: parts.bindings, lineStyle };
    const graph = buildElectricalGraph(drawing);
    return lineStyle === 'multiLine' ? buildElectricalGraph(singleLineReading(graph, drawing, { oneConductorPerCircuit: false })) : graph;
}

/** The tables of a set of canvas records (the editor's, or a stored projection's): its shapes, bindings and document `meta`. */
export function electricalTablesOf(records: ReadonlyArray<ElectricalSourceRecord>): ElectricalTables {
    const parts = electricalDrawingOf(records);
    return electricalTablesOfGraph(parts, electricalTableGraphOf(parts));
}

// ─── CSV ──────────────────────────────────────────────────────────────────

/** One cell of an exported table, typed so a page and the CSV write a number alike. */
export type ElectricalTableCell = { kind: 'text'; value: string } | { kind: 'number'; value: number; decimals: number } | { kind: 'empty' };

export interface ElectricalExportTable {
    header: string[];
    rows: ElectricalTableCell[][];
}

/** The table as the platform's CSV writer takes it (`toCsv`, `src/lib/csv/format-csv.ts`): every cell its text. */
export function electricalTableLines(table: ElectricalExportTable): string[][] {
    return [table.header, ...table.rows.map((row) => row.map((cell) => (cell.kind === 'empty' ? '' : cell.kind === 'number' ? cell.value.toFixed(cell.decimals) : cell.value)))];
}

/** The string table's columns, in order: the drawing's values, then the commissioning measurements left empty (IEC 62446-1's tests). */
export const STRING_TABLE_COLUMNS = [
    'designation',
    'inputs',
    'module',
    'modulesInSeries',
    'stringsInParallel',
    'azimuthDeg',
    'tiltDeg',
    'layouts',
    'placedModules',
    'vocMaxV',
    'vmpHotV',
    'vmpColdV',
    'iscA',
    'fuses',
    'cables',
    'measuredVocV',
    'measuredIscA',
    'insulationResistanceMohm',
] as const;
export type StringTableColumn = (typeof STRING_TABLE_COLUMNS)[number];

/** The bill of materials' columns, in order. */
export const BILL_OF_MATERIALS_COLUMNS = ['item', 'description', 'quantity', 'unit', 'drawnLengthM', 'note'] as const;
export type BillOfMaterialsColumn = (typeof BILL_OF_MATERIALS_COLUMNS)[number];

/** How a caller words what is not a plain value (its own copy, so the module holds none). */
export interface StringTableWords {
    header: Record<StringTableColumn, string>;
    input: (input: StringTableInput) => string;
    fuse: (fuse: StringTableFuse) => string;
    cable: (cable: StringTableCable) => string;
    module: (row: StringTableRow) => string;
    /** One layout a string has modules in (4.6e). */
    layout: (layout: LayoutPlacement) => string;
}
export interface BillOfMaterialsWords {
    header: Record<BillOfMaterialsColumn, string>;
    item: (line: BillOfMaterialsLine) => string;
    description: (line: BillOfMaterialsLine) => string;
    unit: (line: BillOfMaterialsLine) => string;
    note: (line: BillOfMaterialsLine) => string;
}

function textCell(value: string | undefined, spreadsheet: boolean): ElectricalTableCell {
    if (value === undefined || value === '') return { kind: 'empty' };
    return { kind: 'text', value: spreadsheet ? neutralizeCsvCell(value) : value };
}

/** Where a table goes: a spreadsheet (the CSV: every text cell neutralised, the default) or a printed page (the text as typed). */
export interface TableExportOptions {
    spreadsheet?: boolean;
}
function numberCell(value: number | undefined, decimals = 2): ElectricalTableCell {
    if (value === undefined) return { kind: 'empty' };
    const places = Number.isInteger(value) ? 0 : decimals;
    return { kind: 'number', value, decimals: places };
}

/**
 * The string table as an export table (`electricalTableLines` hands it to the
 * platform's CSV writer): every text cell neutralised against formula
 * injection as every export's is (a designation is the person's text) unless it goes to a printed page, numbers as
 * numbers, the commissioning columns empty.
 */
export function stringTableExport(rows: readonly StringTableRow[], words: StringTableWords, options: TableExportOptions = {}): ElectricalExportTable {
    const sheet = options.spreadsheet !== false;
    const textCell_ = (v: string | undefined) => textCell(v, sheet);
    return {
        header: STRING_TABLE_COLUMNS.map((c) => (sheet ? neutralizeCsvCell(words.header[c]) : words.header[c])),
        rows: rows.map((row): ElectricalTableCell[] => {
            const cells: Record<StringTableColumn, ElectricalTableCell> = {
                designation: textCell_(row.designation),
                inputs: textCell_(row.inputs.map(words.input).join('; ')),
                module: textCell_(words.module(row)),
                modulesInSeries: numberCell(row.modulesInSeries, 0),
                stringsInParallel: numberCell(row.stringsInParallel, 0),
                azimuthDeg: numberCell(row.azimuthDeg),
                tiltDeg: numberCell(row.tiltDeg),
                layouts: textCell_(row.layouts.map(words.layout).join('; ')),
                placedModules: numberCell(row.placedModules, 0),
                vocMaxV: numberCell(row.vocMaxV),
                vmpHotV: numberCell(row.vmpHotV),
                vmpColdV: numberCell(row.vmpColdV),
                iscA: numberCell(row.iscA),
                fuses: textCell_(row.fuses.map(words.fuse).join('; ')),
                cables: textCell_(row.cables.map(words.cable).join('; ')),
                measuredVocV: { kind: 'empty' },
                measuredIscA: { kind: 'empty' },
                insulationResistanceMohm: { kind: 'empty' },
            };
            return STRING_TABLE_COLUMNS.map((c) => cells[c]);
        }),
    };
}

/** The bill of materials as an export table, as the string table's is. */
export function billOfMaterialsExport(bill: BillOfMaterials, words: BillOfMaterialsWords, options: TableExportOptions = {}): ElectricalExportTable {
    const sheet = options.spreadsheet !== false;
    const textCell_ = (v: string | undefined) => textCell(v, sheet);
    return {
        header: BILL_OF_MATERIALS_COLUMNS.map((c) => (sheet ? neutralizeCsvCell(words.header[c]) : words.header[c])),
        rows: bill.lines.map((line): ElectricalTableCell[] => {
            const cells: Record<BillOfMaterialsColumn, ElectricalTableCell> = {
                item: textCell_(words.item(line)),
                description: textCell_(words.description(line)),
                quantity: numberCell(line.kind === 'conductor' ? line.orderLengthM : line.quantity, 0),
                unit: textCell_(words.unit(line)),
                drawnLengthM: line.kind === 'conductor' ? numberCell(line.lengthM) : { kind: 'empty' },
                note: textCell_(words.note(line)),
            };
            return BILL_OF_MATERIALS_COLUMNS.map((c) => cells[c]);
        }),
    };
}
