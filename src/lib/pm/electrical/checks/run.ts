/**
 * The electrical checks over one drawing (Islestone module A34a; Islestone's
 * `src/lib/electrical/checks/run.ts`, sub-phase 4.6c, same licensor; its owner
 * decisions 404, 406 and 407; the 4.6 map's "Electrical rule checks on
 * connectivity" and "Calculations"; its `docs/electrical.md`, "Checks").
 *
 * `runElectricalChecks` builds the graph (`graph.ts`), applies the
 * connectivity rules, gathers each calculation's inputs from the symbols,
 * the conductors and the design basis, computes it (`calculations.ts`) and
 * judges it: "Within limits", "Warning", or "Not checked" naming the values
 * the drawing lacks. Computed on every read, never stored (decision 406's
 * "Nothing is stored"); the same records give the same results in any order.
 *
 * How the drawing is read, single-line (decision 404):
 *
 *   - A string is a PV string (Ns from `modulesInSeries`), a PV array (Ns
 *     strings of `modulesInSeries`, Np `stringsInParallel`) or a lone PV
 *     module (one module); its output is its `dc` terminal.
 *   - An input is an inverter's MPPT input or a charge controller's PV
 *     input. The strings on it are those its terminal reaches through
 *     conductors, the series devices (fuses, isolators, breakers, RCDs,
 *     contactors, meters, current transformers) and combiner boxes. An
 *     optimiser is not crossed: strings behind optimisers have their voltage
 *     set by the optimisers, so an input reached through one is "Not checked".
 *   - An inverter's AC circuit is what its AC output reaches through series
 *     devices alone, up to the first board, busbar or changeover: its
 *     breakers and RCDs are there.
 *   - A conductor's current is its upstream side's: cut the conductor, and
 *     the side holding the strings (DC) or the inverters' AC outputs (AC),
 *     while the other side holds the input (DC) or the grid connection (AC),
 *     is upstream. Anything else (a loop, a load circuit, an off-grid AC
 *     circuit) is "Not checked".
 *   - Utility scale (4.6f; decision 400). A combiner box's rated DC voltage
 *     is judged against the highest Voc,max on its DC circuit and its rated
 *     current against the design current of the strings feeding it: the
 *     map's own formulas on new limits. A medium-voltage symbol takes the
 *     connectivity rules (an `MV` terminal or conductor meeting an LV one is
 *     a "voltageLevel" mismatch; a ring main unit's or switchgear's busbar
 *     joins outputs) and no calculation, and an MV conductor's voltage drop
 *     is "Not checked": no formula of the map's applies to the MV side, and
 *     its checks would need the operator's data (short-circuit levels,
 *     protection coordination), which are out of scope.
 *
 *   - Multi-line (4.6h; decision 404). A multi-line drawing's terminals are
 *     its cores: the terminal-level connectivity rules (a symbol or terminal
 *     not connected, a loose end, the wrong kind of terminal) read them, so a
 *     core left free is "Terminal not connected", and `cores.ts` adds the
 *     polarity and phase-to-neutral checks. The circuit-level rules (outputs
 *     joined, a string on two inputs, different strings on one input) and
 *     every calculation read the drawing's single-line reading
 *     (`singleLineReading`: each core read as its terminal, one conductor a
 *     circuit), so no formula or figure changes.
 *
 * Client-safe and pure.
 */
import {
    CONDUCTOR_CROSS_SECTIONS,
    DESIGN_BASIS_FIELDS,
    type DesignBasis,
    type DesignBasisFieldName,
    type ElectricalSymbolId,
    type TerminalSystem,
} from '../spec';
import {
    currentFromKva,
    dcAcRatio,
    designShortCircuitCurrent,
    NOMINAL_AC_VOLTAGE,
    operatingCurrent,
    rcdTypeSuffices,
    RESISTIVITY,
    reverseCurrent,
    stringPowerKw,
    stringVocMax,
    voltageAt,
    voltageDropPct,
    type ConductorMaterial,
} from './calculations';
import { coreChecks, singleLineReading } from './cores';
import { compareResults, type CheckStatus, type CheckValue, type ElectricalCheckId, type ElectricalCheckResult } from './catalogue';
import {
    buildElectricalGraph,
    symbolsOf,
    terminalAt,
    terminalKey,
    walk,
    type ElectricalDrawing,
    type ElectricalGraph,
    type GraphConductor,
    type GraphSymbol,
    type TerminalKey,
} from './graph';

/** Two-terminal devices a circuit runs through (the series devices of a single-line diagram). */
const SERIES: ReadonlySet<ElectricalSymbolId> = new Set(['fuse', 'isolator', 'breaker', 'rcd', 'rcbo', 'contactor', 'meter', 'current-transformer']);
export const GENERATORS: ReadonlySet<ElectricalSymbolId> = new Set(['pv-module', 'pv-string', 'pv-array']);
const INVERTERS: ReadonlySet<ElectricalSymbolId> = new Set(['inverter', 'hybrid-inverter']);
/** Where outputs may be joined: a combiner box, a board, a busbar, and (4.6f) the busbar inside a ring main unit or MV switchgear. */
const JUNCTIONS: ReadonlySet<ElectricalSymbolId> = new Set(['combiner-box', 'distribution-board', 'busbar', 'ring-main-unit', 'mv-switchgear']);
const AC_JUNCTIONS: ReadonlySet<ElectricalSymbolId> = new Set(['distribution-board', 'busbar', 'changeover-switch']);

const dcCrosses = (s: GraphSymbol) => SERIES.has(s.symbol) || s.symbol === 'combiner-box';
const acCrosses = (s: GraphSymbol) => SERIES.has(s.symbol) || AC_JUNCTIONS.has(s.symbol);
const seriesCrosses = (s: GraphSymbol) => SERIES.has(s.symbol);

