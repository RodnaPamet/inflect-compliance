/**
 * The multi-line drawing's terminals (Islestone module A34a; Islestone's
 * `src/lib/electrical/multi-line.ts`, sub-phase 4.6h, same licensor; its owner
 * decision 404; the 4.6 map's "Terminals": "in a multi-line drawing, `polarity`
 * (+, −) or `conductor` (L1, L2, L3, N, PE)"; its ADR 0006 "Line style",
 * "Polarity", "Phase" and "Neutral"; its `docs/electrical.md`, "The multi-line
 * view").
 *
 * The spec's table is single-line: one terminal stands for a circuit's
 * conductors. A drawing whose line style is multi-line (`meta.lineStyle`)
 * draws each live terminal as its cores, made here from the table and never
 * declared in it, so both drawings read one table:
 *
 *   - DC: `+` and `−` (`<id>.plus`, `<id>.minus`);
 *   - single-phase AC: L and N (`<id>.l`, `<id>.n`);
 *   - three-phase AC: L1, L2, L3 and N (`<id>.l1` … `<id>.n`);
 *   - medium voltage: L1, L2 and L3 (an MV circuit carries no neutral);
 *   - protective earth and data stay one terminal (PE is one core already;
 *     data is not a power circuit).
 *
 * A core sits on its terminal's edge, its cores `CORE_PITCH` canvas units
 * apart in the order above (left to right along a top or bottom edge, top
 * to bottom along a side), or closer where a neighbouring terminal on the
 * same edge is nearer than its cores would span (a board's 62 three-phase
 * ways): each terminal's cores then share out the distance to its nearest
 * neighbour, so no two cores of a symbol meet. The cores stay on the
 * symbol's outline and the symbol keeps its size. A core of a required terminal is required, but
 * a three-phase circuit's neutral (a three-wire circuit has none). Inside a
 * symbol a core conducts only to the cores of the same name its terminal's
 * join group reaches: a fuse's `a.plus` to `b.plus`, a board's `in.l1` to
 * each way's `l1`.
 *
 * Client-safe and pure.
 */
import {
    canvasDocumentMetaSchema,
    ELECTRICAL_SYMBOLS,
    electricalSize,
    electricalTerminals,
    isElectricalSymbolId,
    LINE_STYLE_META_KEY,
    type ElectricalSymbolSpec,
    type ElectricalValues,
    type LineStyle,
    type Phase,
    type Polarity,
    type TerminalSpec,
    type TerminalSystem,
} from './spec';

/**
 * A document record's line style, read leniently: single-line for none or for
 * a `meta` the schema refuses. Here, not in the spec, so a page that reads the
 * spec's fields (Settings → Equipment library) does not carry it.
 */
export function lineStyleOf(meta: unknown): LineStyle {
    const parsed = canvasDocumentMetaSchema.safeParse(meta);
    return parsed.success && parsed.data[LINE_STYLE_META_KEY] === 'multiLine' ? 'multiLine' : 'singleLine';
}

/** A core's suffix on its terminal's id (`BOUND_TERMINAL_ID_PATTERN`). */
export const CORE_IDS = ['plus', 'minus', 'l', 'l1', 'l2', 'l3', 'n'] as const;
export type CoreId = (typeof CORE_IDS)[number];

/** The cores a live terminal of each system is drawn as on a multi-line drawing; earth and data stay one terminal. */
export const SYSTEM_CORES: Readonly<Record<TerminalSystem, readonly CoreId[]>> = {
    DC: ['plus', 'minus'],
    AC1: ['l', 'n'],
    AC3: ['l1', 'l2', 'l3', 'n'],
    MV: ['l1', 'l2', 'l3'],
    PE: [],
    DATA: [],
};

/** How a core is written on the drawing and in the checks (IEC 60445's designations). */
export const CORE_LABELS: Readonly<Record<CoreId, string>> = { plus: '+', minus: '−', l: 'L', l1: 'L1', l2: 'L2', l3: 'L3', n: 'N' };

/** Canvas units between neighbouring cores of one terminal. */
export const CORE_PITCH = 6;

const POLARITY: Partial<Record<CoreId, Polarity>> = { plus: 'plus', minus: 'minus' };
const PHASE: Partial<Record<CoreId, Phase>> = { l: 'L', l1: 'L1', l2: 'L2', l3: 'L3' };

/** A core's terminal id. */
export function coreTerminalId(parent: string, core: CoreId): string {
    return `${parent}.${core}`;
}

/** A terminal id's single-line terminal and core (`dc.plus` → `dc`, `plus`; `dc` → `dc`, none). */
export function splitCoreTerminalId(id: string): { parent: string; core: CoreId | null } {
    const at = id.lastIndexOf('.');
    if (at < 0) return { parent: id, core: null };
    const core = id.slice(at + 1);
    return (CORE_IDS as readonly string[]).includes(core) ? { parent: id.slice(0, at), core: core as CoreId } : { parent: id, core: null };
}

