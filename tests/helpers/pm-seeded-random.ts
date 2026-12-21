/**
 * Seeded random inputs for the PM module's property tests (Islestone module
 * A14). Islestone draws them with fast-check, which this repository does not
 * declare (it is only installed as a dependency of another package), so its
 * scheduling properties draw them here: every run is a fixed list of seeds, so
 * a failure is the same on every machine, and names the seed that repeats it.
 * There is no shrinking: re-run one case with `draw(seed)`.
 */

/** A deterministic pseudo-random sequence in [0, 1) (mulberry32). */
export function mulberry32(seed: number): () => number {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

/** What a property draws its input from. */
export interface Draw {
    /** A whole number, both ends included. */
    int(min: number, max: number): number;
    /** True with chance `p`. */
    chance(p: number): boolean;
    pick<T>(xs: readonly T[]): T;
    /** The same items in a random order. */
    shuffle<T>(xs: readonly T[]): T[];
    /** `min` to `max` different whole numbers of `[lo, hi]`, in the order drawn. */
    uniqueInts(lo: number, hi: number, min: number, max: number): number[];
}

export function draw(seed: number): Draw {
    const next = mulberry32(seed);
    const int = (min: number, max: number) => min + Math.floor(next() * (max - min + 1));
    return {
        int,
        chance: (p) => next() < p,
        pick: (xs) => xs[int(0, xs.length - 1)]!,
        shuffle: (xs) => {
            const out = [...xs];
            for (let i = out.length - 1; i > 0; i -= 1) {
                const j = int(0, i);
                [out[i], out[j]] = [out[j]!, out[i]!];
            }
            return out;
        },
        uniqueInts: (lo, hi, min, max) => {
            const want = Math.min(int(min, max), hi - lo + 1);
            const seen = new Set<number>();
            while (seen.size < want) seen.add(int(lo, hi));
            return [...seen];
        },
    };
}

/** A property over one drawn input: false (or a throw) fails; `'skip'` says the input does not meet its precondition. */
export type Property = (d: Draw) => boolean | void | 'skip';

/**
 * Hold a property over `runs` inputs. A skipped input is replaced by another
 * seed, at most nine more for each run asked, so a property that skips nearly
 * everything fails instead of passing on nothing.
 */
export function holds(runs: number, property: Property): void {
    let ran = 0;
    for (let seed = 1; ran < runs; seed += 1) {
        if (seed > runs * 10) throw new Error(`the property's precondition held for only ${ran} of ${seed - 1} inputs`);
        let answer: ReturnType<Property>;
        try {
            answer = property(draw(seed));
        } catch (cause) {
            throw new Error(`the property failed for seed ${seed}: ${cause instanceof Error ? cause.message : String(cause)}`, { cause });
        }
        if (answer === 'skip') continue;
        if (answer === false) throw new Error(`the property failed for seed ${seed}`);
        ran += 1;
    }
}
