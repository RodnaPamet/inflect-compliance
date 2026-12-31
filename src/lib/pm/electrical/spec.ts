/**
 * The electrical design spec (Islestone module A34a; Islestone's
 * `src/lib/electrical/spec.ts`, sub-phase 4.6a, same licensor; its
 * `docs/electrical.md`; its 4.6 map, "Shapes and validation", "Terminals" and
 * "Conductors and their binding"; its ADR 0016 §10; its ADR 0006 "Electrical
 * design"; owner decisions 401 to 405 and 413).
 *
 * ONE table says everything about the symbols an electrical design canvas
 * offers (about thirty LV ones, decision 400's first scope, and since 4.6f
 * the utility-scale ones: an MV transformer, a ring main unit, MV
 * switchgear, an MV circuit breaker and current transformer, a protection
 * relay and the MV grid connection point): each symbol's group, size, typed fields with their
 * units, bounds and whether a check needs them (4.6c), and its terminals
 * (some generated from a count: an inverter's MPPT inputs, a combiner box's
 * inputs, a distribution board's ways). It also says the conductor's props
 * and the terminal binding's. From it two validators are generated, so the
 * two sides cannot drift:
 *
 *   - tldraw's (`ELECTRICAL_SHAPE_PROPS`, `CONDUCTOR_SHAPE_PROPS`,
 *     `TERMINAL_BINDING_PROPS`): one validator per prop, which the editor
 *     registers on its shape and binding utils and the tests' headless store
 *     on its schema. Structural (`{ validate }`), as the work item shape's
 *     are, so this module holds no tldraw code (the canvas schema is shared
 *     with the collaboration server, `tests/guards/pm-canvas-editor-single-seam.test.ts`).
 *     tldraw validates a shape's props key by key, so its validator holds
 *     every field of every symbol, each optional and bounded; a field is
 *     declared once (`ELECTRICAL_FIELDS`), so it means one thing on every
 *     symbol that has it.
 *   - The module's Zod (`electricalPropsSchema`, `conductorPropsSchema`,
 *     `terminalBindingPropsSchema`), which the canvas schema parses every
 *     record through on both sides (the browser's binding and the server's
 *     store path): discriminated on `symbol`, strict, so a symbol holds its
 *     own fields and no other, with the same bounds, and at most
 *     `ELECTRICAL_TERMINALS_MAX` terminals.
 *
 * A symbol's values live on its shape (decision 413); none is required to
 * draw it: a value a check needs and the drawing lacks makes that check
 * "Not checked" (4.6c), and the inspector marks those fields "Needed for
 * checks". The table is single-line (decision 404): one terminal stands for
 * a circuit's conductors; on a multi-line drawing (4.6h, `meta.lineStyle`)
 * each live terminal is drawn as its cores (`+`/`−`, `L1`–`L3`, `N`), made
 * from the table by `multi-line.ts`, never declared here. IEC conventions
 * and SI units only (decision 403).
 *
 * Since 4.6c it also says which terminals a symbol needs joined (`required`),
 * which of its terminals conduct to each other inside it (`joins`: a fuse's
 * two ends, a board's incomer and its ways), and the design basis a drawing
 * is checked against (`DESIGN_BASIS_FIELDS`: the temperatures and the
 * voltage drop limits, held on the canvas's document record), all read by
 * the checks in `src/lib/pm/electrical/checks/`.
 *
 * Since 4.6e it also says the drawing's scale (`meta.scale`: canvas units
 * per metre, from one measured line) on the document record; the array
 * layout's own table and validators are its part of the spec,
 * `array-layout-spec.ts`, a module of their own so a page that reads only
 * this one does not carry them.
 *
 * Since 4.6b the table also says which symbols the equipment library's
 * kinds are picked onto (`EQUIPMENT_KINDS`), which fields describe a design
 * rather than a product (`perDesign`, never in the library), and lets such a
 * symbol carry the entry its values were copied from (`equipmentId`).
 *
 * Client-safe and pure.ts`).
 */
import { z } from 'zod';

/** The electrical symbol's tldraw shape type (Islestone's ADR 0006 "Electrical symbol"). */
export const ELECTRICAL_SHAPE_TYPE = 'islestone-electrical';
/** The conductor's tldraw shape type (Islestone's ADR 0006 "Conductor"). */
export const CONDUCTOR_SHAPE_TYPE = 'islestone-conductor';
/** The binding of a conductor's end to a symbol's terminal (Islestone's ADR 0006 "Terminal"). */
export const TERMINAL_BINDING_TYPE = 'islestone-terminal';

/** At most this many terminals a symbol has (the 4.6 map's caps: an inverter with 32 MPPT inputs). */
export const ELECTRICAL_TERMINALS_MAX = 64;
/** A distribution board draws one outgoing terminal per way, at most this many (the cap less its incoming and PE). */
export const BOARD_WAY_TERMINALS_MAX = ELECTRICAL_TERMINALS_MAX - 2;
/** Text fields (manufacturer, model, a designation): at most 120 characters. */
export const ELECTRICAL_TEXT_MAX = 120;
/** A conductor end within this many canvas units of a terminal joins it. */
export const TERMINAL_JOIN_RADIUS = 12;

// ─── Terminals ────────────────────────────────────────────────────────────

/**
 * What a terminal carries: DC, single- or three-phase AC, protective earth,
 * data, and (4.6f) a medium-voltage three-phase AC circuit, above 1 kV: the
 * MV side of a transformer, a ring main unit, switchgear and the MV grid
 * connection. LV and MV are told apart because a conductor joining them is a
 * mistake the drawing can show (4.6f's "voltageLevel").
 */
export const TERMINAL_SYSTEMS = ['DC', 'AC1', 'AC3', 'PE', 'DATA', 'MV'] as const;
export type TerminalSystem = (typeof TERMINAL_SYSTEMS)[number];
export const TERMINAL_ROLES = ['in', 'out', 'both'] as const;
export type TerminalRole = (typeof TERMINAL_ROLES)[number];

/**
 * A terminal: its id and its place in the symbol's box (0 to 1 each way, on
 * the box's outline), and (`required`, 4.6c) whether the drawing should join
 * it: a string's output, an inverter's AC output, both ends of a fuse. A
 * terminal a design may leave free (an unused MPPT input, a spare way, the
 * earth on most symbols, data) is not required.
 */
export interface TerminalSpec {
    id: string;
    x: number;
    y: number;
    system: TerminalSystem;
    role: TerminalRole;
    required?: true;
    /**
     * On a multi-line drawing only (4.6h; decision 404; the map's
     * "Terminals"): the core a terminal is, made by `src/lib/pm/electrical/multi-line.ts`
     * from a single-line terminal, never declared in the table: a DC core's
     * polarity, an AC or MV line core's phase (L for single-phase), or its
     * neutral. The single-line terminal it was made from is `parent`.
     */
    polarity?: Polarity;
    phase?: Phase;
    neutral?: true;
    parent?: string;
}
/** A DC core's polarity (Islestone's ADR 0006 "Polarity"): plus or minus. */
export type Polarity = 'plus' | 'minus';
/** An AC or MV line core (Islestone's ADR 0006 "Phase"): L of a single-phase circuit, or L1, L2, L3. */
export type Phase = 'L' | 'L1' | 'L2' | 'L3';
/** A terminal id: lower case letters, digits and hyphens. */
export const TERMINAL_ID_PATTERN = /^[a-z0-9-]{1,32}$/;
/**
 * The terminal a binding may name (4.6h): a single-line terminal's id, or on
 * a multi-line drawing one of its cores, `<id>.<core>` (`dc.plus`,
 * `ac.l1`, `ac.n`). Which of the two a drawing's symbols have is its line
 * style's; the store path keeps a binding only on a terminal the symbol has.
 */
export const BOUND_TERMINAL_ID_PATTERN = /^[a-z0-9-]{1,32}(\.(plus|minus|l[123]?|n))?$/;

// ─── Fields ───────────────────────────────────────────────────────────────

/** The units a field is shown in (SI, decision 403); `count` and `ratio` have none. */
export const ELECTRICAL_UNITS = ['V', 'kV', 'A', 'Wp', 'W', 'kW', 'kWh', 'kVA', 'kA', 'mA', 'mm', 'm', 'mm2', 'pctPerK', 'deg', 'degC', 'pct', 'ohm', 'count', 'ratio'] as const;
export type ElectricalUnit = (typeof ELECTRICAL_UNITS)[number];

/**
 * A field's type, and (`perDesign`) whether it says how a design uses a piece
 * of equipment rather than what the equipment is: its place, how many modules
 * a string holds, which way an array faces, a meter's role and the current
 * transformers it is wired to. Such a field never comes from the equipment
 * library (4.6b, decision 413): picking an entry and "Update from library"
 * leave it as the drawing has it.
 */
