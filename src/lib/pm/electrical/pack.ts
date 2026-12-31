/**
 * The documentation pack of an electrical design (Islestone module A34h;
 * Islestone's `src/lib/electrical/pack.ts`, sub-phase 4.6g, same licensor; its
 * owner decisions 408 and 593; its `docs/electrical.md`, "The documentation pack
 * and its PDF"): what the pack says about a drawing, read from its records alone
 * on every read. Its print view runs it on the server and the job that makes its
 * PDF in the worker; nothing is stored.
 *
 * It is arranged after the design documentation IEC 62446-1 (2016 with its
 * amendment 1 of 2018, clause 4) asks for, and it is no declaration of conformity
 * with that standard or any other. What a canvas does not hold (the mechanical
 * design, operation and maintenance, test results) is named as missing.
 *
 *   - **System data**: the PV modules the drawing counts (modules in series times
 *     strings in parallel, as the bill of materials counts them) and the symbols it
 *     cannot count, their module types, the strings, the DC peak power and the
 *     inverters' rated AC power, each a sum marked partial when a symbol lacks its
 *     value, and the batteries. Sums of the values typed: nothing is compared with
 *     a limit.
 *   - **Devices**: every symbol of a section, by designation, with its product, its
 *     location and every other value it carries, in the spec's order.
 *   - **Earthing conductors**: every protective earth conductor, as the string table
 *     words a cable.
 *   - **Underlays** (A34i): each image and the file its asset names. Which are drawn
 *     is {@link planPackUnderlays}'s: only one whose file is available and has its
 *     checked preview copy; every other one is named with why it is not drawn.
 *
 * Client-safe and pure.
 */
import { canvasAttachmentIdOf, IMAGE_SHAPE_TYPE } from '@/lib/pm/canvas/schema';

import type { GraphSymbol } from './checks/graph';
import { GENERATORS, stringData } from './checks/run';
import { ELECTRICAL_FIELDS, symbolFields, type ElectricalFieldName, type ElectricalFieldSpec, type ElectricalSymbolId } from './spec';
import {
    cableOf,
    compareNamed,
    electricalDrawingOf,
    electricalTableGraphOf,
    electricalTablesOfGraph,
    type BillOfMaterialsRating,
    type ElectricalSourceRecord,
    type ElectricalTables,
    type StringTableCable,
} from './tables';

/** The sections of devices, each a set of symbols (IEC 62446-1's equipment, protection and earthing details). */
export const PACK_DEVICE_SECTIONS = {
    conversion: ['inverter', 'hybrid-inverter', 'charge-controller', 'optimiser', 'battery', 'mv-transformer'],
    protection: [
        'combiner-box',
        'fuse',
        'isolator',
        'spd',
        'breaker',
        'rcd',
        'rcbo',
        'changeover-switch',
        'distribution-board',
        'ring-main-unit',
        'mv-switchgear',
        'mv-circuit-breaker',
        'protection-relay',
    ],
    earthing: ['earth-electrode', 'earthing-terminal'],
    grid: ['grid-connection', 'mv-grid-connection', 'meter'],
} as const satisfies Record<string, readonly ElectricalSymbolId[]>;
export type PackDeviceSection = keyof typeof PACK_DEVICE_SECTIONS;
export const PACK_DEVICE_SECTION_IDS = Object.keys(PACK_DEVICE_SECTIONS) as PackDeviceSection[];

/** The fields a device row names on its own, not among its values. */
const NAMED_FIELDS: ReadonlySet<string> = new Set(['manufacturer', 'model', 'location']);

/** One device as the pack lists it. */
export interface PackDevice {
    id: string;
    designation: string;
    symbol: ElectricalSymbolId;
    manufacturer?: string;
    model?: string;
    location?: string;
    /** Every other value it carries, in the spec's order (text values as typed). */
    values: BillOfMaterialsRating[];
}

/** A module type the strings use. */
export interface PackModuleType {
    manufacturer?: string;
    model?: string;
    pmaxWp?: number;
}

export interface PackSystemData {
    /** PV modules the drawing counts. */
    pvModules: number;
    /** PV symbols whose module count the drawing lacks (not in `pvModules`). */
    pvModulesUncounted: number;
    /** The distinct module types of the PV symbols, by manufacturer then model. */
    moduleTypes: PackModuleType[];
    /** Rows of the string table. */
    strings: number;
    /** Σ modules × Pmax over the PV symbols that state both (Wp); absent when none does. */
    dcPeakPowerWp?: number;
    /** A PV symbol lacks a count or its module's Pmax, so the sum leaves it out. */
    dcPeakPowerPartial: boolean;
    /** Inverters and hybrid inverters drawn. */
    inverters: number;
    /** Σ their rated AC power (kW); absent when none states it. */
    inverterAcPowerKw?: number;
    inverterAcPowerPartial: boolean;
    /** Battery symbols drawn. */
    batteries: number;
}