/** The names a symbol or conductor is shown by: its designation, and for a symbol which one it is. */
export interface CheckSubjectName {
    designation: string;
    symbol: ElectricalSymbolId | 'conductor';
}
export interface ElectricalChecksReport {
    results: ElectricalCheckResult[];
    names: Record<string, CheckSubjectName>;
    counts: Record<CheckStatus, number>;
}

const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);

/** A field's value, or its name in `missing`. */
function take(values: Readonly<Record<string, unknown>>, name: string, missing: Set<string>): number | undefined {
    const v = num(values[name]);
    if (v === undefined) missing.add(name);
    return v;
}

function makeResult(
    check: ElectricalCheckId,
    subjects: readonly string[],
    parts: {
        status: CheckStatus;
        terminalId?: string;
        reason?: string;
        inputs?: CheckValue[];
        figures?: CheckValue[];
        limits?: CheckValue[];
        missing?: Iterable<string>;
    },
): ElectricalCheckResult {
    const unique = [...new Set(subjects)];
    return {
        key: [check, ...unique, parts.terminalId ?? '', parts.reason ?? ''].join('|'),
        check,
        status: parts.status,
        subjects: unique,
        ...(parts.terminalId ? { terminalId: parts.terminalId } : {}),
        ...(parts.reason ? { reason: parts.reason } : {}),
        inputs: parts.inputs ?? [],
        figures: parts.figures ?? [],
        limits: parts.limits ?? [],
        missing: [...new Set(parts.missing ?? [])].sort(),
    };
}

const value = (name: string, v: number | string, unit?: string): CheckValue => (unit ? { name, value: v, unit } : { name, value: v });
const round = (n: number, digits = 2) => Math.round(n * 10 ** digits) / 10 ** digits;

// ─── Strings and inputs ───────────────────────────────────────────────────

/** A string as the checks and 4.6d's string table read it. */
export interface StringData {
    symbol: GraphSymbol;
    /** Modules in series and strings in parallel, where the drawing says them. */
    ns?: number;
    np?: number;
    nsMissing: string[];
    npMissing: string[];
}
export function stringData(s: GraphSymbol): StringData {
    const ns = s.symbol === 'pv-module' ? 1 : num(s.values.modulesInSeries);
    const np = s.symbol === 'pv-array' ? num(s.values.stringsInParallel) : 1;
    return {
        symbol: s,
        ns,
        np,
        nsMissing: ns === undefined ? ['modulesInSeries'] : [],
        npMissing: np === undefined ? ['stringsInParallel'] : [],
    };
}

/** A DC input and the strings it reaches (4.6d's string table reads them too). */
export interface Input {
    owner: GraphSymbol;
    terminalId: string;
    key: TerminalKey;
    strings: StringData[];
    optimised: boolean;
}

export function inputsOf(graph: ElectricalGraph): Input[] {
    const out: Input[] = [];
    for (const s of graph.symbols.values()) {
        const ids = INVERTERS.has(s.symbol) ? s.terminals.filter((t) => t.id.startsWith('mppt-')).map((t) => t.id) : s.symbol === 'charge-controller' ? ['pv'] : [];
        for (const id of ids) {
            const key = terminalKey(s.id, id);
            if (!graph.attached.has(key)) continue;
            const reached = walk(graph, [key], { crosses: dcCrosses });
            const reachedSymbols = symbolsOf(graph, reached);
            const strings = reachedSymbols.filter((r) => GENERATORS.has(r.symbol) && reached.has(terminalKey(r.id, 'dc'))).map(stringData);
            const optimised = reachedSymbols.some((r) => r.symbol === 'optimiser');
            out.push({ owner: s, terminalId: id, key, strings, optimised });
        }
    }
    return out;
}

/** A DC input key (an MPPT input or a charge controller's PV input). */
function isDcInput(graph: ElectricalGraph, key: TerminalKey): boolean {
    const at = terminalAt(graph, key);
    if (!at) return false;
    return (INVERTERS.has(at.symbol.symbol) && at.terminal.id.startsWith('mppt-')) || (at.symbol.symbol === 'charge-controller' && at.terminal.id === 'pv');
}

// ─── Connectivity ─────────────────────────────────────────────────────────

function compatible(conductor: TerminalSystem, terminal: TerminalSystem): string | null {
    if (conductor === terminal) return null;
    // A single-phase circuit may be taken from a three-phase terminal; never the reverse.
    if (conductor === 'AC1' && terminal === 'AC3') return null;
    if (conductor === 'PE' || terminal === 'PE') return 'earth';
    if (conductor === 'DATA' || terminal === 'DATA') return 'data';
    // 4.6f: a low-voltage circuit (DC, or AC up to 1 kV) meets a medium-voltage one, or the reverse.
    if (conductor === 'MV' || terminal === 'MV') return 'voltageLevel';
    if (conductor === 'AC3' && terminal === 'AC1') return 'threePhase';
    return 'dcAc';
}

/** The rules about terminals and conductors' ends: on a multi-line drawing, read on its cores (4.6h). */
function terminalConnectivity(graph: ElectricalGraph): ElectricalCheckResult[] {
    const results: ElectricalCheckResult[] = [];
    for (const s of graph.symbols.values()) {
        const joined = s.terminals.filter((t) => graph.attached.has(terminalKey(s.id, t.id)));
        if (s.terminals.length > 0 && joined.length === 0) {
            results.push(makeResult('unconnectedSymbol', [s.id], { status: 'warning' }));
            continue;
        }
        for (const t of s.terminals) {
            if (t.required && !graph.attached.has(terminalKey(s.id, t.id))) results.push(makeResult('unconnectedTerminal', [s.id], { status: 'warning', terminalId: t.id }));
        }
    }
    for (const c of graph.conductors.values()) {
        const loose = !c.ends.start && !c.ends.end ? 'bothEnds' : !c.ends.start ? 'start' : !c.ends.end ? 'end' : null;
        if (loose) results.push(makeResult('looseConductorEnd', [c.id], { status: 'warning', reason: loose }));
        for (const key of [c.ends.start, c.ends.end]) {
            if (!key) continue;
            const at = terminalAt(graph, key);
            const reason = at ? compatible(c.system, at.terminal.system) : null;
            if (at && reason) {
                results.push(
                    makeResult('systemMismatch', [c.id, at.symbol.id], {
                        status: 'warning',
                        terminalId: at.terminal.id,
                        reason,
                        inputs: [value('conductorSystem', c.system), value('terminalSystem', at.terminal.system)],
                    }),
                );
            }
        }
    }
    return results;
}