export type ElectricalFieldSpec =
    | { kind: 'number'; unit: ElectricalUnit; min: number; max: number; integer?: boolean; perDesign?: true }
    | { kind: 'enum'; options: readonly string[]; perDesign?: true }
    | { kind: 'text'; max: number; perDesign?: true };

const LV_DC_V = { kind: 'number', unit: 'V', min: 0, max: 1_500 } as const;
const LV_AC_V = { kind: 'number', unit: 'V', min: 0, max: 1_000 } as const;
const CURRENT = { kind: 'number', unit: 'A', min: 0, max: 10_000 } as const;
const POWER_KW = { kind: 'number', unit: 'kW', min: 0, max: 100_000 } as const;
const TEMP_COEFF = { kind: 'number', unit: 'pctPerK', min: -2, max: 2 } as const;
const TEXT = { kind: 'text', max: ELECTRICAL_TEXT_MAX } as const;
const KA = { kind: 'number', unit: 'kA', min: 0, max: 200 } as const;
const AC_SYSTEM = { kind: 'enum', options: ['AC1', 'AC3'] } as const;
const ANY_SYSTEM = { kind: 'enum', options: ['DC', 'AC1', 'AC3'] } as const;
const POLES = { kind: 'number', unit: 'count', min: 1, max: 4, integer: true } as const;
/**
 * A medium voltage (4.6f; the map's "the MV symbols' bounds set by 4.6f"):
 * above the LV Directive's 1 kV AC and at most 52 kV, the highest of IEC
 * 62271-1's medium-voltage ratings for equipment (series I). A plant on a
 * transmission network (110 kV and above) is out of 4.6f's scope.
 */
const MV_KV = { kind: 'number', unit: 'kV', min: 1, max: 52 } as const;
/** How many of one kind of functional unit a ring main unit or switchgear holds. */
const UNITS_OF = (max: number) => ({ kind: 'number', unit: 'count', min: 1, max, integer: true }) as const;

/**
 * Every field a symbol may hold, by name: one meaning, one unit and one
 * bound wherever it appears (the 4.6 map's "Bounds": 1,500 V DC and 1,000 V
 * AC for the LV symbols, currents to 10,000 A, powers to 100,000 kW, lengths
 * to 10,000 m, temperature coefficients ±2 %/K, counts capped).
 */
export const ELECTRICAL_FIELDS = {
    manufacturer: TEXT,
    model: TEXT,
    location: { ...TEXT, perDesign: true },
    // A PV module's datasheet at STC (on a module, a string and an array).
    pmaxWp: { kind: 'number', unit: 'Wp', min: 0, max: 2_000 },
    vocV: LV_DC_V,
    iscA: CURRENT,
    vmpV: LV_DC_V,
    impA: CURRENT,
    tempCoeffVocPctPerK: TEMP_COEFF,
    tempCoeffIscPctPerK: TEMP_COEFF,
    tempCoeffPmaxPctPerK: TEMP_COEFF,
    maxSystemVoltageV: LV_DC_V,
    maxSeriesFuseA: CURRENT,
    bifacialFactor: { kind: 'number', unit: 'ratio', min: 0, max: 1 },
    moduleWidthMm: { kind: 'number', unit: 'mm', min: 0, max: 10_000 },
    moduleHeightMm: { kind: 'number', unit: 'mm', min: 0, max: 10_000 },
    modulesInSeries: { kind: 'number', unit: 'count', min: 1, max: 100, integer: true, perDesign: true },
    stringsInParallel: { kind: 'number', unit: 'count', min: 1, max: 1_000, integer: true, perDesign: true },
    azimuthDeg: { kind: 'number', unit: 'deg', min: 0, max: 360, perDesign: true },
    tiltDeg: { kind: 'number', unit: 'deg', min: 0, max: 90, perDesign: true },
    // Module-level power electronics.
    ratedInputPowerW: { kind: 'number', unit: 'W', min: 0, max: 10_000 },
    inputVoltageMinV: LV_DC_V,
    inputVoltageMaxV: LV_DC_V,
    outputCurrentA: CURRENT,
    // Enclosures.
    inputs: { kind: 'number', unit: 'count', min: 1, max: 48, integer: true },
    ipRating: { kind: 'enum', options: ['IP20', 'IP44', 'IP54', 'IP55', 'IP65', 'IP66', 'IP67'] },
    // Protective devices.
    system: ANY_SYSTEM,
    acSystem: AC_SYSTEM,
    ratedCurrentA: CURRENT,
    ratedDcVoltageV: LV_DC_V,
    ratedVoltageV: LV_AC_V,
    fuseClass: { kind: 'enum', options: ['gPV', 'gG', 'aM'] },
    poles: POLES,
    curve: { kind: 'enum', options: ['B', 'C', 'D', 'K', 'Z'] },
    breakingCapacityKa: KA,
    rcdType: { kind: 'enum', options: ['AC', 'A', 'F', 'B'] },
    residualCurrentMa: { kind: 'number', unit: 'mA', min: 1, max: 3_000 },
    spdType: { kind: 'enum', options: ['1', '2', '1+2'] },
    maxContinuousVoltageV: LV_DC_V,
    nominalDischargeKa: KA,
    maxDischargeKa: KA,
    changeoverKind: { kind: 'enum', options: ['manual', 'automatic'] },
    coilVoltageV: LV_AC_V,
    // Conversion.
    inverterKind: { kind: 'enum', options: ['string', 'central', 'micro'] },
    ratedAcPowerKw: POWER_KW,
    maxAcCurrentA: CURRENT,
    acConnection: AC_SYSTEM,
    maxDcVoltageV: LV_DC_V,
    mpptMinV: LV_DC_V,
    mpptMaxV: LV_DC_V,
    startVoltageV: LV_DC_V,
    mpptInputs: { kind: 'number', unit: 'count', min: 1, max: 32, integer: true },
    maxInputCurrentA: CURRENT,
    maxShortCircuitCurrentA: CURRENT,
    stringsPerMppt: { kind: 'number', unit: 'count', min: 1, max: 20, integer: true },
    requiredRcdType: { kind: 'enum', options: ['none', 'A', 'B'] },
    // The DC/AC ratio the manufacturer allows (4.6c's DC/AC ratio check reads it).
    maxDcAcRatio: { kind: 'number', unit: 'ratio', min: 0.1, max: 5 },
    certificates: TEXT,
    batteryVoltageMinV: LV_DC_V,
    batteryVoltageMaxV: LV_DC_V,
    maxChargeCurrentA: CURRENT,
    maxDischargeCurrentA: CURRENT,
    backupOutputKw: POWER_KW,
    // Storage.
    chemistry: { kind: 'enum', options: ['LFP', 'NMC', 'lead-acid', 'other'] },
    usableEnergyKwh: { kind: 'number', unit: 'kWh', min: 0, max: 1_000_000 },
    nominalVoltageV: LV_DC_V,
    modulesInParallel: { kind: 'number', unit: 'count', min: 1, max: 1_000, integer: true, perDesign: true },
    // Boards and busbars.
    ways: { kind: 'number', unit: 'count', min: 1, max: 96, integer: true },
    busbarRatingA: CURRENT,
    taps: { kind: 'number', unit: 'count', min: 1, max: 24, integer: true },
    // Metering.
    meterRole: { kind: 'enum', options: ['generation', 'bidirectional', 'operator'], perDesign: true },
    // The current transformers' ratio a meter or a transformer is installed with.
    ctPrimaryA: { ...CURRENT, perDesign: true },
    ctSecondaryA: { kind: 'enum', options: ['1', '5'], perDesign: true },
    // The grid.
    earthingSystem: { kind: 'enum', options: ['TN-S', 'TN-C-S', 'TT', 'IT'] },
    networkOperator: TEXT,
    maxExportKw: POWER_KW,
    prospectiveShortCircuitKa: KA,
    // Other sources and loads.
    ratedPowerKva: { kind: 'number', unit: 'kVA', min: 0, max: 100_000 },
    ratedPowerKw: POWER_KW,
    // Earthing.
    electrodeKind: { kind: 'enum', options: ['rod', 'tape', 'foundation'] },
    resistanceOhm: { kind: 'number', unit: 'ohm', min: 0, max: 10_000 },
    connections: { kind: 'number', unit: 'count', min: 1, max: 24, integer: true },
    lightningProtection: { kind: 'enum', options: ['yes', 'no'] },
    dataPorts: { kind: 'number', unit: 'count', min: 1, max: 8, integer: true },
    // Medium voltage (4.6f; the map's component table: a transformer's rated
    // power, voltages, vector group and impedance; switchgear's rated voltage
    // and functions). Ratings only: no field holds operator data, a
    // short-circuit level or a protection setting (decision 400).
    ratedVoltageKv: MV_KV,
    networkVoltageKv: MV_KV,
    mvWindingVoltageKv: MV_KV,
    lvWindingVoltageV: LV_AC_V,
    vectorGroup: { kind: 'enum', options: ['Dyn11', 'Dyn5', 'Dyn1', 'Yyn0', 'Yzn11', 'Yzn5', 'YNd11', 'YNd5', 'YNd1', 'Yd11', 'Dd0', 'Yy0'] },
    impedancePct: { kind: 'number', unit: 'pct', min: 0, max: 30 },
    transformerInsulation: { kind: 'enum', options: ['liquid', 'dry'] },
    switchgearInsulation: { kind: 'enum', options: ['air', 'gas', 'solid'] },
    interruptingMedium: { kind: 'enum', options: ['vacuum', 'gas'] },
    ringSwitches: UNITS_OF(8),
    transformerFeeders: UNITS_OF(8),
    feederProtection: { kind: 'enum', options: ['breaker', 'fuse'] },
    metering: { kind: 'enum', options: ['yes', 'no'] },
    incomingFeeders: UNITS_OF(16),
    outgoingFeeders: UNITS_OF(32),
    protectionFunctions: TEXT,
    auxiliarySupplyV: LV_AC_V,
} as const satisfies Record<string, ElectricalFieldSpec>;
export type ElectricalFieldName = keyof typeof ELECTRICAL_FIELDS;

