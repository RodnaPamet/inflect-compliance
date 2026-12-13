/**
 * `reach` against an exhaustive oracle on small random graphs.
 *
 * The oracle enumerates every PATH from every source through every layer and
 * counts them (the sum of products, with no threshold between layers). `reach`
 * thresholds after each layer, so the two must agree on which final nodes are
 * reached (path count > 0), and `support` must equal the number of distinct
 * edges from the oracle's last frontier into each node.
 *
 * The cap properties are the ones that matter for a projection:
 *   - an uncut result is exactly the oracle (no false-complete result);
 *   - a cut result is a subset of the oracle and says `truncated`;
 *   - a cut is detected at exactly cap + 1 edges, not at cap.
 */
import { memoisedLayerRead, reach, type ReachEdge, type ReachLayer } from '@/app-layer/services/reach';

// Deterministic PRNG (mulberry32) so a failure names a reproducible seed.
function prng(seed: number): () => number {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

interface Graph {
    readonly sources: string[];
    readonly layers: ReachEdge[][];
}

function randomGraph(seed: number): Graph {
    const rnd = prng(seed);
    const layerCount = 1 + Math.floor(rnd() * 3); // 1..3 layers
    const sizes = Array.from({ length: layerCount + 1 }, () => 1 + Math.floor(rnd() * 5)); // 1..5 nodes per tier
    const node = (tier: number, i: number) => `t${tier}n${i}`;
    const layers: ReachEdge[][] = [];
    for (let l = 0; l < layerCount; l++) {
        const edges: ReachEdge[] = [];
        let k = 0;
        for (let i = 0; i < sizes[l]; i++) {
            for (let j = 0; j < sizes[l + 1]; j++) {
                if (rnd() < 0.35) edges.push({ id: `e${l}_${String(k++).padStart(3, '0')}`, from: node(l, i), to: node(l + 1, j) });
                // Occasionally a second, parallel edge between the same pair.
                if (rnd() < 0.05) edges.push({ id: `e${l}_${String(k++).padStart(3, '0')}`, from: node(l, i), to: node(l + 1, j) });
            }
        }
        layers.push(edges);
    }
    const sources = Array.from({ length: sizes[0] }, (_, i) => node(0, i)).filter(() => rnd() < 0.7);
    return { sources, layers };
}

function shuffled<T>(xs: readonly T[], rnd: () => number): T[] {
    const out = [...xs];
    for (let i = out.length - 1; i > 0; i--) {
        const j = Math.floor(rnd() * (i + 1));
        [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
}

/** Layers that read from an in-memory edge list, honouring frontier and limit, in id order. */
function memoryLayers(graph: Graph, opts: { shuffle?: () => number } = {}): { layers: ReachLayer[]; calls: number[] } {
    const calls: number[] = [];
    const layers = graph.layers.map((edges, l): ReachLayer => ({
        name: `L${l}`,
        read: (frontier, limit) => {
            calls.push(l);
            const wanted = new Set(frontier);
            const sorted = edges.filter((e) => wanted.has(e.from)).sort((a, b) => (a.id < b.id ? -1 : 1));
            const out = sorted.slice(0, limit);
            return opts.shuffle ? shuffled(out, opts.shuffle) : out;
        },
    }));
    return { layers, calls };
}

/** Exhaustive oracle: path counts per final node, and the per-layer frontier edge counts. */
function oracle(graph: Graph) {
    let paths = new Map<string, number>(graph.sources.map((s) => [s, 1]));
    let support = new Map<string, number>();
    const frontierEdgeCounts: number[] = [];
    for (const edges of graph.layers) {
        const next = new Map<string, number>();
        const nextSupport = new Map<string, number>();
        let count = 0;
        for (const e of edges) {
            const p = paths.get(e.from) ?? 0;
            if (p === 0) continue;
            count++;
            next.set(e.to, (next.get(e.to) ?? 0) + p);
            nextSupport.set(e.to, (nextSupport.get(e.to) ?? 0) + 1);
        }
        frontierEdgeCounts.push(count);
        paths = next;
        support = nextSupport;
        if (paths.size === 0) break;
    }
    return { paths, support, frontierEdgeCounts };
}

function edgeIndex(graph: Graph): Map<string, ReachEdge> {
    return new Map(graph.layers.flat().map((e) => [e.id, e]));
}

describe('reach', () => {
    it('refuses an empty population with a named result and reads nothing', async () => {
        let reads = 0;
        const result = await reach([], [{ name: 'L0', read: () => { reads++; return []; } }], 10);
        expect(result).toEqual({ status: 'EMPTY_POPULATION', reason: 'NO_SOURCES', reads: 0 });
        expect(reads).toBe(0);
    });

    it('reaches nothing from a non-empty population — a different answer from refusal', async () => {
        const result = await reach(['a'], [{ name: 'L0', read: () => [] }], 10);
        expect(result.status).toBe('REACHED');
        if (result.status !== 'REACHED') return;
        expect(result.reached.size).toBe(0);
        expect(result.truncated).toBe(false);
    });

    it('detects a cut at cap + 1 edges, not at cap', async () => {
        const edges: ReachEdge[] = [
            { id: 'e1', from: 'a', to: 'x' },
            { id: 'e2', from: 'a', to: 'y' },
            { id: 'e3', from: 'a', to: 'z' },
        ];
        const layer = (): ReachLayer => ({ name: 'L0', read: (_f, limit) => edges.slice(0, limit) });
        const atCap = await reach(['a'], [layer()], 3);
        const pastCap = await reach(['a'], [layer()], 2);
        expect(atCap.status === 'REACHED' && atCap.truncated).toBe(false);
        expect(pastCap.status === 'REACHED' && pastCap.truncated).toBe(true);
        expect(pastCap.status === 'REACHED' && pastCap.truncatedLayers).toEqual(['L0']);
        // The cut keeps the first `cap` edges in id order.
        expect(pastCap.status === 'REACHED' && [...pastCap.reached.keys()].sort()).toEqual(['x', 'y']);
    });

    it('honours a cut a layer reports from its own internal read', async () => {
        const result = await reach(['a'], [{ name: 'L0', read: () => ({ edges: [{ id: 'e', from: 'a', to: 'b' }], truncated: true }) }], 10);
        expect(result.status === 'REACHED' && result.truncated).toBe(true);
    });

    it('ignores edges that do not leave the frontier', async () => {
        const result = await reach(['a'], [{ name: 'L0', read: () => [{ id: 'e1', from: 'a', to: 'x' }, { id: 'e2', from: 'b', to: 'y' }] }], 10);
        expect(result.status === 'REACHED' && [...result.reached.keys()]).toEqual(['x']);
    });

    it('agrees with the exhaustive oracle on 3,000 random graphs', async () => {
        let compared = 0;
        let cutCases = 0;
        let falseComplete = 0;
        for (let seed = 1; seed <= 3000; seed++) {
            const graph = randomGraph(seed);
            const truth = oracle(graph);
            const index = edgeIndex(graph);
            const cap = 1 + (seed % 6); // 1..6, so a good share of graphs is cut
            const rnd = prng(seed * 7919);
            const { layers } = memoryLayers(graph, { shuffle: rnd });
            const result = await reach(graph.sources, layers, cap);

            if (graph.sources.length === 0) {
                expect(result.status).toBe('EMPTY_POPULATION');
                continue;
            }
            expect(result.status).toBe('REACHED');
            if (result.status !== 'REACHED') continue;
            compared++;

            const reached = new Set(result.reached.keys());
            const exact = new Set([...truth.paths.entries()].filter(([, p]) => p > 0).map(([n]) => n));
            const oracleWouldCut = truth.frontierEdgeCounts.some((c) => c > cap);

            // Subset, always.
            for (const n of reached) expect(exact.has(n)).toBe(true);

            if (!result.truncated) {
                // Uncut ⇒ exact, with exact support counts.
                if ([...exact].some((n) => !reached.has(n)) || reached.size !== exact.size) falseComplete++;
                expect([...reached].sort()).toEqual([...exact].sort());
                for (const [n, node] of result.reached) expect(node.support).toBe(truth.support.get(n));
            } else {
                cutCases++;
            }
            // When no layer of the true frontier exceeds the cap, nothing is cut.
            if (!oracleWouldCut) expect(result.truncated).toBe(false);

            // Every witness is a real chain from a real source.
            for (const [n, node] of result.reached) {
                expect(graph.sources).toContain(node.witness.source);
                expect(node.witness.edges).toHaveLength(graph.layers.length);
                let at = node.witness.source;
                for (const id of node.witness.edges) {
                    const e = index.get(id)!;
                    expect(e.from).toBe(at);
                    at = e.to;
                }
                expect(at).toBe(n);
            }
        }
        expect(falseComplete).toBe(0);
        // The oracle run must actually exercise both branches.
        expect(compared).toBeGreaterThan(2000);
        expect(cutCases).toBeGreaterThan(100);
        console.log(`[reach-oracle] graphs compared ${compared}, cut ${cutCases}, false-complete ${falseComplete}`);
    });

    it('names the same witness whatever order a layer returns its edges in', async () => {
        for (let seed = 1; seed <= 300; seed++) {
            const graph = randomGraph(seed);
            if (graph.sources.length === 0) continue;
            const a = await reach(graph.sources, memoryLayers(graph).layers, 1000);
            const b = await reach(graph.sources, memoryLayers(graph, { shuffle: prng(seed) }).layers, 1000);
            if (a.status !== 'REACHED' || b.status !== 'REACHED') throw new Error('unexpected');
            expect([...b.reached.entries()].sort()).toEqual([...a.reached.entries()].sort());
        }
    });

    it('does not read a layer whose frontier is empty', async () => {
        const graph: Graph = { sources: ['a'], layers: [[], [{ id: 'x', from: 'b', to: 'c' }]] };
        const { layers, calls } = memoryLayers(graph);
        const result = await reach(graph.sources, layers, 10);
        expect(calls).toEqual([0]);
        expect(result.status === 'REACHED' && result.reads).toBe(1);
    });

    it('rejects a cap that is not a positive integer', async () => {
        await expect(reach(['a'], [{ name: 'L0', read: () => [] }], 0)).rejects.toThrow(RangeError);
    });

    describe('memoisedLayerRead', () => {
        const edges: ReachEdge[] = [
            { id: 'e1', from: 'a', to: 'x' },
            { id: 'e2', from: 'b', to: 'x' },
            { id: 'e3', from: 'b', to: 'y' },
        ];

        it('serves a subset frontier from the first read, issuing one read in all', async () => {
            const read = memoisedLayerRead(async (frontier, limit) =>
                edges.filter((e) => frontier.includes(e.from)).slice(0, limit),
            );
            const layer: ReachLayer = { name: 'L0', read };
            const all = await reach(['a', 'b'], [layer], 10);
            const some = await reach(['b'], [layer], 10);
            expect(read.readsIssued()).toBe(1);
            expect(all.status === 'REACHED' && [...all.reached.keys()].sort()).toEqual(['x', 'y']);
            expect(some.status === 'REACHED' && some.reached.get('x')!.support).toBe(1);
        });

        it('reports the first read\'s cut on every answer it serves', async () => {
            const read = memoisedLayerRead(async (frontier, limit) =>
                edges.filter((e) => frontier.includes(e.from)).slice(0, limit),
            );
            const layer: ReachLayer = { name: 'L0', read };
            const first = await reach(['a', 'b'], [layer], 2); // 3 edges, cap 2: cut
            const subset = await reach(['a'], [layer], 2); // 1 edge, but from a cut read
            expect(first.status === 'REACHED' && first.truncated).toBe(true);
            expect(subset.status === 'REACHED' && subset.truncated).toBe(true);
        });

        it('reads again for a frontier outside the first', async () => {
            const read = memoisedLayerRead(async (frontier, limit) =>
                edges.filter((e) => frontier.includes(e.from)).slice(0, limit),
            );
            const layer: ReachLayer = { name: 'L0', read };
            await reach(['a'], [layer], 10);
            await reach(['b'], [layer], 10);
            expect(read.readsIssued()).toBe(2);
        });
    });
});