/** The rules about circuits (nets and MPPT inputs): on a multi-line drawing, read on its single-line reading (4.6h). */
function circuitConnectivity(graph: ElectricalGraph, inputs: readonly Input[]): ElectricalCheckResult[] {
    const results: ElectricalCheckResult[] = [];
    for (const net of graph.nets) {
        const terminals = net.map((key) => terminalAt(graph, key)).filter((t): t is NonNullable<typeof t> => !!t);
        const outputs = terminals.filter((t) => t.terminal.role === 'out');
        const owners = [...new Set(outputs.map((t) => t.symbol.id))].sort();
        const joined = terminals.some((t) => JUNCTIONS.has(t.symbol.symbol)) || terminals.some((t) => t.terminal.role === 'in' && t.terminal.system === 'DC');
        if (owners.length >= 2 && !joined) results.push(makeResult('outputsJoined', owners, { status: 'warning' }));
    }
    const byString = new Map<string, Input[]>();
    for (const input of inputs) for (const st of input.strings) byString.set(st.symbol.id, [...(byString.get(st.symbol.id) ?? []), input]);
    for (const [stringId, on] of [...byString].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
        if (on.length >= 2) results.push(makeResult('stringOnTwoInputs', [stringId, ...on.map((i) => i.owner.id)], { status: 'warning' }));
    }
    for (const input of inputs) {
        if (input.strings.length < 2) continue;
        const differs = (read: (st: StringData) => string | number | undefined) => new Set(input.strings.map(read).filter((v) => v !== undefined)).size > 1;
        const subjects = [input.owner.id, ...input.strings.map((st) => st.symbol.id)];
        const model = (st: StringData) => {
            const m = str(st.symbol.values.model);
            return m === undefined ? undefined : `${str(st.symbol.values.manufacturer) ?? ''}\u0000${m}`;
        };
        if (differs(model)) results.push(makeResult('mixedStringsOnInput', subjects, { status: 'warning', terminalId: input.terminalId, reason: 'model' }));
        if (differs((st) => st.ns)) results.push(makeResult('mixedStringsOnInput', subjects, { status: 'warning', terminalId: input.terminalId, reason: 'length' }));
        if (differs((st) => num(st.symbol.values.azimuthDeg)) || differs((st) => num(st.symbol.values.tiltDeg))) {
            results.push(makeResult('mixedStringsOnInput', subjects, { status: 'warning', terminalId: input.terminalId, reason: 'orientation' }));
        }
    }
    return results;
}

// ─── Calculations ─────────────────────────────────────────────────────────

/** The design basis value, or its name in `missing`. */
function basisValue(basis: DesignBasis, name: DesignBasisFieldName, missing: Set<string>): number | undefined {
    const v = num(basis[name]);
    if (v === undefined) missing.add(name);
    return v;
}
const basisInput = (name: DesignBasisFieldName, v: number) => value(name, v, DESIGN_BASIS_FIELDS[name].unit);

/** A string's Voc,max inputs and figure, or what it lacks. */
function vocMaxOf(st: StringData, basis: DesignBasis, missing: Set<string>): { vocMax: number; inputs: CheckValue[] } | null {
    st.nsMissing.forEach((m) => missing.add(m));
    const voc = take(st.symbol.values, 'vocV', missing);
    const beta = take(st.symbol.values, 'tempCoeffVocPctPerK', missing);
    const tMin = basisValue(basis, 'minDesignTempC', missing);
    if (st.ns === undefined || voc === undefined || beta === undefined || tMin === undefined) return null;
    return {
        vocMax: stringVocMax(st.ns, voc, beta, tMin),
        inputs: [value('modulesInSeries', st.ns), value('vocV', voc, 'V'), value('tempCoeffVocPctPerK', beta, 'pctPerK'), basisInput('minDesignTempC', tMin)],
    };
}

function judged(ok: boolean): CheckStatus {
    return ok ? 'withinLimits' : 'warning';
}