// ─── Symbols ──────────────────────────────────────────────────────────────

/** Where a symbol sits in a system (the 4.6 map's component table), the palette's groups. */
export const ELECTRICAL_SYMBOL_GROUPS = ['generator', 'dcSide', 'conversion', 'storage', 'acSide', 'metering', 'grid', 'mediumVoltage', 'earthing', 'other'] as const;
/** The utility-scale symbols' group (4.6f; decision 400): everything on the MV side of a plant. */
export const MEDIUM_VOLTAGE_GROUP: ElectricalSymbolGroup = 'mediumVoltage';
export type ElectricalSymbolGroup = (typeof ELECTRICAL_SYMBOL_GROUPS)[number];

/** A field on a symbol, and whether one of 4.6c's checks reads it ("Needed for checks"). */
export interface SymbolField {
    name: ElectricalFieldName;
    neededForChecks?: boolean;
}

/** The values a symbol's terminals and size are computed from (its props as stored). */
export type ElectricalValues = Readonly<Record<string, unknown>>;

export interface ElectricalSymbolSpec {
    group: ElectricalSymbolGroup;
    fields: readonly SymbolField[];
    /** Its size in canvas units; fixed for a symbol, wider where a count adds terminals. */
    size(values: ElectricalValues): { w: number; h: number };
    /** Its terminals, in a stable order. */
    terminals(values: ElectricalValues): TerminalSpec[];
    /**
     * Which of its terminals conduct to each other inside it (4.6c): each
     * group one conducting path (a fuse's two ends, a combiner box's inputs
     * and its output, a board's incomer and its ways). A symbol that turns
     * one kind of power into another (an inverter, a battery) has none.
     */
    joins?(values: ElectricalValues): string[][];
    /**
     * `false` for a symbol the installer does not supply (4.6d's bill of
     * materials leaves it out): the network operator's grid connection point
     * and a load the installation feeds.
     */
    procured?: false;
}

const UNIT = 20;
/**
 * A count field's value within its own bounds, else the fallback: the
 * terminals and the size are drawn from it before (and whether or not) the
 * validators refuse an out-of-bounds value, so it must never draw a row of
 * 10^15 terminals (the fuzzing found `Invalid array length`).
 */
const count = (values: ElectricalValues, field: ElectricalFieldName, fallback: number): number => {
    const v = values[field];
    const spec = ELECTRICAL_FIELDS[field] as ElectricalFieldSpec;
    const max = spec.kind === 'number' ? spec.max : 1;
    return typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= max ? v : fallback;
};
const acOf = (values: ElectricalValues, field: 'acSystem' | 'acConnection', fallback: TerminalSystem = 'AC1'): TerminalSystem => {
    const v = values[field];
    return v === 'AC1' || v === 'AC3' ? v : fallback;
};
const systemOf = (values: ElectricalValues, fallback: TerminalSystem): TerminalSystem => {
    const v = values.system;
    return v === 'DC' || v === 'AC1' || v === 'AC3' ? v : fallback;
};
/** `n` terminals spread along one edge of the box. */
function row(prefix: string, n: number, edge: 'top' | 'bottom', system: TerminalSystem, role: TerminalRole): TerminalSpec[] {
    return Array.from({ length: n }, (_, i) => {
        const along = (i + 0.5) / n;
        return { id: `${prefix}-${i + 1}`, x: along, y: edge === 'top' ? 0 : 1, system, role };
    });
}
const t = (id: string, x: number, y: number, system: TerminalSystem, role: TerminalRole): TerminalSpec => ({ id, x, y, system, role });
/** A terminal the drawing should join (4.6c's "unconnected terminal"). */
const needed = (terminal: TerminalSpec): TerminalSpec => ({ ...terminal, required: true });
/** Its live terminals (neither earth nor data) conduct to each other: a two-terminal device, a junction. */
const liveJoined = (terminals: (values: ElectricalValues) => TerminalSpec[]) => (values: ElectricalValues): string[][] => [
    terminals(values).filter((tm) => tm.system !== 'PE' && tm.system !== 'DATA').map((tm) => tm.id),
];
const fixed = (w: number, h: number) => () => ({ w, h });
/** A box at least `min` wide, wide enough for `n` terminals along an edge. */
const wideFor = (n: number, min: number) => Math.max(min, n * UNIT + UNIT);

const MODULE_DATASHEET: readonly SymbolField[] = [
    { name: 'manufacturer' },
    { name: 'model' },
    { name: 'pmaxWp', neededForChecks: true },
    { name: 'vocV', neededForChecks: true },
    { name: 'iscA', neededForChecks: true },
    { name: 'vmpV', neededForChecks: true },
    { name: 'impA', neededForChecks: true },
    { name: 'tempCoeffVocPctPerK', neededForChecks: true },
    { name: 'tempCoeffIscPctPerK' },
    { name: 'tempCoeffPmaxPctPerK' },
    { name: 'maxSystemVoltageV', neededForChecks: true },
    { name: 'maxSeriesFuseA', neededForChecks: true },
    { name: 'bifacialFactor' },
];
const INVERTER_FIELDS: readonly SymbolField[] = [
    { name: 'manufacturer' },
    { name: 'model' },
    { name: 'inverterKind' },
    { name: 'ratedAcPowerKw', neededForChecks: true },
    { name: 'maxAcCurrentA', neededForChecks: true },
    { name: 'acConnection', neededForChecks: true },
    { name: 'maxDcVoltageV', neededForChecks: true },
    { name: 'mpptMinV', neededForChecks: true },
    { name: 'mpptMaxV', neededForChecks: true },
    { name: 'startVoltageV' },
    { name: 'mpptInputs', neededForChecks: true },
    { name: 'maxInputCurrentA', neededForChecks: true },
    { name: 'maxShortCircuitCurrentA', neededForChecks: true },
    { name: 'stringsPerMppt' },
    { name: 'requiredRcdType', neededForChecks: true },
    { name: 'maxDcAcRatio', neededForChecks: true },
    { name: 'certificates' },
];
const BATTERY_PORT: readonly SymbolField[] = [
    { name: 'batteryVoltageMinV' },
    { name: 'batteryVoltageMaxV' },
    { name: 'maxChargeCurrentA' },
    { name: 'maxDischargeCurrentA' },
];
const PE_RIGHT = (y = 0.5) => t('pe', 1, y, 'PE', 'both');
const BOARD_TERMINALS = (values: ElectricalValues) => [
    needed(t('in', 0.5, 0, acOf(values, 'acSystem'), 'both')),
    ...row('way', Math.min(count(values, 'ways', 4), BOARD_WAY_TERMINALS_MAX), 'bottom', acOf(values, 'acSystem'), 'both'),
    PE_RIGHT(0.25),
];
const BUSBAR_TERMINALS = (values: ElectricalValues) => [
    needed(t('in', 0, 0.5, acOf(values, 'acSystem'), 'both')),
    ...row('tap', count(values, 'taps', 3), 'bottom', acOf(values, 'acSystem'), 'both'),
];
/** A ring main unit's ring switches along its top and its transformer feeders along its bottom (4.6f), all on its busbar. */
const RMU_TERMINALS = (values: ElectricalValues) => [
    ...row('ring', count(values, 'ringSwitches', 2), 'top', 'MV', 'both'),
    ...row('feeder', count(values, 'transformerFeeders', 1), 'bottom', 'MV', 'both'),
    PE_RIGHT(0.25),
];
/** MV switchgear's incoming feeders along its top and outgoing ones along its bottom (4.6f), all on its busbar. */
const SWITCHGEAR_TERMINALS = (values: ElectricalValues) => [
    ...row('in', count(values, 'incomingFeeders', 1), 'top', 'MV', 'both'),
    ...row('out', count(values, 'outgoingFeeders', 2), 'bottom', 'MV', 'both'),
    PE_RIGHT(0.25),
];
const MPPT_INPUTS = (values: ElectricalValues) => row('mppt', count(values, 'mpptInputs', 1), 'top', 'DC', 'in');
const inverterWidth = (values: ElectricalValues) => wideFor(count(values, 'mpptInputs', 1), 100);