export interface ElectricalPack {
    tables: ElectricalTables;
    system: PackSystemData;
    devices: Record<PackDeviceSection, PackDevice[]>;
    /** The protective earth conductors, as the string table words a cable. */
    earthingConductors: StringTableCable[];
    /** The drawing's images (its underlays), in drawing order: each drawn from its checked preview copy or named as not drawn (decision 593). */
    underlays: PackUnderlay[];
}

// ─── Underlays (owner decision 593) ───────────────────────────────────────

/** An image shape on the drawing and the embedded attachment its asset names (`null`: none it can name). */
export interface PackUnderlay {
    shapeId: string;
    attachmentId: string | null;
}

/** At most this many underlays are drawn in one PDF; the rest are named as past the limit. */
export const PACK_PDF_UNDERLAYS_MAX = 20;
/** At most this many bytes of one underlay's preview copy are read for the PDF. */
export const PACK_PDF_UNDERLAY_READ_MAX_BYTES = 32 * 1024 * 1024;
/** At most this many bytes of preview copies are read for one PDF in all. */
export const PACK_PDF_UNDERLAYS_READ_TOTAL_MAX_BYTES = 96 * 1024 * 1024;

/**
 * Why an underlay is or is not drawn: `drawn` from its checked preview copy;
 * `checking` (its file's check has not finished), `held` (quarantined or not
 * checkable, not allowed), `withoutPreview` (available but with no checked preview
 * copy: not made yet, or an allowed file, which is downloaded only),
 * `notThisCanvas` (its asset names no live embedded file of this canvas's
 * page), `overLimit` (past the PDF's count or byte limits) and `unreadable`
 * (its preview copy could not be read or decoded).
 */
export const PACK_UNDERLAY_STATES = ['drawn', 'checking', 'held', 'withoutPreview', 'notThisCanvas', 'overLimit', 'unreadable'] as const;
export type PackUnderlayState = (typeof PACK_UNDERLAY_STATES)[number];

/** An underlay's file as the pack reads it: its name, its original's SHA-256, its check, whether an Owner allowed it, whether it has a preview copy. */
export interface PackUnderlayFile {
    name: string;
    sha256: string | null;
    check: 'PENDING' | 'CLEAN' | 'QUARANTINED' | 'UNCHECKED';
    allowed: boolean;
    preview: boolean;
}

/** One underlay as the pack lists it. */
export interface PackUnderlayLine extends PackUnderlay {
    /** Its file's name; `null` when it names no file of this canvas. */
    name: string | null;
    sha256: string | null;
    state: PackUnderlayState;
}

/** A file listed on the canvas, which the pack names as a datasheet. */
export interface PackDatasheet {
    name: string;
    bytes: number;
    /** Once its check has hashed it. */
    sha256: string | null;
    state: 'available' | 'checking' | 'held';
}

/** Whether an underlay's file may be drawn: available (CLEAN, or allowed) with a checked preview copy. */
export function underlayDrawable(file: PackUnderlayFile): boolean {
    return (file.check === 'CLEAN' || file.allowed) && file.preview;
}

/** Whether a file not drawable now may become drawable without the drawing changing (its check finishing, a held file released, its preview made). */
function underlayWaiting(file: PackUnderlayFile): boolean {
    if (underlayDrawable(file) || file.allowed) return false;
    return file.check === 'PENDING' || file.check === 'QUARANTINED' || file.check === 'UNCHECKED' || (file.check === 'CLEAN' && !file.preview);
}

/**
 * Each underlay's line: drawn when its file is drawable and within
 * `max` drawn underlays (the PDF's {@link PACK_PDF_UNDERLAYS_MAX}; the print
 * view's browser draws every drawable one), else named with why not.
 */
export function planPackUnderlays(underlays: readonly PackUnderlay[], files: ReadonlyMap<string, PackUnderlayFile>, opts: { max?: number } = {}): PackUnderlayLine[] {
    const max = opts.max ?? Number.POSITIVE_INFINITY;
    let drawn = 0;
    return underlays.map((u) => {
        const file = u.attachmentId ? files.get(u.attachmentId) : undefined;
        if (!file) return { ...u, name: null, sha256: null, state: 'notThisCanvas' };
        const named = { ...u, name: file.name, sha256: file.sha256 };
        if (underlayDrawable(file)) {
            if (drawn >= max) return { ...named, state: 'overLimit' };
            drawn += 1;
            return { ...named, state: 'drawn' };
        }
        const state: PackUnderlayState = file.check === 'PENDING' ? 'checking' : file.check !== 'CLEAN' && !file.allowed ? 'held' : 'withoutPreview';
        return { ...named, state };
    });
}