function stringChecks(graph: ElectricalGraph, inputs: readonly Input[], basis: DesignBasis): ElectricalCheckResult[] {
    const results: ElectricalCheckResult[] = [];
    // Against the module's own maximum system voltage: every string on the drawing.
    for (const s of graph.symbols.values()) {
        if (!GENERATORS.has(s.symbol)) continue;
        const st = stringData(s);
        const missing = new Set<string>();
        const v = vocMaxOf(st, basis, missing);
        const limit = take(s.values, 'maxSystemVoltageV', missing);
        if (!v || limit === undefined) {
            results.push(makeResult('stringVoltageModule', [s.id], { status: 'notChecked', missing }));
            continue;
        }
        results.push(
            makeResult('stringVoltageModule', [s.id], {
                status: judged(v.vocMax <= limit),
                inputs: v.inputs,
                figures: [value('vocMax', round(v.vocMax), 'V')],
                limits: [value('maxSystemVoltageV', limit, 'V')],
            }),
        );
    }
    for (const input of inputs) {
        const owner = input.owner;
        if (input.optimised) {
            results.push(makeResult('stringVoltageInverter', [owner.id], { status: 'notChecked', terminalId: input.terminalId, reason: 'optimiser' }));
            continue;
        }
        for (const st of input.strings) {
            const subjects = [st.symbol.id, owner.id];
            // Against the inverter's (or charge controller's) maximum DC input voltage.
            {
                const missing = new Set<string>();
                const v = vocMaxOf(st, basis, missing);
                const limit = take(owner.values, 'maxDcVoltageV', missing);
                results.push(
                    !v || limit === undefined
                        ? makeResult('stringVoltageInverter', subjects, { status: 'notChecked', terminalId: input.terminalId, missing })
                        : makeResult('stringVoltageInverter', subjects, {
                              status: judged(v.vocMax <= limit),
                              terminalId: input.terminalId,
                              inputs: v.inputs,
                              figures: [value('vocMax', round(v.vocMax), 'V')],
                              limits: [value('maxDcVoltageV', limit, 'V')],
                          }),
                );
            }
            // In the MPPT window at the hottest and the coldest cell (an inverter's, an energy matter).
            if (INVERTERS.has(owner.symbol)) {
                const missing = new Set<string>();
                st.nsMissing.forEach((m) => missing.add(m));
                const vmp = take(st.symbol.values, 'vmpV', missing);
                const beta = take(st.symbol.values, 'tempCoeffVocPctPerK', missing);
                const tMin = basisValue(basis, 'minDesignTempC', missing);
                const tMax = basisValue(basis, 'maxCellTempC', missing);
                const lo = take(owner.values, 'mpptMinV', missing);
                const hi = take(owner.values, 'mpptMaxV', missing);
                const start = num(owner.values.startVoltageV);
                if (st.ns === undefined || vmp === undefined || beta === undefined || tMin === undefined || tMax === undefined || lo === undefined || hi === undefined) {
                    results.push(makeResult('mpptWindow', subjects, { status: 'notChecked', terminalId: input.terminalId, missing }));
                } else {
                    const hot = voltageAt(st.ns, vmp, beta, tMax);
                    const cold = voltageAt(st.ns, vmp, beta, tMin);
                    const low = start === undefined ? lo : Math.max(lo, start);
                    results.push(
                        makeResult('mpptWindow', subjects, {
                            status: judged(hot >= low && cold <= hi),
                            terminalId: input.terminalId,
                            inputs: [
                                value('modulesInSeries', st.ns),
                                value('vmpV', vmp, 'V'),
                                value('tempCoeffVocPctPerK', beta, 'pctPerK'),
                                basisInput('minDesignTempC', tMin),
                                basisInput('maxCellTempC', tMax),
                            ],
                            figures: [value('vmpHot', round(hot), 'V'), value('vmpCold', round(cold), 'V')],
                            limits: [value('mpptMinV', lo, 'V'), ...(start === undefined ? [] : [value('startVoltageV', start, 'V')]), value('mpptMaxV', hi, 'V')],
                        }),
                    );
                }
            }
        }
    }
    return results;
}

function inputCurrentChecks(graph: ElectricalGraph, inputs: readonly Input[]): ElectricalCheckResult[] {
    const results: ElectricalCheckResult[] = [];
    for (const input of inputs) {
        if (input.optimised || input.strings.length === 0) continue;
        const owner = input.owner;
        const subjects = [owner.id, ...input.strings.map((st) => st.symbol.id)];
        const perString = (field: 'iscA' | 'impA', missing: Set<string>) =>
            input.strings.map((st) => {
                st.npMissing.forEach((m) => missing.add(m));
                return { np: st.np, value: take(st.symbol.values, field, missing) };
            });
        if (INVERTERS.has(owner.symbol)) {
            const missing = new Set<string>();
            const rows = perString('iscA', missing);
            const limit = take(owner.values, 'maxShortCircuitCurrentA', missing);
            if (missing.size > 0 || limit === undefined) results.push(makeResult('mpptShortCircuitCurrent', subjects, { status: 'notChecked', terminalId: input.terminalId, missing }));
            else {
                const design = designShortCircuitCurrent(rows.map((r) => ({ np: r.np!, iscA: r.value! })));
                results.push(
                    makeResult('mpptShortCircuitCurrent', subjects, {
                        status: judged(design <= limit),
                        terminalId: input.terminalId,
                        inputs: [value('strings', rows.reduce((n, r) => n + r.np!, 0)), value('iscA', Math.max(...rows.map((r) => r.value!)), 'A')],
                        figures: [value('designCurrent', round(design), 'A')],
                        limits: [value('maxShortCircuitCurrentA', limit, 'A')],
                    }),
                );
            }
            const missingOp = new Set<string>();
            const ops = perString('impA', missingOp);
            const opLimit = take(owner.values, 'maxInputCurrentA', missingOp);
            if (missingOp.size > 0 || opLimit === undefined) results.push(makeResult('mpptOperatingCurrent', subjects, { status: 'notChecked', terminalId: input.terminalId, missing: missingOp }));
            else {
                const current = operatingCurrent(ops.map((r) => ({ np: r.np!, impA: r.value! })));
                results.push(
                    makeResult('mpptOperatingCurrent', subjects, {
                        status: judged(current <= opLimit),
                        terminalId: input.terminalId,
                        inputs: [value('strings', ops.reduce((n, r) => n + r.np!, 0)), value('impA', Math.max(...ops.map((r) => r.value!)), 'A')],
                        figures: [value('operatingCurrent', round(current), 'A')],
                        limits: [value('maxInputCurrentA', opLimit, 'A')],
                    }),
                );
            }
        }
        results.push(stringFuseCheck(graph, input));
    }
    return results;
}

/** The fuses on one string's own branch: from its output through series devices, up to its input or a combiner box. */
export function branchFuses(graph: ElectricalGraph, st: StringData): GraphSymbol[] {
    const reached = walk(graph, [terminalKey(st.symbol.id, 'dc')], {
        crosses: seriesCrosses,
        stops: (key) => isDcInput(graph, key) || terminalAt(graph, key)?.symbol.symbol === 'combiner-box',
    });
    return symbolsOf(graph, reached).filter((s) => s.symbol === 'fuse');
}