/**
 * The LV symbols (decision 400's first scope: grid-tied, hybrid and off-grid,
 * single-line, IEC conventions) and, since 4.6f, the utility-scale MV ones
 * (the `mediumVoltage` group). The drawings are `src/components/canvas/electrical/symbols.tsx`.
 * Single-line terminals: power flows down the page, a generator's output
 * at its bottom, a load's or a device's input at its top; protective earth on
 * the right, data on the left.
 */
export const ELECTRICAL_SYMBOLS = {
    // Generator
    'pv-module': {
        group: 'generator',
        fields: [...MODULE_DATASHEET, { name: 'moduleWidthMm' }, { name: 'moduleHeightMm' }],
        size: fixed(80, 80),
        terminals: () => [needed(t('dc', 0.5, 1, 'DC', 'out')), PE_RIGHT()],
    },
    'pv-string': {
        group: 'generator',
        fields: [...MODULE_DATASHEET, { name: 'modulesInSeries', neededForChecks: true }, { name: 'azimuthDeg' }, { name: 'tiltDeg' }],
        size: fixed(100, 80),
        terminals: () => [needed(t('dc', 0.5, 1, 'DC', 'out')), PE_RIGHT()],
    },
    'pv-array': {
        group: 'generator',
        fields: [
            ...MODULE_DATASHEET,
            { name: 'modulesInSeries', neededForChecks: true },
            { name: 'stringsInParallel', neededForChecks: true },
            { name: 'azimuthDeg' },
            { name: 'tiltDeg' },
        ],
        size: fixed(120, 100),
        terminals: () => [needed(t('dc', 0.5, 1, 'DC', 'out')), PE_RIGHT()],
    },
    optimiser: {
        group: 'generator',
        fields: [{ name: 'manufacturer' }, { name: 'model' }, { name: 'ratedInputPowerW' }, { name: 'inputVoltageMinV' }, { name: 'inputVoltageMaxV' }, { name: 'outputCurrentA' }],
        size: fixed(60, 60),
        terminals: () => [needed(t('dc-in', 0.5, 0, 'DC', 'in')), needed(t('dc-out', 0.5, 1, 'DC', 'out'))],
        joins: () => [['dc-in', 'dc-out']],
    },
    // DC side
    'combiner-box': {
        group: 'dcSide',
        // Since 4.6f ("combiner boxes at scale") its rated DC voltage and rated
        // output current, which the combiner box checks read.
        fields: [
            { name: 'manufacturer' },
            { name: 'model' },
            { name: 'inputs', neededForChecks: true },
            { name: 'ratedDcVoltageV', neededForChecks: true },
            { name: 'ratedCurrentA', neededForChecks: true },
            { name: 'ipRating' },
            { name: 'location' },
        ],
        size: (values) => ({ w: wideFor(count(values, 'inputs', 2), 100), h: 80 }),
        terminals: (values) => [...row('in', count(values, 'inputs', 2), 'top', 'DC', 'in'), needed(t('out', 0.5, 1, 'DC', 'out')), PE_RIGHT()],
        joins: (values) => [[...row('in', count(values, 'inputs', 2), 'top', 'DC', 'in').map((tm) => tm.id), 'out']],
    },
    fuse: {
        group: 'dcSide',
        fields: [{ name: 'system' }, { name: 'fuseClass' }, { name: 'ratedCurrentA', neededForChecks: true }, { name: 'ratedDcVoltageV' }, { name: 'ratedVoltageV' }],
        size: fixed(40, 80),
        terminals: (values) => [needed(t('a', 0.5, 0, systemOf(values, 'DC'), 'both')), needed(t('b', 0.5, 1, systemOf(values, 'DC'), 'both'))],
        joins: () => [['a', 'b']],
    },
    isolator: {
        group: 'dcSide',
        fields: [{ name: 'system' }, { name: 'ratedCurrentA' }, { name: 'ratedDcVoltageV' }, { name: 'ratedVoltageV' }, { name: 'poles' }, { name: 'location' }],
        size: fixed(40, 80),
        terminals: (values) => [needed(t('a', 0.5, 0, systemOf(values, 'DC'), 'both')), needed(t('b', 0.5, 1, systemOf(values, 'DC'), 'both'))],
        joins: () => [['a', 'b']],
    },
    spd: {
        group: 'dcSide',
        fields: [
            { name: 'system' },
            { name: 'spdType' },
            { name: 'maxContinuousVoltageV', neededForChecks: true },
            { name: 'nominalDischargeKa' },
            { name: 'maxDischargeKa' },
        ],
        size: fixed(40, 80),
        terminals: (values) => [needed(t('line', 0.5, 0, systemOf(values, 'DC'), 'both')), needed(t('pe', 0.5, 1, 'PE', 'both'))],
    },
    // Conversion
    inverter: {
        group: 'conversion',
        fields: INVERTER_FIELDS,
        size: (values) => ({ w: inverterWidth(values), h: 100 }),
        terminals: (values) => [...MPPT_INPUTS(values), needed(t('ac', 0.5, 1, acOf(values, 'acConnection'), 'out')), PE_RIGHT(), t('data', 0, 0.5, 'DATA', 'both')],
    },
    'hybrid-inverter': {
        group: 'conversion',
        fields: [...INVERTER_FIELDS, ...BATTERY_PORT, { name: 'backupOutputKw' }],
        size: (values) => ({ w: inverterWidth(values), h: 120 }),
        terminals: (values) => [
            ...MPPT_INPUTS(values),
            t('battery', 0, 0.75, 'DC', 'both'),
            t('ac', 0.25, 1, acOf(values, 'acConnection'), 'both'),
            t('backup', 0.75, 1, acOf(values, 'acConnection'), 'out'),
            PE_RIGHT(),
            t('data', 0, 0.35, 'DATA', 'both'),
        ],
    },
    'charge-controller': {
        group: 'conversion',
        fields: [{ name: 'manufacturer' }, { name: 'model' }, { name: 'maxDcVoltageV' }, ...BATTERY_PORT],
        size: fixed(80, 80),
        terminals: () => [needed(t('pv', 0.5, 0, 'DC', 'in')), needed(t('battery', 0.5, 1, 'DC', 'both')), PE_RIGHT()],
    },
    // Storage
    battery: {
        group: 'storage',
        fields: [
            { name: 'manufacturer' },
            { name: 'model' },
            { name: 'chemistry' },
            { name: 'usableEnergyKwh' },
            { name: 'nominalVoltageV' },
            { name: 'maxChargeCurrentA' },
            { name: 'maxDischargeCurrentA' },
            { name: 'modulesInSeries' },
            { name: 'modulesInParallel' },
        ],
        size: fixed(80, 80),
        terminals: () => [needed(t('dc', 0.5, 0, 'DC', 'both')), PE_RIGHT(), t('data', 0, 0.5, 'DATA', 'both')],
    },
    // AC side
    breaker: {
        group: 'acSide',
        fields: [
            { name: 'system' },
            { name: 'ratedCurrentA', neededForChecks: true },
            { name: 'curve' },
            { name: 'breakingCapacityKa' },
            { name: 'poles' },
            { name: 'ratedVoltageV' },
        ],
        size: fixed(40, 80),
        terminals: (values) => [needed(t('a', 0.5, 0, systemOf(values, 'AC1'), 'both')), needed(t('b', 0.5, 1, systemOf(values, 'AC1'), 'both'))],
        joins: () => [['a', 'b']],
    },
    rcd: {
        group: 'acSide',
        fields: [{ name: 'acSystem' }, { name: 'rcdType', neededForChecks: true }, { name: 'residualCurrentMa' }, { name: 'ratedCurrentA' }, { name: 'poles' }],
        size: fixed(40, 80),
        terminals: (values) => [needed(t('a', 0.5, 0, acOf(values, 'acSystem'), 'both')), needed(t('b', 0.5, 1, acOf(values, 'acSystem'), 'both'))],
        joins: () => [['a', 'b']],
    },
    rcbo: {
        group: 'acSide',
        fields: [
            { name: 'acSystem' },
            { name: 'rcdType', neededForChecks: true },
            { name: 'residualCurrentMa' },
            { name: 'ratedCurrentA', neededForChecks: true },
            { name: 'curve' },
            { name: 'breakingCapacityKa' },
            { name: 'poles' },
        ],
        size: fixed(40, 80),
        terminals: (values) => [needed(t('a', 0.5, 0, acOf(values, 'acSystem'), 'both')), needed(t('b', 0.5, 1, acOf(values, 'acSystem'), 'both'))],
        joins: () => [['a', 'b']],
    },
    contactor: {
        group: 'acSide',
        fields: [{ name: 'acSystem' }, { name: 'ratedCurrentA' }, { name: 'poles' }, { name: 'coilVoltageV' }],
        size: fixed(40, 80),
        terminals: (values) => [needed(t('a', 0.5, 0, acOf(values, 'acSystem'), 'both')), needed(t('b', 0.5, 1, acOf(values, 'acSystem'), 'both'))],
        joins: () => [['a', 'b']],
    },
    'changeover-switch': {
        group: 'acSide',
        fields: [{ name: 'acSystem' }, { name: 'changeoverKind' }, { name: 'ratedCurrentA' }, { name: 'poles' }],
        size: fixed(80, 80),
        terminals: (values) => [
            t('source-1', 0.25, 0, acOf(values, 'acSystem'), 'in'),
            t('source-2', 0.75, 0, acOf(values, 'acSystem'), 'in'),
            needed(t('common', 0.5, 1, acOf(values, 'acSystem'), 'out')),
        ],
        joins: () => [['source-1', 'source-2', 'common']],
    },
    'distribution-board': {
        group: 'acSide',
        fields: [{ name: 'acSystem' }, { name: 'ways', neededForChecks: true }, { name: 'busbarRatingA' }, { name: 'location' }],
        // One outgoing terminal per way, up to the cap less the incoming and PE terminals.
        size: (values) => ({ w: wideFor(Math.min(count(values, 'ways', 4), BOARD_WAY_TERMINALS_MAX), 160), h: 80 }),
        terminals: (values) => BOARD_TERMINALS(values),
        joins: liveJoined((values) => BOARD_TERMINALS(values)),
    },
    busbar: {
        group: 'acSide',
        fields: [{ name: 'acSystem' }, { name: 'ratedCurrentA' }, { name: 'taps' }],
        size: (values) => ({ w: wideFor(count(values, 'taps', 3), 120), h: 40 }),
        terminals: (values) => BUSBAR_TERMINALS(values),
        joins: liveJoined((values) => BUSBAR_TERMINALS(values)),
    },
    // Metering
    meter: {
        group: 'metering',
        fields: [{ name: 'meterRole' }, { name: 'acSystem' }, { name: 'manufacturer' }, { name: 'model' }, { name: 'ctPrimaryA' }, { name: 'ctSecondaryA' }],
        size: fixed(80, 80),
        terminals: (values) => [needed(t('a', 0.5, 0, acOf(values, 'acSystem'), 'both')), needed(t('b', 0.5, 1, acOf(values, 'acSystem'), 'both')), t('data', 1, 0.5, 'DATA', 'both')],
        joins: () => [['a', 'b']],
    },
    'current-transformer': {
        group: 'metering',
        fields: [{ name: 'acSystem' }, { name: 'ctPrimaryA' }, { name: 'ctSecondaryA' }],
        size: fixed(60, 80),
        terminals: (values) => [needed(t('a', 0.5, 0, acOf(values, 'acSystem'), 'both')), needed(t('b', 0.5, 1, acOf(values, 'acSystem'), 'both')), t('data', 1, 0.5, 'DATA', 'out')],
        joins: () => [['a', 'b']],
    },
    'monitoring-device': {
        group: 'metering',
        fields: [{ name: 'manufacturer' }, { name: 'model' }, { name: 'dataPorts' }],
        size: (values) => ({ w: wideFor(count(values, 'dataPorts', 2), 80), h: 60 }),
        terminals: (values) => [...row('data', count(values, 'dataPorts', 2), 'top', 'DATA', 'both'), t('ac', 0.5, 1, 'AC1', 'in')],
    },
    // Grid
    'grid-connection': {
        group: 'grid',
        procured: false,
        fields: [
            { name: 'acSystem' },
            { name: 'earthingSystem' },
            { name: 'networkOperator' },
            { name: 'maxExportKw' },
            { name: 'prospectiveShortCircuitKa' },
        ],
        size: fixed(100, 80),
        terminals: (values) => [needed(t('supply', 0.5, 0, acOf(values, 'acSystem', 'AC3'), 'both')), PE_RIGHT()],
    },
    // Medium voltage (4.6f; decision 400's utility scale). The MV side of a
    // plant, drawn single-line as the LV symbols are: power flows down the
    // page, so a step-up transformer takes the inverters' LV at its top and
    // gives MV at its bottom. Ratings only; no manufacturer or model (they
    // have no equipment library kind, as a protective device has none).
    'mv-transformer': {
        group: 'mediumVoltage',
        fields: [
            { name: 'ratedPowerKva' },
            { name: 'lvWindingVoltageV' },
            { name: 'mvWindingVoltageKv' },
            { name: 'vectorGroup' },
            { name: 'impedancePct' },
            { name: 'transformerInsulation' },
            { name: 'location' },
        ],
        size: fixed(80, 120),
        // Its windings do not conduct to each other (it turns one voltage into another, as an inverter turns DC into AC).
        terminals: () => [needed(t('lv', 0.5, 0, 'AC3', 'in')), needed(t('mv', 0.5, 1, 'MV', 'out')), PE_RIGHT()],
    },
    'ring-main-unit': {
        group: 'mediumVoltage',
        fields: [
            { name: 'ratedVoltageKv' },
            { name: 'ratedCurrentA' },
            { name: 'ringSwitches' },
            { name: 'transformerFeeders' },
            { name: 'feederProtection' },
            { name: 'breakingCapacityKa' },
            { name: 'metering' },
            { name: 'switchgearInsulation' },
            { name: 'location' },
        ],
        size: (values) => ({ w: wideFor(Math.max(count(values, 'ringSwitches', 2), count(values, 'transformerFeeders', 1)), 120), h: 80 }),
        terminals: (values) => RMU_TERMINALS(values),
        joins: liveJoined((values) => RMU_TERMINALS(values)),
    },
    'mv-switchgear': {
        group: 'mediumVoltage',
        fields: [
            { name: 'ratedVoltageKv' },
            { name: 'busbarRatingA' },
            { name: 'incomingFeeders' },
            { name: 'outgoingFeeders' },
            { name: 'breakingCapacityKa' },
            { name: 'metering' },
            { name: 'switchgearInsulation' },
            { name: 'location' },
        ],
        size: (values) => ({ w: wideFor(Math.max(count(values, 'incomingFeeders', 1), count(values, 'outgoingFeeders', 2)), 160), h: 80 }),
        terminals: (values) => SWITCHGEAR_TERMINALS(values),
        joins: liveJoined((values) => SWITCHGEAR_TERMINALS(values)),
    },
    'mv-circuit-breaker': {
        group: 'mediumVoltage',
        fields: [{ name: 'ratedVoltageKv' }, { name: 'ratedCurrentA' }, { name: 'breakingCapacityKa' }, { name: 'interruptingMedium' }],
        size: fixed(40, 80),
        // Its trip input takes a protection relay's trip output.
        terminals: () => [needed(t('a', 0.5, 0, 'MV', 'both')), needed(t('b', 0.5, 1, 'MV', 'both')), t('trip', 0, 0.5, 'DATA', 'in')],
        joins: () => [['a', 'b']],
    },
    'mv-current-transformer': {
        group: 'mediumVoltage',
        fields: [{ name: 'ratedVoltageKv' }, { name: 'ctPrimaryA' }, { name: 'ctSecondaryA' }],
        size: fixed(60, 80),
        terminals: () => [needed(t('a', 0.5, 0, 'MV', 'both')), needed(t('b', 0.5, 1, 'MV', 'both')), t('data', 1, 0.5, 'DATA', 'out')],
        joins: () => [['a', 'b']],
    },
    'protection-relay': {
        group: 'mediumVoltage',
        // Its functions as typed (IEC 60255's, such as "I>, I>>, U<, f<"); never a setting (decision 400: no coordination).
        fields: [{ name: 'protectionFunctions' }, { name: 'auxiliarySupplyV' }, { name: 'ctPrimaryA' }, { name: 'ctSecondaryA' }, { name: 'location' }],
        size: fixed(80, 60),
        // Data terminals only. Its measuring and trip terminals are required (owner decision 585, the one exception to 4.6c's rule that no
        // data terminal is required): a relay that measures nothing or trips nothing protects nothing. Its communication port is not.
        terminals: () => [needed(t('measuring', 0.5, 0, 'DATA', 'in')), needed(t('trip', 0.5, 1, 'DATA', 'out')), t('comms', 1, 0.5, 'DATA', 'both')],
    },
    'mv-grid-connection': {
        group: 'mediumVoltage',
        procured: false,
        // The operator's MV network: its nominal voltage, the operator and the export the connection allows; never operator data a check would need (decision 400).
        fields: [{ name: 'networkVoltageKv' }, { name: 'networkOperator' }, { name: 'maxExportKw' }],
        size: fixed(100, 80),
        terminals: () => [needed(t('supply', 0.5, 0, 'MV', 'both')), PE_RIGHT()],
    },
    // Other sources and loads (off-grid and hybrid systems)
    generator: {
        group: 'other',
        fields: [{ name: 'manufacturer' }, { name: 'model' }, { name: 'ratedPowerKva' }, { name: 'acConnection' }],
        size: fixed(80, 80),
        terminals: (values) => [needed(t('ac', 0.5, 1, acOf(values, 'acConnection'), 'out')), PE_RIGHT()],
    },
    load: {
        group: 'other',
        procured: false,
        fields: [{ name: 'ratedPowerKw' }, { name: 'acConnection' }],
        size: fixed(80, 60),
        terminals: (values) => [needed(t('ac', 0.5, 0, acOf(values, 'acConnection'), 'in')), PE_RIGHT()],
    },
    'ev-charger': {
        group: 'other',
        fields: [{ name: 'manufacturer' }, { name: 'model' }, { name: 'ratedPowerKw' }, { name: 'ratedCurrentA' }, { name: 'acConnection' }],
        size: fixed(80, 80),
        terminals: (values) => [needed(t('ac', 0.5, 0, acOf(values, 'acConnection'), 'in')), PE_RIGHT(), t('data', 0, 0.5, 'DATA', 'both')],
    },
    // Earthing
    'earth-electrode': {
        group: 'earthing',
        fields: [{ name: 'electrodeKind' }, { name: 'resistanceOhm' }],
        size: fixed(60, 60),
        terminals: () => [needed(t('pe', 0.5, 0, 'PE', 'both'))],
    },
    'earthing-terminal': {
        group: 'earthing',
        fields: [{ name: 'connections' }, { name: 'lightningProtection' }, { name: 'location' }],
        size: (values) => ({ w: wideFor(count(values, 'connections', 4), 100), h: 40 }),
        terminals: (values) => row('pe', count(values, 'connections', 4), 'top', 'PE', 'both'),
        // An earthing terminal joins the protective conductors it takes.
        joins: (values) => [row('pe', count(values, 'connections', 4), 'top', 'PE', 'both').map((tm) => tm.id)],
    },
} as const satisfies Record<string, ElectricalSymbolSpec>;

