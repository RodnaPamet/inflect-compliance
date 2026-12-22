/**
 * Does a text scanner's cost stay in proportion to its input?
 *
 * A backtracking pattern can be quadratic (or worse) and look correct in every
 * other test, so the inputs are built from the patterns a scanner actually
 * RUNS, observed while it runs. A pattern added later is measured without
 * anybody listing it here.
 *
 *   `patternsRunBy(scan)`      every `RegExp` the scan executes;
 *   `adversarialInputs(...)`   for each unbounded loop in them, the texts that
 *                              make a backtracking matcher repeat its work;
 *   `firstSlowInput(...)`      the first text that passes the budget, or null.
 *
 * The budget is absolute and deliberately far from both sides: at
 * `SCAN_COST_SIZE` a linear scan takes milliseconds and a quadratic one takes
 * tens of seconds, so a loaded machine cannot turn one into the other. A scan
 * that passes the budget is interrupted, so a failure is reported rather than
 * waited for.
 */
import vm from 'node:vm';

export const SCAN_COST_SIZE = 200_000;
export const SCAN_COST_BUDGET_MS = 5_000;

/** Shapes worth trying whatever the pattern says. */
const COMMON_UNITS = [
    'a', 'A', '0', ' ', '\n', '\t', ' \n', '\\', '\\n', '[', ']', '![', '<', '<|', '>', '(', '"', '-', '_', '.', '/', '=',
    'a-', 'a.', 'a ', 'ignore ', 'data:', 'http://', '![](http://', 'QUJD', '0x41', '0x41,', '\\x41',
];

/** Characters tried in a loop, beside the pattern's own literal characters. */
const COMMON_CHARS = ['a', 'A', '1', ' ', '\n', '-', '.'];

interface Loop {
    /** A shortest text that brings the matcher to the loop. */
    readonly prefix: string;
    /** Texts one turn of the loop can take. */
    readonly turns: readonly string[];
}

interface Walked {
    readonly shortest: string;
    readonly loops: readonly Loop[];
}

/** A loop of at most this many turns is a constant, not a growth. */
const BOUNDED_TURNS = 64;

/**
 * Read a pattern's source far enough to know its loops and what precedes them.
 * It is a reader for test inputs, not a regular-expression engine: a construct
 * it reads loosely only yields a less pointed input.
 */
function walkPattern(re: RegExp): Walked {
    const src = re.source;
    const literals = [...new Set(src.replace(/\\[bBdDsSwWpP]|\\u\{?[0-9a-fA-F]+\}?/g, '').replace(/[a-zA-Z]{2,}/g, '').split(''))];
    const candidates = [...new Set([...COMMON_CHARS, ...literals])];
    const matchesOf = (atom: string): string[] => {
        const one = new RegExp(`^(?:${atom})$`, re.flags.replace(/[gy]/g, ''));
        return candidates.filter((c) => one.test(c));
    };
    let i = 0;

    const atomAt = (before: string): Walked & { turns: string[] } => {
        const loops: Loop[] = [];
        if (src[i] === '(') {
            const behind = /^\(\?<[=!]/.test(src.slice(i, i + 4));
            const look = behind || /^\(\?[=!]/.test(src.slice(i, i + 3));
            i += (/^\((?:\?(?:[:=!]|<[=!]|<[^>]*>))?/.exec(src.slice(i)) as RegExpExecArray)[0].length;
            const inner = alternatives(behind ? '' : before);
            i += 1;
            return { shortest: look ? '' : inner.shortest, loops: inner.loops, turns: inner.options };
        }
        const token = (/^(?:\[(?:\\.|[^\]\\])*\]|\\(?:[pP]\{[^}]*\}|u\{[^}]*\}|u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|.)|[\s\S])/u.exec(
            src.slice(i),
        ) as RegExpExecArray)[0];
        i += token.length;
        if (/^(?:\^|\$|\\b|\\B)$/.test(token)) return { shortest: '', loops, turns: [] };
        const literal = token.length === 1 && token !== '.' ? token : /^\\[^a-zA-Z0-9]$/.test(token) ? token[1] : null;
        const turns = literal === null ? matchesOf(token) : [literal];
        return { shortest: turns[0] ?? '', loops, turns };
    };

    const sequence = (before: string): Walked => {
        let shortest = '';
        const loops: Loop[] = [];
        while (i < src.length && src[i] !== '|' && src[i] !== ')') {
            const atom = atomAt(before + shortest);
            const q = /^(?:[*+?]|\{(\d+)(?:(,)(\d*))?\})\??/.exec(src.slice(i));
            let min = 1;
            let max = 1;
            if (q) {
                i += q[0].length;
                const c = q[0][0];
                min = c === '*' || c === '?' ? 0 : c === '+' ? 1 : Number(q[1]);
                max = c === '?' ? 1 : c === '*' || c === '+' ? Infinity : q[2] ? (q[3] ? Number(q[3]) : Infinity) : min;
            }
            loops.push(...atom.loops);
            if (max > BOUNDED_TURNS && atom.turns.length > 0) {
                loops.push({ prefix: before + shortest, turns: atom.turns });
                // A loop inside the group, reached on its second turn.
                loops.push(...atom.loops.map((l) => ({ ...l, prefix: before + shortest + atom.shortest })));
            }
            shortest += atom.shortest.repeat(min);
        }
        return { shortest, loops };
    };

    const alternatives = (before: string): Walked & { options: string[] } => {
        const all = [sequence(before)];
        while (src[i] === '|') {
            i += 1;
            all.push(sequence(before));
        }
        const options = [...new Set(all.map((a) => a.shortest))].filter((s) => s !== '');
        const shortest = all.some((a) => a.shortest === '') ? '' : options.reduce((a, b) => (b.length < a.length ? b : a));
        return { shortest, loops: all.flatMap((a) => a.loops), options };
    };

    return alternatives('');
}