function stringFuseCheck(graph: ElectricalGraph, input: Input): ElectricalCheckResult {
    const subjects = [input.owner.id, ...input.strings.map((st) => st.symbol.id)];
    const missing = new Set<string>();
    const rows = input.strings.map((st) => {
        st.npMissing.forEach((m) => missing.add(m));
        return { st, isc: take(st.symbol.values, 'iscA', missing), ir: take(st.symbol.values, 'maxSeriesFuseA', missing) };
    });
    if (missing.size > 0) return makeResult('stringFuses', subjects, { status: 'notChecked', terminalId: input.terminalId, missing });
    const group = rows.map((r) => ({ np: r.st.np!, iscA: r.isc! }));
    const judgedRows = rows.map((r) => ({ ...r, reverse: reverseCurrent(group, r.isc!) }));
    const worst = judgedRows.reduce((a, b) => (b.reverse - b.ir! > a.reverse - a.ir! ? b : a));
    const inputs = [value('strings', group.reduce((n, g) => n + g.np, 0)), value('iscA', worst.isc!, 'A')];
    const figures = [value('reverseCurrent', round(worst.reverse), 'A')];
    const limits = [value('maxSeriesFuseA', worst.ir!, 'A')];
    const needing = judgedRows.filter((r) => r.reverse > r.ir!);
    if (needing.length === 0) return makeResult('stringFuses', subjects, { status: 'withinLimits', terminalId: input.terminalId, reason: 'notNeeded', inputs, figures, limits });
    const unfused = needing.filter((r) => branchFuses(graph, r.st).length === 0);
    if (unfused.length > 0) {
        return makeResult('stringFuses', [input.owner.id, ...unfused.map((r) => r.st.symbol.id)], { status: 'warning', terminalId: input.terminalId, reason: 'fusesNeeded', inputs, figures, limits });
    }
    const fuses = needing.flatMap((r) => branchFuses(graph, r.st).map((f) => ({ f, ir: r.ir! })));
    const fuseMissing = new Set<string>();
    const over = fuses.filter(({ f, ir }) => {
        const rating = take(f.values, 'ratedCurrentA', fuseMissing);
        return rating !== undefined && rating > ir;
    });
    const fuseSubjects = [input.owner.id, ...fuses.map(({ f }) => f.id)];
    if (over.length > 0) return makeResult('stringFuses', [input.owner.id, ...over.map(({ f }) => f.id)], { status: 'warning', terminalId: input.terminalId, reason: 'fuseRating', inputs, figures, limits });
    if (fuseMissing.size > 0) return makeResult('stringFuses', fuseSubjects, { status: 'notChecked', terminalId: input.terminalId, missing: fuseMissing });
    return makeResult('stringFuses', subjects, { status: 'withinLimits', terminalId: input.terminalId, reason: 'fused', inputs, figures, limits });
}

function dcAcRatioChecks(graph: ElectricalGraph, inputs: readonly Input[]): ElectricalCheckResult[] {
    const results: ElectricalCheckResult[] = [];
    for (const inverter of graph.symbols.values()) {
        if (!INVERTERS.has(inverter.symbol)) continue;
        const strings = new Map<string, StringData>();
        for (const input of inputs) if (input.owner.id === inverter.id) for (const st of input.strings) strings.set(st.symbol.id, st);
        if (strings.size === 0) continue;
        const list = [...strings.values()];
        const subjects = [inverter.id, ...list.map((st) => st.symbol.id)];
        const missing = new Set<string>();
        let arrayKw = 0;
        for (const st of list) {
            st.nsMissing.forEach((m) => missing.add(m));
            st.npMissing.forEach((m) => missing.add(m));
            const pmax = take(st.symbol.values, 'pmaxWp', missing);
            if (st.ns !== undefined && st.np !== undefined && pmax !== undefined) arrayKw += stringPowerKw(st.ns, st.np, pmax);
        }
        const rated = take(inverter.values, 'ratedAcPowerKw', missing);
        if (missing.size > 0 || rated === undefined || rated === 0) {
            if (rated === 0) missing.add('ratedAcPowerKw');
            results.push(makeResult('dcAcRatio', subjects, { status: 'notChecked', missing }));
            continue;
        }
        const ratio = dcAcRatio(arrayKw, rated);
        const inputsShown = [value('arrayPower', round(arrayKw, 3), 'kW'), value('ratedAcPowerKw', rated, 'kW')];
        const figures = [value('ratio', round(ratio))];
        const max = num(inverter.values.maxDcAcRatio);
        if (max === undefined) results.push(makeResult('dcAcRatio', subjects, { status: 'notChecked', inputs: inputsShown, figures, missing: ['maxDcAcRatio'] }));
        else results.push(makeResult('dcAcRatio', subjects, { status: judged(ratio <= max), inputs: inputsShown, figures, limits: [value('maxDcAcRatio', max)] }));
    }
    return results;
}

/** The series devices on an inverter's AC circuit, up to the first board, busbar or changeover. */
function acCircuit(graph: ElectricalGraph, inverter: GraphSymbol): GraphSymbol[] {
    const reached = walk(graph, [terminalKey(inverter.id, 'ac')], { crosses: seriesCrosses });
    return symbolsOf(graph, reached).filter((s) => s.id !== inverter.id && SERIES.has(s.symbol));
}