export type ElectricalSymbolId = keyof typeof ELECTRICAL_SYMBOLS;
export const ELECTRICAL_SYMBOL_IDS = Object.keys(ELECTRICAL_SYMBOLS) as ElectricalSymbolId[];

export function isElectricalSymbolId(value: unknown): value is ElectricalSymbolId {
    return typeof value === 'string' && Object.prototype.hasOwnProperty.call(ELECTRICAL_SYMBOLS, value);
}

// ─── The equipment library's kinds (4.6b) ─────────────────────────────────

/**
 * The equipment library's kinds (decision 413; Islestone's `docs/electrical.md`, "The
 * equipment library"): each is a symbol whose spec carries a manufacturer and
 * a model, and names the symbols an entry of it is picked onto. A PV module's
 * datasheet goes onto a module, a string or an array (strings are what an
 * SLD draws); every other kind onto its own symbol. A protective device, a
 * board, a busbar, a current transformer, the grid connection, a load and the
 * earthing carry no manufacturer or model (the 4.6 map's bill of materials
 * counts protective devices by rating), so they have no kind. An entry holds
 * the kind's symbol's fields less its per-design ones (`perDesign`).
 */
export const EQUIPMENT_KINDS = {
    'pv-module': ['pv-module', 'pv-string', 'pv-array'],
    optimiser: ['optimiser'],
    'combiner-box': ['combiner-box'],
    inverter: ['inverter'],
    'hybrid-inverter': ['hybrid-inverter'],
    'charge-controller': ['charge-controller'],
    battery: ['battery'],
    meter: ['meter'],
    'monitoring-device': ['monitoring-device'],
    generator: ['generator'],
    'ev-charger': ['ev-charger'],
} as const satisfies Partial<Record<ElectricalSymbolId, readonly ElectricalSymbolId[]>>;
export type EquipmentKind = keyof typeof EQUIPMENT_KINDS;
export const EQUIPMENT_KIND_IDS = Object.keys(EQUIPMENT_KINDS) as EquipmentKind[];