/** A terminal's core, from what it carries; `null` for a single-line terminal, earth or data. */
export function coreOf(terminal: Pick<TerminalSpec, 'polarity' | 'phase' | 'neutral'>): CoreId | null {
    if (terminal.polarity) return terminal.polarity;
    if (terminal.phase) return terminal.phase.toLowerCase() as CoreId;
    if (terminal.neutral) return 'n';
    return null;
}

/** A core's label on a terminal id (`dc.minus` → `dc −`); the id itself when it is no core. */
export function terminalLabel(id: string): string {
    const { parent, core } = splitCoreTerminalId(id);
    return core ? `${parent} ${CORE_LABELS[core]}` : id;
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/** Whether a core of a required terminal is required: every core but a three-phase circuit's neutral. */
function coreRequired(system: TerminalSystem, core: CoreId): boolean {
    return !(system === 'AC3' && core === 'n');
}

/** What a core carries, as the terminal's fields say it. */
function coreFields(core: CoreId): Pick<TerminalSpec, 'polarity' | 'phase' | 'neutral'> {
    const polarity = POLARITY[core];
    if (polarity) return { polarity };
    const phase = PHASE[core];
    if (phase) return { phase };
    return { neutral: true };
}

/** Canvas units from a terminal to its nearest neighbour on the same edge (`Infinity` with none). */
function nearestOnEdge(t: TerminalSpec, terminals: readonly TerminalSpec[], alongX: boolean, size: { w: number; h: number }): number {
    let nearest = Infinity;
    for (const o of terminals) {
        if (o === t) continue;
        const sameEdge = alongX ? o.y === t.y : o.x === t.x && !(o.y === 0 || o.y === 1);
        if (!sameEdge) continue;
        nearest = Math.min(nearest, alongX ? Math.abs(o.x - t.x) * size.w : Math.abs(o.y - t.y) * size.h);
    }
    return nearest;
}

/**
 * A symbol's single-line terminals drawn as their cores (module docblock),
 * in the terminals' order, each terminal's cores in `SYSTEM_CORES`' order.
 */
export function coreTerminals(terminals: readonly TerminalSpec[], size: { w: number; h: number }): TerminalSpec[] {
    const out: TerminalSpec[] = [];
    for (const t of terminals) {
        const cores = SYSTEM_CORES[t.system];
        if (cores.length === 0) {
            out.push(t);
            continue;
        }
        const alongX = t.y === 0 || t.y === 1;
        const pitch = Math.min(CORE_PITCH, nearestOnEdge(t, terminals, alongX, size) / cores.length);
        cores.forEach((core, k) => {
            const offset = (k - (cores.length - 1) / 2) * pitch;
            out.push({
                id: coreTerminalId(t.id, core),
                x: alongX ? clamp01(t.x + offset / size.w) : t.x,
                y: alongX ? t.y : clamp01(t.y + offset / size.h),
                system: t.system,
                role: t.role,
                ...(t.required && coreRequired(t.system, core) ? { required: true as const } : {}),
                ...coreFields(core),
                parent: t.id,
            });
        });
    }
    return out;
}

/** A symbol's terminals as its drawing's line style draws them (`[]` for an unknown symbol). */
export function symbolTerminals(props: { symbol: string } & ElectricalValues, lineStyle: LineStyle = 'singleLine'): TerminalSpec[] {
    const single = electricalTerminals(props);
    return lineStyle === 'multiLine' ? coreTerminals(single, electricalSize(props)) : single;
}

/**
 * A symbol's join groups as its drawing's line style reads them: the spec's
 * groups as they are on a single-line drawing; on a multi-line one each
 * group split by core, a core joining only the cores of the same name.
 */
export function symbolJoins(props: { symbol: string } & ElectricalValues, lineStyle: LineStyle = 'singleLine'): string[][] {
    if (!isElectricalSymbolId(props.symbol)) return [];
    const groups = (ELECTRICAL_SYMBOLS[props.symbol] as ElectricalSymbolSpec).joins?.(props) ?? [];
    if (lineStyle !== 'multiLine') return groups;
    const byParent = new Map<string, TerminalSpec[]>();
    for (const t of symbolTerminals(props, lineStyle)) {
        if (t.parent) byParent.set(t.parent, [...(byParent.get(t.parent) ?? []), t]);
    }
    const out: string[][] = [];
    for (const group of groups) {
        const byCore = new Map<string, string[]>();
        for (const id of group) {
            const cores = byParent.get(id);
            if (!cores) byCore.set('', [...(byCore.get('') ?? []), id]);
            else for (const core of cores) byCore.set(coreOf(core) ?? '', [...(byCore.get(coreOf(core) ?? '') ?? []), core.id]);
        }
        out.push(...byCore.values());
    }
    return out;
}