function acProtectionChecks(graph: ElectricalGraph): ElectricalCheckResult[] {
    const results: ElectricalCheckResult[] = [];
    for (const inverter of graph.symbols.values()) {
        if (!INVERTERS.has(inverter.symbol) || !graph.attached.has(terminalKey(inverter.id, 'ac'))) continue;
        const circuit = acCircuit(graph, inverter);
        // The breaker against the inverter's maximum AC current (Ib ≤ In).
        {
            const breakers = circuit.filter((s) => s.symbol === 'breaker' || s.symbol === 'rcbo');
            const missing = new Set<string>();
            const imax = take(inverter.values, 'maxAcCurrentA', missing);
            if (breakers.length === 0) missing.add('breaker');
            const ratings = breakers.map((b) => ({ b, rating: take(b.values, 'ratedCurrentA', missing) }));
            const subjects = [inverter.id, ...breakers.map((b) => b.id)];
            if (missing.size > 0 || imax === undefined) results.push(makeResult('breakerInverter', subjects, { status: 'notChecked', missing }));
            else {
                const smallest = Math.min(...ratings.map((r) => r.rating!));
                results.push(
                    makeResult('breakerInverter', subjects, {
                        status: judged(imax <= smallest),
                        inputs: [value('maxAcCurrentA', imax, 'A')],
                        figures: [value('maxAcCurrentA', imax, 'A')],
                        limits: [value('ratedCurrentA', smallest, 'A')],
                    }),
                );
            }
        }
        // The RCD type the inverter's manufacturer asks for.
        {
            const rcds = circuit.filter((s) => s.symbol === 'rcd' || s.symbol === 'rcbo');
            const required = str(inverter.values.requiredRcdType);
            const subjects = [inverter.id, ...rcds.map((r) => r.id)];
            if (required === undefined) {
                results.push(makeResult('rcdType', subjects, { status: 'notChecked', missing: ['requiredRcdType'] }));
                continue;
            }
            const inputs = [value('requiredRcdType', required)];
            if (required === 'none') {
                results.push(makeResult('rcdType', subjects, { status: 'withinLimits', reason: 'noneRequired', inputs }));
                continue;
            }
            if (rcds.length === 0) {
                results.push(makeResult('rcdType', [inverter.id], { status: 'warning', reason: 'rcdNotDrawn', inputs }));
                continue;
            }
            const types = rcds.map((r) => str(r.values.rcdType));
            if (types.some((t) => t === undefined)) {
                results.push(makeResult('rcdType', subjects, { status: 'notChecked', missing: ['rcdType'], inputs }));
                continue;
            }
            const ok = types.some((t) => rcdTypeSuffices(required as 'A' | 'B', t as 'AC' | 'A' | 'F' | 'B'));
            results.push(
                makeResult('rcdType', subjects, {
                    status: judged(ok),
                    inputs,
                    figures: [value('rcdType', [...new Set(types as string[])].sort().join(', '))],
                    limits: [value('requiredRcdType', required)],
                }),
            );
        }
    }
    return results;
}

function spdChecks(graph: ElectricalGraph, basis: DesignBasis): ElectricalCheckResult[] {
    const results: ElectricalCheckResult[] = [];
    for (const spd of graph.symbols.values()) {
        if (spd.symbol !== 'spd') continue;
        const line = spd.terminals.find((t) => t.id === 'line');
        const lineKey = terminalKey(spd.id, 'line');
        if (!line || line.system !== 'DC' || !graph.attached.has(lineKey)) continue;
        const reached = walk(graph, [lineKey], { crosses: dcCrosses });
        const strings = symbolsOf(graph, reached).filter((s) => GENERATORS.has(s.symbol) && reached.has(terminalKey(s.id, 'dc')));
        const missing = new Set<string>();
        if (strings.length === 0) missing.add('strings');
        const vocs = strings.map((s) => vocMaxOf(stringData(s), basis, missing));
        const ucpv = take(spd.values, 'maxContinuousVoltageV', missing);
        const subjects = [spd.id, ...strings.map((s) => s.id)];
        if (missing.size > 0 || ucpv === undefined || vocs.some((v) => v === null)) {
            results.push(makeResult('spdVoltage', subjects, { status: 'notChecked', missing }));
            continue;
        }
        const highest = Math.max(...vocs.map((v) => v!.vocMax));
        results.push(
            makeResult('spdVoltage', subjects, {
                status: judged(ucpv >= highest),
                inputs: [basisInput('minDesignTempC', num(basis.minDesignTempC)!)],
                figures: [value('vocMax', round(highest), 'V')],
                limits: [value('maxContinuousVoltageV', ucpv, 'V')],
            }),
        );
    }
    return results;
}

// ─── Voltage drop ─────────────────────────────────────────────────────────

/** A conductor's upstream side and what feeds it, or why it cannot be told. */
function upstreamOf(graph: ElectricalGraph, c: GraphConductor): { side: Set<TerminalKey> } | { reason: string } {
    if (!c.ends.start || !c.ends.end) return { reason: 'looseEnd' };
    const dc = c.system === 'DC';
    const crosses = dc ? dcCrosses : acCrosses;
    const a = walk(graph, [c.ends.start], { crosses, without: c.id });
    const b = walk(graph, [c.ends.end], { crosses, without: c.id });
    for (const key of a) if (b.has(key)) return { reason: 'loop' };
    const feeds = (side: Set<TerminalKey>) => {
        const symbols = symbolsOf(graph, side);
        if (dc) return symbols.some((s) => GENERATORS.has(s.symbol) && side.has(terminalKey(s.id, 'dc')));
        return symbols.some((s) => (INVERTERS.has(s.symbol) || s.symbol === 'generator') && side.has(terminalKey(s.id, 'ac')));
    };
    const sinks = (side: Set<TerminalKey>) => (dc ? [...side].some((k) => isDcInput(graph, k)) : symbolsOf(graph, side).some((s) => s.symbol === 'grid-connection' && side.has(terminalKey(s.id, 'supply'))));
    const optimised = (side: Set<TerminalKey>) => dc && symbolsOf(graph, side).some((s) => s.symbol === 'optimiser');
    if (optimised(a) || optimised(b)) return { reason: 'optimiser' };
    if (feeds(a) && !sinks(a) && sinks(b) && !feeds(b)) return { side: a };
    if (feeds(b) && !sinks(b) && sinks(a) && !feeds(a)) return { side: b };
    return { reason: 'sourceNotDrawn' };
}