export function isEquipmentKind(value: unknown): value is EquipmentKind {
    return typeof value === 'string' && Object.prototype.hasOwnProperty.call(EQUIPMENT_KINDS, value);
}
/** The kinds whose entries may be picked onto `symbol` (none for a symbol no kind names). */
export function equipmentKindsFor(symbol: string): EquipmentKind[] {
    return EQUIPMENT_KIND_IDS.filter((kind) => (EQUIPMENT_KINDS[kind] as readonly string[]).includes(symbol));
}
/** The symbols a library entry may be picked onto: they alone carry `equipmentId`. */
const EQUIPMENT_SYMBOLS: ReadonlySet<string> = new Set(EQUIPMENT_KIND_IDS.flatMap((kind) => EQUIPMENT_KINDS[kind] as readonly string[]));
/** The library entry a symbol's values were copied from (`ElectricalEquipment.id`). */
export const EQUIPMENT_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * The electrical shape's props as stored: the symbol, its designation, the
 * symbol's own fields (each optional), on a symbol a library kind is
 * picked onto the entry its values were copied from (4.6b; decision 413),
 * and the work item it is linked to (4.6d; decision 409).
 */
export type ElectricalShapeProps = { symbol: ElectricalSymbolId; designation: string; equipmentId?: string; workItemId?: string } & Partial<Record<ElectricalFieldName, number | string>>;

/**
 * The work item a symbol is linked to (4.6d; decision 409): its id alone,
 * never a key or a title (Islestone's ADR 0005 §6.3), shown by the item's key through
 * the refs read and recorded by the store path in `PageItemMention`. Any
 * symbol may carry one. The work item shape's own id form.
 */
export const LINKED_WORK_ITEM_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

/** A symbol's terminals for its props (`[]` for an unknown symbol). */
export function electricalTerminals(props: { symbol: string } & ElectricalValues): TerminalSpec[] {
    if (!isElectricalSymbolId(props.symbol)) return [];
    return (ELECTRICAL_SYMBOLS[props.symbol] as ElectricalSymbolSpec).terminals(props);
}
/** A symbol's size in canvas units (a 40-unit square for an unknown symbol). */
export function electricalSize(props: { symbol: string } & ElectricalValues): { w: number; h: number } {
    if (!isElectricalSymbolId(props.symbol)) return { w: 40, h: 40 };
    return (ELECTRICAL_SYMBOLS[props.symbol] as ElectricalSymbolSpec).size(props);
}
/** The fields a symbol holds, in the inspector's order. */
export function symbolFields(symbol: ElectricalSymbolId): readonly SymbolField[] {
    return (ELECTRICAL_SYMBOLS[symbol] as ElectricalSymbolSpec).fields;
}
/** A symbol's text for search and the fallback (decision 396): its designation and model. */
export function electricalText(props: ElectricalValues): string {
    return [props.designation, props.model].filter((v): v is string => typeof v === 'string' && v.trim() !== '').join(' ');
}

// ─── Conductors ───────────────────────────────────────────────────────────

/** IEC 60228's nominal cross-sections (mm²), a closed list. */
export const CONDUCTOR_CROSS_SECTIONS = [0.5, 0.75, 1, 1.5, 2.5, 4, 6, 10, 16, 25, 35, 50, 70, 95, 120, 150, 185, 240, 300, 400, 500, 630, 800, 1000] as const;
/** IEC 60364-5-52's reference installation methods. */
export const INSTALLATION_METHODS = ['A1', 'A2', 'B1', 'B2', 'C', 'D1', 'D2', 'E', 'F', 'G'] as const;
export const CONDUCTOR_ROUTES = ['straight', 'orthogonal'] as const;

/** A conductor's fields beyond its ends, route and system (the inspector's, with their bounds). */
export const CONDUCTOR_FIELDS = {
    cores: { kind: 'number', unit: 'count', min: 1, max: 12, integer: true },
    crossSectionMm2: { kind: 'enum', options: CONDUCTOR_CROSS_SECTIONS.map(String) },
    material: { kind: 'enum', options: ['Cu', 'Al'] },
    lengthM: { kind: 'number', unit: 'm', min: 0, max: 10_000 },
    cableType: TEXT,
    installationMethod: { kind: 'enum', options: INSTALLATION_METHODS },
} as const satisfies Record<string, ElectricalFieldSpec>;
export type ConductorFieldName = keyof typeof CONDUCTOR_FIELDS;
/** Which conductor fields a check reads (4.6c's voltage drop). */
export const CONDUCTOR_FIELDS_FOR_CHECKS: ReadonlySet<ConductorFieldName> = new Set(['crossSectionMm2', 'material', 'lengthM']);