/**
 * What a PDF records of its underlays (in `Attachment.packSourceJson`): the
 * attachments it drew and those it could not draw yet but may later (their
 * check, release or preview copy pending), each sorted and distinct.
 */
export interface PackUnderlayRecord {
    drawn: string[];
    waiting: string[];
}

/** The record of a PDF's underlay lines (after the render: `unreadable` and `overLimit` are neither). */
export function packUnderlayRecord(lines: readonly PackUnderlayLine[], files: ReadonlyMap<string, PackUnderlayFile>): PackUnderlayRecord {
    const drawn = new Set<string>();
    const waiting = new Set<string>();
    for (const l of lines) {
        if (!l.attachmentId) continue;
        if (l.state === 'drawn') drawn.add(l.attachmentId);
        else {
            const file = files.get(l.attachmentId);
            if (file && underlayWaiting(file)) waiting.add(l.attachmentId);
        }
    }
    for (const id of drawn) waiting.delete(id);
    return { drawn: [...drawn].sort(), waiting: [...waiting].sort() };
}

/**
 * What a PDF was made from: when the drawing it shows was stored (null: never), its
 * underlays, and the work items it names by key and title, which not everybody may see
 * for ever (`pdfMayBeRead`); null for a PDF from before that was kept.
 */
export interface PackPdfSource extends PackUnderlayRecord {
    savedAt: string | null;
    items: string[] | null;
}

/** A stored source read back; `null` when absent or not of this shape. */
export function parsePackPdfSource(value: unknown): PackPdfSource | null {
    if (!value || typeof value !== 'object') return null;
    const { savedAt, drawn, waiting, items } = value as { savedAt?: unknown; drawn?: unknown; waiting?: unknown; items?: unknown };
    const ids = (v: unknown) => (Array.isArray(v) && v.every((x) => typeof x === 'string') ? (v as string[]) : null);
    const d = ids(drawn);
    const w = ids(waiting);
    return d && w && (savedAt === null || typeof savedAt === 'string') ? { savedAt, drawn: d, waiting: w, items: ids(items) } : null;
}

/**
 * Whether the PDF's underlays no longer match their files (the stale note,
 * beside the drawing stored after it): a drawn one is no longer drawable or
 * gone, or one it could not draw now can be.
 */
export function packUnderlaysChanged(record: PackUnderlayRecord, files: ReadonlyMap<string, PackUnderlayFile>): boolean {
    for (const id of record.drawn) {
        const file = files.get(id);
        if (!file || !underlayDrawable(file)) return true;
    }
    return record.waiting.some((id) => {
        const file = files.get(id);
        return file !== undefined && underlayDrawable(file);
    });
}