function voltageDropChecks(graph: ElectricalGraph, basis: DesignBasis): ElectricalCheckResult[] {
    const results: ElectricalCheckResult[] = [];
    for (const c of graph.conductors.values()) {
        if (c.system !== 'DC' && c.system !== 'AC1' && c.system !== 'AC3') continue;
        const missing = new Set<string>();
        const length = take(c.values, 'lengthM', missing);
        const section = Number(c.values.crossSectionMm2);
        const sectionOk = typeof c.values.crossSectionMm2 === 'string' && (CONDUCTOR_CROSS_SECTIONS as readonly number[]).includes(section);
        if (!sectionOk) missing.add('crossSectionMm2');
        const material = c.values.material;
        const materialOk = typeof material === 'string' && Object.prototype.hasOwnProperty.call(RESISTIVITY, material);
        if (!materialOk) missing.add('material');
        const limitName: DesignBasisFieldName = c.system === 'DC' ? 'voltageDropLimitDcPct' : 'voltageDropLimitAcPct';
        const limit = basisValue(basis, limitName, missing);
        if (missing.size > 0) {
            results.push(makeResult('voltageDrop', [c.id], { status: 'notChecked', missing }));
            continue;
        }
        const up = upstreamOf(graph, c);
        if ('reason' in up) {
            results.push(makeResult('voltageDrop', [c.id], { status: 'notChecked', reason: up.reason }));
            continue;
        }
        const sources = symbolsOf(graph, up.side);
        let current = 0;
        let voltage: number | undefined;
        const sourceIds: string[] = [];
        if (c.system === 'DC') {
            for (const s of sources) {
                if (!GENERATORS.has(s.symbol) || !up.side.has(terminalKey(s.id, 'dc'))) continue;
                sourceIds.push(s.id);
                const st = stringData(s);
                st.nsMissing.forEach((m) => missing.add(m));
                st.npMissing.forEach((m) => missing.add(m));
                const imp = take(s.values, 'impA', missing);
                const vmp = take(s.values, 'vmpV', missing);
                if (st.np !== undefined && imp !== undefined) current += st.np * imp;
                if (st.ns !== undefined && vmp !== undefined) voltage = Math.min(voltage ?? Infinity, st.ns * vmp);
            }
        } else {
            voltage = NOMINAL_AC_VOLTAGE[c.system];
            for (const s of sources) {
                if (!up.side.has(terminalKey(s.id, 'ac'))) continue;
                if (INVERTERS.has(s.symbol)) {
                    sourceIds.push(s.id);
                    const i = take(s.values, 'maxAcCurrentA', missing);
                    if (i !== undefined) current += i;
                } else if (s.symbol === 'generator') {
                    sourceIds.push(s.id);
                    const kva = take(s.values, 'ratedPowerKva', missing);
                    if (kva !== undefined) current += currentFromKva(kva, c.system);
                }
            }
        }
        if (missing.size > 0 || voltage === undefined || voltage <= 0) {
            results.push(makeResult('voltageDrop', [c.id, ...sourceIds], { status: 'notChecked', missing }));
            continue;
        }
        const drop = voltageDropPct({ system: c.system, lengthM: length!, currentA: current, crossSectionMm2: section, material: material as ConductorMaterial, voltageV: voltage });
        results.push(
            makeResult('voltageDrop', [c.id, ...sourceIds], {
                status: judged(drop <= limit!),
                inputs: [
                    value('lengthM', length!, 'm'),
                    value('crossSectionMm2', section, 'mm2'),
                    value('material', material as string),
                    value('current', round(current), 'A'),
                    value('voltage', round(voltage), 'V'),
                ],
                figures: [value('voltageDrop', round(drop), 'pct')],
                limits: [basisInput(limitName, limit!)],
            }),
        );
    }
    return results;
}

// ─── Utility scale (4.6f) ─────────────────────────────────────────────────

/**
 * A combiner box's ratings (decision 400's "combiner boxes at scale"):
 *
 *   - its rated DC voltage against the highest Voc,max of the strings on its
 *     DC circuit: the strings its terminals reach through series devices and
 *     combiner boxes, itself included, as a DC SPD's line reaches them (every
 *     string in parallel on that circuit puts its open-circuit voltage
 *     across the box);
 *   - its rated current against the design current `1.25 × Σ Np × Isc` of
 *     the strings feeding it: those its inputs reach without crossing it, up
 *     to an MPPT input, as an MPPT input's short-circuit current is read.
 *
 * The formulas are 4.6c's (`stringVocMax`, `designShortCircuitCurrent`),
 * never restated. Strings behind an optimiser make it "Not checked" (4.6c's
 * rule 7).
 */