export type ConductorShapeProps = {
    start: { x: number; y: number };
    end: { x: number; y: number };
    route: (typeof CONDUCTOR_ROUTES)[number];
    system: TerminalSystem;
    designation: string;
} & Partial<Record<ConductorFieldName, number | string>>;

export type TerminalBindingProps = { end: 'start' | 'end'; terminalId: string };

// ─── The design basis (4.6c) ──────────────────────────────────────────────

/**
 * What a drawing is checked against, entered by the person for the site and
 * held on the canvas's document record (`meta.designBasis`; the 4.6 map's
 * "the design temperatures and limits as canvas properties"): the lowest
 * temperature the modules will meet (a string's highest voltage, at dawn on
 * the coldest day, when a cell is at the air's temperature), the highest cell
 * temperature (its lowest working voltage), and the voltage drop the person
 * allows on DC and on AC conductors, as a percentage of the circuit's voltage.
 * None has a default: a check that needs one the drawing lacks is "Not
 * checked" (decision 407).
 */
export const DESIGN_BASIS_FIELDS = {
    minDesignTempC: { kind: 'number', unit: 'degC', min: -60, max: 30 },
    maxCellTempC: { kind: 'number', unit: 'degC', min: 0, max: 100 },
    voltageDropLimitDcPct: { kind: 'number', unit: 'pct', min: 0.1, max: 10 },
    voltageDropLimitAcPct: { kind: 'number', unit: 'pct', min: 0.1, max: 10 },
} as const satisfies Record<string, ElectricalFieldSpec>;
export type DesignBasisFieldName = keyof typeof DESIGN_BASIS_FIELDS;
export type DesignBasis = Partial<Record<DesignBasisFieldName, number>>;
/** The document record's `meta` key the design basis is held under. */
export const DESIGN_BASIS_META_KEY = 'designBasis';

// ─── The bill of materials' settings (4.6d) ───────────────────────────────

/**
 * What the person sets for the drawing's bill of materials (the 4.6 map's
 * "conductor length … with a margin the person sets"): the share added to
 * every conductor's drawn length. Held on the canvas's document record
 * beside the design basis (`meta.billOfMaterials`), so it travels with the
 * drawing and its versions and the print view reads the same. No default:
 * none set is no margin.
 */
export const BILL_OF_MATERIALS_FIELDS = {
    conductorMarginPct: { kind: 'number', unit: 'pct', min: 0, max: 100 },
} as const satisfies Record<string, ElectricalFieldSpec>;
export type BillOfMaterialsFieldName = keyof typeof BILL_OF_MATERIALS_FIELDS;
export type BillOfMaterialsSettings = Partial<Record<BillOfMaterialsFieldName, number>>;
/** The document record's `meta` key the bill of materials' settings are held under. */
export const BILL_OF_MATERIALS_META_KEY = 'billOfMaterials';

/**
 * A bill of materials line's key (4.6d; decision 409): what "Create work
 * items" takes as a row's source when the row is a line, not a shape. Made
 * by `src/lib/pm/electrical/tables.ts` from the line's symbol or system and a
 * hash of what it counts by; plain ASCII, never a name or a value.
 */
export const BILL_OF_MATERIALS_LINE_KEY_PATTERN = /^[a-z0-9-]{1,64}$/;

// ─── The title block (4.6d) ───────────────────────────────────────────────

/** The title block's tldraw shape type (Islestone's ADR 0006 "Title block"; decision 408). */
export const TITLE_BLOCK_SHAPE_TYPE = 'islestone-title-block';
/**
 * Its fields, each typed by the person (decision 408: "project, site,
 * designer's name typed by the person, revision, date"): plain text of at
 * most 120 characters, the date a calendar day `YYYY-MM-DD`; an empty
 * string is a field left blank.
 */
export const TITLE_BLOCK_FIELDS = ['project', 'site', 'designer', 'revision', 'date'] as const;
export type TitleBlockField = (typeof TITLE_BLOCK_FIELDS)[number];
export type TitleBlockShapeProps = Record<TitleBlockField, string>;
/** The title block's size in canvas units: fixed, like a symbol's. */
export const TITLE_BLOCK_SIZE = { w: 400, h: 150 } as const;

/** A title block's date: empty, or a real calendar day. */
export function isTitleBlockDate(value: unknown): boolean {
    if (value === '') return true;
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const [y, m, d] = value.split('-').map(Number) as [number, number, number];
    const at = new Date(Date.UTC(y, m - 1, d));
    return at.getUTCFullYear() === y && at.getUTCMonth() === m - 1 && at.getUTCDate() === d;
}

/** A new title block: every field blank. */
export function defaultTitleBlockProps(): TitleBlockShapeProps {
    return { project: '', site: '', designer: '', revision: '', date: '' };
}

/**
 * A title block's text for search and the fallback (decision 396): its
 * project, site and revision. The designer's name is a person's, so it is
 * not made searchable, and the date says nothing to search for.
 */
export function titleBlockText(props: Partial<TitleBlockShapeProps>): string {
    return [props.project, props.site, props.revision].filter((v): v is string => typeof v === 'string' && v.trim() !== '').join(' ');
}

// ─── The array layout and the scale (4.6e) ────────────────────────────────

/**
 * The drawing's scale (the map's "a scale set per canvas (pixels per metre,
 * from one measured line)"): how many canvas units are one metre, held on the
 * document record (`meta.scale`) beside the design basis. "Set scale" (ADR
 * 0006 "Underlay") measures one line, usually across the underlay, and the
 * person types its real length. No default: without one an array layout is
 * drawn "Not to scale".
 */
export const SCALE_FIELDS = {
    unitsPerMetre: { kind: 'number', unit: 'ratio', min: 0.01, max: 10_000 },
} as const satisfies Record<string, ElectricalFieldSpec>;
export type ScaleFieldName = keyof typeof SCALE_FIELDS;
export type CanvasScale = Partial<Record<ScaleFieldName, number>>;
/** The document record's `meta` key the scale is held under. */
export const SCALE_META_KEY = 'scale';

// ─── The line style (4.6h) ────────────────────────────────────────────────

/**
 * How the drawing draws a circuit (decision 404; Islestone's ADR 0006 "Line style"): one
 * line for all its conductors (single-line, the default and every drawing
 * made before 4.6h), or one line for each core (multi-line: DC + and −, AC
 * L or L1, L2, L3 and N), so the drawing can show a reversed polarity or a
 * phase on a neutral. Held on the document record (`meta.lineStyle`),
 * beside the design basis; absent is single-line.
 */
export const LINE_STYLES = ['singleLine', 'multiLine'] as const;
export type LineStyle = (typeof LINE_STYLES)[number];
/** The document record's `meta` key the line style is held under. */
export const LINE_STYLE_META_KEY = 'lineStyle';

// ─── Validators: Zod (the module's) ────────────────────────────────────────

export const BOUND = 10_000_000;
const point = z.object({ x: z.number().gte(-BOUND).lte(BOUND), y: z.number().gte(-BOUND).lte(BOUND) }).strict();
export const designation = z.string().max(ELECTRICAL_TEXT_MAX);

export function zodOf(spec: ElectricalFieldSpec): z.ZodType<number | string> {
    switch (spec.kind) {
        case 'number': {
            const n = z.number().gte(spec.min).lte(spec.max);
            return spec.integer ? n.int() : n;
        }
        case 'enum':
            return z.enum(spec.options as [string, ...string[]]);
        case 'text':
            return z.string().max(spec.max);
    }
}

/** One field's value as Islestone validates it, within its bounds (the equipment library's values too, 4.6b). */
export function electricalFieldSchema(name: ElectricalFieldName): z.ZodType<number | string> {
    return zodOf(ELECTRICAL_FIELDS[name]);
}

/** The library entry a shape's values were copied from: a symbol's, and an array layout's (`array-layout-spec.ts`). */
export const equipmentIdSchema = z.string().regex(EQUIPMENT_ID_PATTERN);
const linkedWorkItemIdSchema = z.string().regex(LINKED_WORK_ITEM_ID_PATTERN);

const symbolSchemas = ELECTRICAL_SYMBOL_IDS.map((symbol) =>
    z
        .object({
            symbol: z.literal(symbol),
            designation,
            ...(EQUIPMENT_SYMBOLS.has(symbol) ? { equipmentId: equipmentIdSchema.optional() } : {}),
            workItemId: linkedWorkItemIdSchema.optional(),
            ...Object.fromEntries(symbolFields(symbol).map((f) => [f.name, zodOf(ELECTRICAL_FIELDS[f.name]).optional()])),
        })
        .strict(),
);

/**
 * An electrical symbol's props (the module's side): the symbol, its
 * designation and its own fields only, each within its bounds, and at most
 * `ELECTRICAL_TERMINALS_MAX` terminals.
 */
export const electricalPropsSchema = z
    .discriminatedUnion('symbol', symbolSchemas as unknown as [z.ZodObject, ...z.ZodObject[]])
    .refine((props) => electricalTerminals(props as ElectricalShapeProps).length <= ELECTRICAL_TERMINALS_MAX);