/** The drawing's underlays (module docblock), sorted as tldraw draws siblings: by `index`, then id. */
export function packUnderlaysOf(records: ReadonlyArray<ElectricalSourceRecord>): PackUnderlay[] {
    const assets = new Map<string, string | null>();
    for (const r of records) {
        const rec = r as { typeName?: unknown; type?: unknown; id?: unknown; props?: { src?: unknown } };
        if (rec && rec.typeName === 'asset' && typeof rec.id === 'string') assets.set(rec.id, canvasAttachmentIdOf(rec.props?.src));
    }
    return records
        .filter((r) => r && r.typeName === 'shape' && r.type === IMAGE_SHAPE_TYPE)
        .map((r) => r as unknown as { id: string; index: string; props: { assetId?: unknown } })
        .sort((a, b) => (a.index < b.index ? -1 : a.index > b.index ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
        .map((s) => ({ shapeId: s.id, attachmentId: typeof s.props?.assetId === 'string' ? (assets.get(s.props.assetId) ?? null) : null }));
}

const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() !== '' ? v.trim() : undefined);
const round = (n: number, digits = 3) => Math.round(n * 10 ** digits) / 10 ** digits;

function deviceOf(s: GraphSymbol): PackDevice {
    const values = symbolFields(s.symbol)
        .map((f) => f.name)
        .filter((name) => !NAMED_FIELDS.has(name))
        .flatMap((name: ElectricalFieldName): BillOfMaterialsRating[] => {
            const value = s.values[name];
            const spec = ELECTRICAL_FIELDS[name] as ElectricalFieldSpec;
            if (spec.kind === 'number') return num(value) !== undefined ? [{ name, value: value as number }] : [];
            const text = str(value);
            return text !== undefined ? [{ name, value: text }] : [];
        });
    const manufacturer = str(s.values.manufacturer);
    const model = str(s.values.model);
    const location = str(s.values.location);
    return {
        id: s.id,
        designation: str(s.values.designation) ?? '',
        symbol: s.symbol,
        ...(manufacturer ? { manufacturer } : {}),
        ...(model ? { model } : {}),
        ...(location ? { location } : {}),
        values,
    };
}

const byDesignation = (a: PackDevice, b: PackDevice) => compareNamed({ name: a.designation, id: a.id }, { name: b.designation, id: b.id });

/** The pack of a set of canvas records (module docblock). */
export function electricalPackOf(records: ReadonlyArray<ElectricalSourceRecord>): ElectricalPack {
    const parts = electricalDrawingOf(records);
    // A multi-line drawing (A34d) is read through its single-line reading, as its tables are.
    const graph = electricalTableGraphOf(parts);
    const tables = electricalTablesOfGraph(parts, graph);
    const symbols = [...graph.symbols.values()];

    // System data.
    let pvModules = 0;
    let pvModulesUncounted = 0;
    let peak = 0;
    let peakCounted = 0;
    let peakPartial = false;
    const moduleTypes = new Map<string, PackModuleType>();
    for (const s of symbols.filter((x) => GENERATORS.has(x.symbol))) {
        const st = stringData(s);
        const count = st.ns !== undefined && st.np !== undefined ? st.ns * st.np : undefined;
        if (count === undefined) pvModulesUncounted += 1;
        else pvModules += count;
        const pmax = num(s.values.pmaxWp);
        if (count !== undefined && pmax !== undefined) {
            peak += count * pmax;
            peakCounted += 1;
        } else peakPartial = true;
        const manufacturer = str(s.values.manufacturer);
        const model = str(s.values.model);
        const key = JSON.stringify([(manufacturer ?? '').toLowerCase(), (model ?? '').toLowerCase(), pmax ?? null]);
        if (!moduleTypes.has(key)) moduleTypes.set(key, { ...(manufacturer ? { manufacturer } : {}), ...(model ? { model } : {}), ...(pmax !== undefined ? { pmaxWp: pmax } : {}) });
    }
    const inverters = symbols.filter((s) => s.symbol === 'inverter' || s.symbol === 'hybrid-inverter');
    const acPowers = inverters.map((s) => num(s.values.ratedAcPowerKw));
    const statedAc = acPowers.filter((p): p is number => p !== undefined);

    const devices = Object.fromEntries(
        PACK_DEVICE_SECTION_IDS.map((section) => {
            const set: ReadonlySet<string> = new Set(PACK_DEVICE_SECTIONS[section]);
            return [section, symbols.filter((s) => set.has(s.symbol)).map(deviceOf).sort(byDesignation)];
        }),
    ) as Record<PackDeviceSection, PackDevice[]>;

    const earthingConductors = [...graph.conductors.values()]
        .filter((c) => c.system === 'PE')
        .map((c) => cableOf(graph, c.id))
        .filter((c): c is StringTableCable => c !== null)
        .sort((a, b) => compareNamed({ name: a.designation, id: a.id }, { name: b.designation, id: b.id }));

    const underlays = packUnderlaysOf(records);

    return {
        tables,
        system: {
            pvModules,
            pvModulesUncounted,
            moduleTypes: [...moduleTypes.values()].sort(
                (a, b) => (a.manufacturer ?? '').localeCompare(b.manufacturer ?? '', 'en') || (a.model ?? '').localeCompare(b.model ?? '', 'en') || (a.pmaxWp ?? 0) - (b.pmaxWp ?? 0),
            ),
            strings: tables.stringTable.length,
            ...(peakCounted > 0 ? { dcPeakPowerWp: round(peak) } : {}),
            dcPeakPowerPartial: peakCounted > 0 && peakPartial,
            inverters: inverters.length,
            ...(statedAc.length > 0 ? { inverterAcPowerKw: round(statedAc.reduce((a, b) => a + b, 0)) } : {}),
            inverterAcPowerPartial: statedAc.length > 0 && statedAc.length < inverters.length,
            batteries: symbols.filter((s) => s.symbol === 'battery').length,
        },
        devices,
        earthingConductors,
        underlays,
    };
}