function combinerChecks(graph: ElectricalGraph, basis: DesignBasis): ElectricalCheckResult[] {
    const results: ElectricalCheckResult[] = [];
    for (const box of graph.symbols.values()) {
        if (box.symbol !== 'combiner-box') continue;
        const attached = box.terminals.map((t) => terminalKey(box.id, t.id)).filter((key) => graph.attached.has(key));
        if (attached.length === 0) continue;
        const stringsIn = (reached: Set<TerminalKey>) => symbolsOf(graph, reached).filter((s) => GENERATORS.has(s.symbol) && reached.has(terminalKey(s.id, 'dc')));
        const optimisedIn = (reached: Set<TerminalKey>) => symbolsOf(graph, reached).some((s) => s.symbol === 'optimiser');
        // Its rated DC voltage against the circuit's highest Voc,max.
        {
            const reached = walk(graph, attached, { crosses: dcCrosses });
            const strings = stringsIn(reached);
            const subjects = [box.id, ...strings.map((s) => s.id)];
            if (optimisedIn(reached)) results.push(makeResult('combinerVoltage', subjects, { status: 'notChecked', reason: 'optimiser' }));
            else {
                const missing = new Set<string>();
                if (strings.length === 0) missing.add('strings');
                const vocs = strings.map((s) => vocMaxOf(stringData(s), basis, missing));
                const rating = take(box.values, 'ratedDcVoltageV', missing);
                if (missing.size > 0 || rating === undefined || vocs.some((v) => v === null)) results.push(makeResult('combinerVoltage', subjects, { status: 'notChecked', missing }));
                else {
                    const highest = Math.max(...vocs.map((v) => v!.vocMax));
                    results.push(
                        makeResult('combinerVoltage', subjects, {
                            status: judged(highest <= rating),
                            inputs: [basisInput('minDesignTempC', num(basis.minDesignTempC)!)],
                            figures: [value('vocMax', round(highest), 'V')],
                            limits: [value('ratedDcVoltageV', rating, 'V')],
                        }),
                    );
                }
            }
        }
        // Its rated current against the design current of the strings feeding it.
        {
            const inputs = box.terminals.filter((t) => t.id.startsWith('in-')).map((t) => terminalKey(box.id, t.id)).filter((key) => graph.attached.has(key));
            const reached = walk(graph, inputs, { crosses: (s) => dcCrosses(s) && s.id !== box.id, stops: (key) => isDcInput(graph, key) });
            const strings = inputs.length === 0 ? [] : stringsIn(reached);
            const subjects = [box.id, ...strings.map((s) => s.id)];
            if (optimisedIn(reached)) results.push(makeResult('combinerCurrent', subjects, { status: 'notChecked', reason: 'optimiser' }));
            else {
                const missing = new Set<string>();
                if (strings.length === 0) missing.add('strings');
                const rows = strings.map((s) => {
                    const st = stringData(s);
                    st.npMissing.forEach((m) => missing.add(m));
                    return { np: st.np, iscA: take(s.values, 'iscA', missing) };
                });
                const rating = take(box.values, 'ratedCurrentA', missing);
                if (missing.size > 0 || rating === undefined) results.push(makeResult('combinerCurrent', subjects, { status: 'notChecked', missing }));
                else {
                    const design = designShortCircuitCurrent(rows.map((r) => ({ np: r.np!, iscA: r.iscA! })));
                    results.push(
                        makeResult('combinerCurrent', subjects, {
                            status: judged(design <= rating),
                            inputs: [value('strings', rows.reduce((n, r) => n + r.np!, 0)), value('iscA', Math.max(...rows.map((r) => r.iscA!)), 'A')],
                            figures: [value('designCurrent', round(design), 'A')],
                            limits: [value('ratedCurrentA', rating, 'A')],
                        }),
                    );
                }
            }
        }
    }
    return results;
}

/**
 * A medium-voltage conductor (4.6f): its voltage drop is "Not checked", by
 * name, so the drawing never reads as if it had been. The map's voltage drop
 * follows IEC 60364-5-52, an LV installation standard, and its current rule
 * reads LV sources at 230 or 400 V; neither applies past a transformer.
 */
function mediumVoltageConductorChecks(graph: ElectricalGraph): ElectricalCheckResult[] {
    return [...graph.conductors.values()].filter((c) => c.system === 'MV').map((c) => makeResult('voltageDrop', [c.id], { status: 'notChecked', reason: 'mediumVoltage' }));
}

// ─── The run ──────────────────────────────────────────────────────────────

/** Every check over a drawing and its design basis: the results in the panel's order, the subjects' names and the counts. */
export function runElectricalChecks(drawing: ElectricalDrawing, basis: DesignBasis = {}): ElectricalChecksReport {
    const graph = buildElectricalGraph(drawing);
    // 4.6h: on a multi-line drawing the terminal-level rules read its cores
    // (`graph`) and the core checks are added; the circuit-level rules (outputs
    // joined, a string's inputs) and the calculations read its single-line
    // reading (`cores.ts`), so they judge the same circuits with the same
    // formulas. On a single-line drawing the reading is the graph itself.
    const multiLine = drawing.lineStyle === 'multiLine';
    const reading = multiLine ? buildElectricalGraph(singleLineReading(graph, drawing, { oneConductorPerCircuit: true })) : graph;
    const inputs = inputsOf(reading);
    const results = [
        ...terminalConnectivity(graph),
        ...circuitConnectivity(reading, inputs),
        ...(multiLine ? coreChecks(graph) : []),
        ...stringChecks(reading, inputs, basis),
        ...inputCurrentChecks(reading, inputs),
        ...dcAcRatioChecks(reading, inputs),
        ...acProtectionChecks(reading),
        ...spdChecks(reading, basis),
        ...voltageDropChecks(reading, basis),
        ...combinerChecks(reading, basis),
        ...mediumVoltageConductorChecks(reading),
    ].sort(compareResults);
    const names: Record<string, CheckSubjectName> = {};
    for (const s of graph.symbols.values()) names[s.id] = { designation: str(s.values.designation) ?? '', symbol: s.symbol };
    for (const c of graph.conductors.values()) names[c.id] = { designation: str(c.values.designation) ?? '', symbol: 'conductor' };
    const counts: Record<CheckStatus, number> = { warning: 0, notChecked: 0, withinLimits: 0 };
    for (const r of results) counts[r.status] += 1;
    return { results, names, counts };
}

/** The shapes a warning is about, each once: where the canvas draws its markers. */
export function warnedShapes(results: readonly ElectricalCheckResult[]): Set<string> {
    return new Set(results.filter((r) => r.status === 'warning').flatMap((r) => r.subjects));
}
