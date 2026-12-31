/**
 * THE DRAW OF A TEST COUNT, WRITTEN PLAINLY (Infleqt Audit 7b): the reference its
 * SQL is held to, by value in both versions of the method and at random. Lines and
 * units are walked one by one, in whole millionths. It shares nothing with the product
 * but the way an amount is read.
 */
import { createHash } from 'crypto';
import { fromMillionths, toMillionths } from '@/lib/audit-datasets/kinds';

export interface ListLine {
    itemCode: string;
    warehouse?: string | null;
    quantity: string;
    unitCost?: string | null;
    unit?: string | null;
}
interface Unit {
    code: string;
    place: string;
    line: number;
    quantity: bigint;
    value: bigint;
    whole: boolean;
    units: Set<string>;
}

const ZERO = BigInt(0);
const CENT = BigInt(10_000);
const MILLION = BigInt(1_000_000);
/** Half away from zero, as the database rounds. */
const times = (a: string, b: string) => {
    const product = toMillionths(a) * toMillionths(b);
    const half = MILLION / BigInt(2);
    return product < ZERO ? -((-product + half) / MILLION) : (product + half) / MILLION;
};

function unitsOf(lines: readonly ListLine[], byPlace: boolean, places: readonly string[]): Unit[] {
    const units = new Map<string, Unit>();
    lines.forEach((line, i) => {
        const place = byPlace ? (line.warehouse ?? '') : '';
        if (places.length > 0 && !places.includes(place)) return;
        const key = JSON.stringify([line.itemCode, place]);
        const unit = units.get(key) ?? { code: line.itemCode, place, line: i + 2, quantity: ZERO, value: ZERO, whole: true, units: new Set<string>() };
        unit.quantity += toMillionths(line.quantity);
        if (line.unitCost == null) unit.whole = false;
        else unit.value += times(line.quantity, line.unitCost);
        if (line.unit) unit.units.add(line.unit.toLowerCase().replace(/[. ]/g, ''));
        units.set(key, unit);
    });
    return [...units.values()];
}
const whyNot = (unit: Unit, byValue: boolean) =>
    unit.units.size > 1 ? 'SEVERAL_UNITS' : unit.quantity <= ZERO ? 'QUANTITY_NOT_POSITIVE' : !byValue ? null : !unit.whole ? 'NO_VALUE' : unit.value <= ZERO ? 'VALUE_NOT_POSITIVE' : null;
const nameOf = (unit: Unit) => (unit.place ? `${unit.code}@${unit.place}` : unit.code);
const total = (units: readonly Unit[]) => units.reduce((sum, { value }) => sum + value, ZERO);
const countBy = (units: readonly Unit[], byValue: boolean) => {
    const counts: Record<string, number> = {};
    for (const unit of units) {
        const why = whyNot(unit, byValue);
        if (why) counts[why] = (counts[why] ?? 0) + 1;
    }
    return counts;
};

type Size = { interval: string } | { asked: number };
type From = { byPlace: boolean; places: readonly string[] };

/** What is taken for certain, and the units and the last interval of the rest. `size`: an interval in cents, or how many. */
function setApart(lines: readonly ListLine[], from: From, size: Size) {
    const all = unitsOf(lines, from.byPlace, from.places);
    let rest = all.filter((unit) => whyNot(unit, true) === null).sort((a, b) => a.line - b.line);
    const population = total(rest);
    const certain: Unit[] = [];
    const rounds: Array<{ interval: string; taken: number }> = [];
    let left = 'asked' in size ? size.asked : null;
    let interval = 'interval' in size ? toMillionths(size.interval) : ZERO;
    for (;;) {
        if (left !== null) {
            interval = (total(rest) / BigInt(left) / CENT) * CENT;
            if (interval < CENT) interval = CENT;
        }
        const taken = rest.filter(({ value }) => value >= interval);
        rounds.push({ interval: fromMillionths(interval), taken: taken.length });
        certain.push(...taken);
        rest = rest.filter(({ value }) => value < interval);
        if (left === null) break;
        left -= taken.length;
        if (taken.length === 0 || left <= 0 || rest.length === 0) break;
    }
    const draws = rest.length > 0 && (left === null || left > 0);
    return { rest: draws ? rest : [], interval, said: { population: fromMillionths(population), rounds, certain: certain.map(nameOf).sort(), leftOut: countBy(all, true) } };
}

/** By value, version 1: one start for the whole list, `random` cents and one, of the last interval. */
export function drawByValuePlainly(lines: readonly ListLine[], from: From, size: Size, random: bigint) {
    const { rest, interval, said } = setApart(lines, from, size);
    const drawn: Array<[name: string, hitAt: string, secondHitAt: null, runningTo: string]> = [];
    const start = ((random % (interval / CENT)) + BigInt(1)) * CENT;
    let [hit, running] = [start, ZERO];
    for (const unit of rest) {
        running += unit.value;
        if (hit > running) continue;
        drawn.push([nameOf(unit), fromMillionths(hit), null, fromMillionths(running)]);
        hit += interval;
    }
    return { ...said, startAt: rest.length > 0 ? fromMillionths(start) : null, drawn };
}

/** Where the hit of a step lies in it, in cents from 1 to `cents`: the count's seed and the number of the step, in SHA-256, as one whole number. */
export const centsIntoStep = (seed: string, step: number, cents: bigint) => (BigInt(`0x${createHash('sha256').update(`${seed}\n${step}`, 'utf8').digest('hex')}`) % cents) + BigInt(1);

/** By value, version 2: step by step, each with its own hit, and each hit looked up in the list from its beginning. */
export function drawInStepsPlainly(lines: readonly ListLine[], from: From, size: Size, seed: string) {
    const { rest, interval, said } = setApart(lines, from, size);
    const end = total(rest);
    const hits: bigint[] = [];
    for (let step = 0; BigInt(step) * interval < end; step++) hits.push(BigInt(step) * interval + centsIntoStep(seed, step, interval / CENT) * CENT);
    const drawn = new Map<Unit, { hits: bigint[]; runningTo: bigint }>();
    for (const hit of hits) {
        let running = ZERO;
        const unit = rest.find(({ value }) => (running += value) >= hit);
        if (unit) drawn.set(unit, { hits: [...(drawn.get(unit)?.hits ?? []), hit], runningTo: running });
    }
    return {
        ...said,
        startAt: hits.length > 0 ? fromMillionths(hits[0]!) : null,
        drawn: [...drawn].map(([unit, { hits: [first, second, ...more], runningTo }]): [string, string, string | null, string] => {
            if (more.length > 0) throw new Error('three hits on one unit');
            return [nameOf(unit), fromMillionths(first!), second === undefined ? null : fromMillionths(second), fromMillionths(runningTo)];
        }),
        /** Every step has one, also a hit that lies past the end of the list and draws nothing. */
        hits: hits.map(fromMillionths),
        pastTheEnd: hits.filter((hit) => hit > end).length,
    };
}

export function drawAtRandomPlainly(lines: readonly ListLine[], from: { byPlace: boolean; places: readonly string[] }, asked: number, seed: string) {
    const all = unitsOf(lines, from.byPlace, from.places);
    const hash = (unit: Unit) => createHash('sha256').update(`${seed}\n${unit.code}\n${unit.place}`, 'utf8').digest('hex');
    const drawn = all.filter((unit) => whyNot(unit, false) === null).sort((a, b) => (hash(a) < hash(b) ? -1 : 1)).slice(0, asked);
    return { drawn: drawn.map(nameOf), leftOut: countBy(all, false) };
}