/**
 * The design basis as the canvas's document record holds it (4.6c): each
 * value optional and within its bounds, nothing else.
 */
export const designBasisSchema = z
    .object(Object.fromEntries(Object.entries(DESIGN_BASIS_FIELDS).map(([name, spec]) => [name, zodOf(spec).optional()])) as Record<DesignBasisFieldName, z.ZodOptional<z.ZodNumber>>)
    .strict();

/** The bill of materials' settings as the canvas's document record holds them (4.6d): the conductor margin, nothing else. */
export const billOfMaterialsSettingsSchema = z
    .object(
        Object.fromEntries(Object.entries(BILL_OF_MATERIALS_FIELDS).map(([name, spec]) => [name, zodOf(spec).optional()])) as Record<
            BillOfMaterialsFieldName,
            z.ZodOptional<z.ZodNumber>
        >,
    )
    .strict();

/** The drawing's scale as the document record holds it (4.6e): canvas units per metre, nothing else. */
export const scaleSchema = z
    .object(Object.fromEntries(Object.entries(SCALE_FIELDS).map(([name, spec]) => [name, zodOf(spec).optional()])) as Record<ScaleFieldName, z.ZodOptional<z.ZodNumber>>)
    .strict();

/** A document record's `meta`: empty, the design basis (4.6c), the bill of materials' settings (4.6d), the scale (4.6e), the line style (4.6h), nothing else. */
export const canvasDocumentMetaSchema = z
    .object({
        [DESIGN_BASIS_META_KEY]: designBasisSchema.optional(),
        [BILL_OF_MATERIALS_META_KEY]: billOfMaterialsSettingsSchema.optional(),
        // The drawing's scale (4.6e): canvas units per metre.
        [SCALE_META_KEY]: scaleSchema.optional(),
        // The drawing's line style (4.6h): absent is single-line.
        [LINE_STYLE_META_KEY]: z.enum(LINE_STYLES).optional(),
    })
    .strict();

/** A document record's design basis, read leniently: `{}` for none or for one the schema refuses. */
export function designBasisOf(meta: unknown): DesignBasis {
    const parsed = canvasDocumentMetaSchema.safeParse(meta);
    return parsed.success ? ((parsed.data[DESIGN_BASIS_META_KEY] ?? {}) as DesignBasis) : {};
}

/** A document record's bill of materials settings, read leniently: `{}` for none or for one the schema refuses. */
export function billOfMaterialsSettingsOf(meta: unknown): BillOfMaterialsSettings {
    const parsed = canvasDocumentMetaSchema.safeParse(meta);
    return parsed.success ? ((parsed.data[BILL_OF_MATERIALS_META_KEY] ?? {}) as BillOfMaterialsSettings) : {};
}

/** A document record's scale, read leniently: `{}` for none or for one the schema refuses. */
export function canvasScaleOf(meta: unknown): CanvasScale {
    const parsed = canvasDocumentMetaSchema.safeParse(meta);
    return parsed.success ? ((parsed.data[SCALE_META_KEY] ?? {}) as CanvasScale) : {};
}

/** A conductor's props (the module's side). */
export const conductorPropsSchema = z
    .object({
        start: point,
        end: point,
        route: z.enum(CONDUCTOR_ROUTES),
        system: z.enum(TERMINAL_SYSTEMS),
        designation,
        ...Object.fromEntries(Object.entries(CONDUCTOR_FIELDS).map(([name, spec]) => [name, zodOf(spec).optional()])),
    })
    .strict();

/** A terminal binding's props (the module's side). */
export const terminalBindingPropsSchema = z.object({ end: z.enum(['start', 'end']), terminalId: z.string().regex(BOUND_TERMINAL_ID_PATTERN) }).strict();

/** A title block's props (the module's side): its five fields, each text within the bound, the date a calendar day or blank. */
export const titleBlockPropsSchema = z
    .object({
        project: z.string().max(ELECTRICAL_TEXT_MAX),
        site: z.string().max(ELECTRICAL_TEXT_MAX),
        designer: z.string().max(ELECTRICAL_TEXT_MAX),
        revision: z.string().max(ELECTRICAL_TEXT_MAX),
        date: z.string().refine(isTitleBlockDate),
    })
    .strict();

// ─── Validators: tldraw's (structural, generated from the same table) ─────

/** A tldraw validator (`T.Validatable`): structural, so this module holds no tldraw code. */
export interface ElectricalPropValidator<T> {
    validate(value: unknown): T;
}

/** A plain check made a validator that throws, as tldraw's own do. */
export function check<T>(what: string, ok: (value: unknown) => boolean): ElectricalPropValidator<T> {
    return {
        validate(value: unknown): T {
            if (!ok(value)) throw new Error(`Expected ${what}`);
            return value as T;
        },
    };
}
export function fieldCheck(spec: ElectricalFieldSpec): (value: unknown) => boolean {
    switch (spec.kind) {
        case 'number':
            return (v) => typeof v === 'number' && Number.isFinite(v) && v >= spec.min && v <= spec.max && (!spec.integer || Number.isInteger(v));
        case 'enum':
            return (v) => typeof v === 'string' && spec.options.includes(v);
        case 'text':
            return (v) => typeof v === 'string' && v.length <= spec.max;
    }
}
export const optional = (ok: (value: unknown) => boolean) => (value: unknown) => value === undefined || ok(value);
const isPoint = (v: unknown) => {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
    const p = v as Record<string, unknown>;
    return Object.keys(p).every((k) => k === 'x' || k === 'y') && [p.x, p.y].every((n) => typeof n === 'number' && Number.isFinite(n) && n >= -BOUND && n <= BOUND);
};
export const isDesignation = (v: unknown) => typeof v === 'string' && v.length <= ELECTRICAL_TEXT_MAX;

/** `equipmentId` as tldraw validates it, on a symbol and on an array layout. */
export const EQUIPMENT_ID_PROP: ElectricalPropValidator<unknown> = check('an equipment library id', optional((v) => typeof v === 'string' && EQUIPMENT_ID_PATTERN.test(v)));

/**
 * The electrical shape's props as tldraw validates them: the symbol and the
 * designation, and every field of every symbol, each optional and bounded
 * (tldraw validates props key by key; which fields belong to which symbol is
 * the Zod side's, which the binding applies to every local and remote record).
 */
export const ELECTRICAL_SHAPE_PROPS: Record<string, ElectricalPropValidator<unknown>> = {
    symbol: check('an electrical symbol', isElectricalSymbolId),
    designation: check('a designation', isDesignation),
    equipmentId: EQUIPMENT_ID_PROP,
    workItemId: check('a work item id', optional((v) => typeof v === 'string' && LINKED_WORK_ITEM_ID_PATTERN.test(v))),
    ...Object.fromEntries(Object.entries(ELECTRICAL_FIELDS).map(([name, spec]) => [name, check(`a valid ${name}`, optional(fieldCheck(spec)))])),
};

/** The conductor's props as tldraw validates them. */
export const CONDUCTOR_SHAPE_PROPS: Record<string, ElectricalPropValidator<unknown>> = {
    start: check('a point', isPoint),
    end: check('a point', isPoint),
    route: check('a route', (v) => (CONDUCTOR_ROUTES as readonly unknown[]).includes(v)),
    system: check('a terminal system', (v) => (TERMINAL_SYSTEMS as readonly unknown[]).includes(v)),
    designation: check('a designation', isDesignation),
    ...Object.fromEntries(Object.entries(CONDUCTOR_FIELDS).map(([name, spec]) => [name, check(`a valid ${name}`, optional(fieldCheck(spec)))])),
};

/** The title block's props as tldraw validates them. */
export const TITLE_BLOCK_SHAPE_PROPS: Record<TitleBlockField, ElectricalPropValidator<unknown>> = {
    project: check('a project', isDesignation),
    site: check('a site', isDesignation),
    designer: check('a designer', isDesignation),
    revision: check('a revision', isDesignation),
    date: check('a date', isTitleBlockDate),
};

/** The terminal binding's props as tldraw validates them. */
export const TERMINAL_BINDING_PROPS: Record<string, ElectricalPropValidator<unknown>> = {
    end: check('a conductor end', (v) => v === 'start' || v === 'end'),
    terminalId: check('a terminal id', (v) => typeof v === 'string' && BOUND_TERMINAL_ID_PATTERN.test(v)),
};

/** The props a new symbol starts with: its designation empty, no value typed yet. */
export function defaultElectricalProps(symbol: ElectricalSymbolId): ElectricalShapeProps {
    return { symbol, designation: '' };
}
/** The props a new conductor starts with: a straight DC conductor between its two ends. */
export function defaultConductorProps(end: { x: number; y: number } = { x: 120, y: 0 }): ConductorShapeProps {
    return { start: { x: 0, y: 0 }, end, route: 'straight', system: 'DC', designation: '' };
}