/** Whether a pattern has a loop without a bound. One without has nothing that can grow. */
export function hasUnboundedLoop(re: RegExp): boolean {
    return walkPattern(re).loops.length > 0;
}

/**
 * Every pattern `scan` executes. It is run again on each pattern's own shortest
 * match until nothing new appears, so a check behind a first match is seen too.
 */
export function patternsRunBy(scan: (text: string) => unknown, primers: readonly string[] = ['a']): RegExp[] {
    const seen = new Map<string, RegExp>();
    const queue = [...primers];
    const exec = RegExp.prototype.exec;
    while (queue.length > 0) {
        const text = queue.pop() as string;
        const met: RegExp[] = [];
        RegExp.prototype.exec = function observed(this: RegExp, input: string) {
            met.push(this);
            return exec.call(this, input);
        };
        try {
            scan(text);
        } finally {
            RegExp.prototype.exec = exec;
        }
        for (const re of met) {
            const key = String(re);
            if (seen.has(key)) continue;
            seen.set(key, re);
            queue.push(walkPattern(re).shortest);
        }
    }
    return [...seen.values()];
}

const fill = (unit: string, size: number) => unit.repeat(Math.ceil(size / unit.length)).slice(0, size);

/** Named texts of about `size` characters: one per way a loop can be made to repeat its work. */
export function adversarialInputs(patterns: readonly RegExp[], size: number): Map<string, () => string> {
    const out = new Map<string, () => string>();
    const add = (head: string, unit: string) => {
        if (unit === '') return;
        for (const tail of ['', '\u0001']) {
            out.set(JSON.stringify([head, unit, tail]), () => head + fill(unit, size) + tail);
        }
    };
    for (const unit of COMMON_UNITS) add('', unit);
    for (const re of patterns) {
        const { shortest, loops } = walkPattern(re);
        add('', shortest);
        for (const { prefix, turns } of loops) {
            add('', prefix);
            for (const turn of turns) {
                add(prefix, turn);
                add('', prefix + turn);
                add('', turn + prefix);
            }
        }
    }
    return out;
}

/** The first input `scan` cannot finish within `budgetMs`, as a printable name, or null. */
export function firstSlowInput(
    scan: (text: string) => unknown,
    inputs: ReadonlyMap<string, () => string>,
    budgetMs: number = SCAN_COST_BUDGET_MS,
): string | null {
    let text = '';
    const context = vm.createContext({ run: () => void scan(text) });
    const script = new vm.Script('run()');
    for (const [name, make] of inputs) {
        text = make();
        try {
            script.runInContext(context, { timeout: budgetMs });
        } catch (err) {
            if ((err as NodeJS.ErrnoException).code === 'ERR_SCRIPT_EXECUTION_TIMEOUT') return name;
            throw err;
        }
    }
    return null;
}
