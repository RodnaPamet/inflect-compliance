/**
 * `reach` — a bounded, witnessed join of typed ids across layers.
 *
 * One operation, stated as a contract so it can be compared across codebases
 * (`docs/reasoning/ROADMAP.md`, the library gate):
 *
 *   reach(sources, layers, cap) → { reached, witnesses, truncated }
 *
 *   - Each layer is a relation `from → to`, read for the CURRENT frontier only.
 *   - After each layer the result is thresholded on existence: a node is in the
 *     next frontier when at least one edge from the frontier lands on it. The
 *     count of such edges is kept as `support` (the sum of products of 0/1
 *     memberships), but only `support > 0` decides membership, so a frontier is
 *     a SET and a path count never grows between layers.
 *   - Every layer is read ONE PAST its cap. A read that returns more than `cap`
 *     edges is cut to `cap` and the whole result is `truncated`: a capped read
 *     cannot tell "N edges" from "the first N of more", so reach holds that as a
 *     fact rather than leaving a caller to infer it. A truncated result is a
 *     lower bound and must never be used to claim an ABSENCE.
 *   - An empty source population is refused with a named result
 *     (`EMPTY_POPULATION`), never answered as "nothing reached": zero is never
 *     complete.
 *   - Every reached node carries ONE witness: the source it came from and the
 *     edge ids, layer by layer. The witness is deterministic — edges are
 *     processed in (id, from, to) order and the first edge to reach a node wins
 *     — so two runs over the same data name the same path.
 *
 * Pure apart from the layer reads it is handed; it has no Prisma, no tenant and
 * no clock. Reading is the caller's job (and the caller's tenant context);
 * reach only decides what the reads mean.
 */

/** One edge of a layer. `id` names the row behind it (a link id, a mapping id). */
export interface ReachEdge {
    readonly id: string;
    readonly from: string;
    readonly to: string;
}

/**
 * What a layer read returns. A plain array, or an object whose `truncated`
 * reports a cut in a read the layer made internally (a layer whose edges are
 * derived from more than one read). Reach ORs that with its own cap check.
 */
export type ReachLayerReadResult =
    | readonly ReachEdge[]
    | { readonly edges: readonly ReachEdge[]; readonly truncated?: boolean };

/**
 * A layer: a name (reported when its read was cut) and a read that returns the
 * edges leaving the given frontier, at most `limit` of them, in a deterministic
 * order. Reach passes `limit = cap + 1`.
 */
export interface ReachLayer {
    readonly name: string;
    readonly read: (frontier: readonly string[], limit: number) => Promise<ReachLayerReadResult> | ReachLayerReadResult;
    /** Overrides the call's cap for this layer. */
    readonly cap?: number;
}

export interface ReachWitness {
    /** The source id the path starts from. */
    readonly source: string;
    /** One edge id per layer, in layer order. */
    readonly edges: readonly string[];
}

export interface ReachedNode {
    /** Distinct edges from the last frontier into this node (before the threshold). */
    readonly support: number;
    readonly witness: ReachWitness;
}

export type ReachResult =
    | {
          readonly status: 'EMPTY_POPULATION';
          readonly reason: 'NO_SOURCES';
          readonly reads: 0;
      }
    | {
          readonly status: 'REACHED';
          /** Final-layer nodes, keyed by id. May be empty: a non-empty population reached nothing. */
          readonly reached: ReadonlyMap<string, ReachedNode>;
          /** TRUE when any layer read was cut; `reached` is then a lower bound. */
          readonly truncated: boolean;
          /** Names of the layers whose read was cut, in layer order. */
          readonly truncatedLayers: readonly string[];
          /** Layer reads issued (a layer whose frontier is empty is not read). Counted, never timed. */
          readonly reads: number;
      };

function compareEdges(a: ReachEdge, b: ReachEdge): number {
    if (a.id !== b.id) return a.id < b.id ? -1 : 1;
    if (a.from !== b.from) return a.from < b.from ? -1 : 1;
    if (a.to !== b.to) return a.to < b.to ? -1 : 1;
    return 0;
}

function assertCap(cap: number, name: string): void {
    if (!Number.isInteger(cap) || cap < 1) {
        throw new RangeError(`reach: cap for layer "${name}" must be a positive integer, got ${cap}`);
    }
}

export async function reach(
    sources: readonly string[],
    layers: readonly ReachLayer[],
    cap: number,
): Promise<ReachResult> {
    const sourceSet = [...new Set(sources)].sort();
    if (sourceSet.length === 0) {
        return { status: 'EMPTY_POPULATION', reason: 'NO_SOURCES', reads: 0 };
    }

    let frontier = new Map<string, ReachedNode>(
        sourceSet.map((s) => [s, { support: 1, witness: { source: s, edges: [] } }]),
    );
    const truncatedLayers: string[] = [];
    let reads = 0;

    for (const layer of layers) {
        const layerCap = layer.cap ?? cap;
        assertCap(layerCap, layer.name);
        if (frontier.size === 0) break;

        const frontierIds = [...frontier.keys()];
        const raw = await layer.read(frontierIds, layerCap + 1);
        reads++;
        const edges = Array.isArray(raw) ? (raw as readonly ReachEdge[]) : (raw as { edges: readonly ReachEdge[] }).edges;
        const reportedCut = !Array.isArray(raw) && (raw as { truncated?: boolean }).truncated === true;

        // Deterministic order, duplicates (same id, from, to) dropped, and
        // edges that do not leave the frontier ignored: a layer that returns
        // more than it was asked for cannot widen the result.
        const ordered = [...edges].sort(compareEdges).filter((e, i, arr) => {
            if (!frontier.has(e.from)) return false;
            return i === 0 || compareEdges(arr[i - 1], e) !== 0;
        });
        const cut = ordered.length > layerCap;
        const kept = cut ? ordered.slice(0, layerCap) : ordered;
        if (cut || reportedCut) truncatedLayers.push(layer.name);

        const next = new Map<string, { support: number; witness: ReachWitness }>();
        for (const edge of kept) {
            const fromNode = frontier.get(edge.from)!;
            const existing = next.get(edge.to);
            if (existing) {
                existing.support++;
            } else {
                next.set(edge.to, {
                    support: 1,
                    witness: { source: fromNode.witness.source, edges: [...fromNode.witness.edges, edge.id] },
                });
            }
        }
        frontier = next;
    }

    return {
        status: 'REACHED',
        reached: frontier,
        truncated: truncatedLayers.length > 0,
        truncatedLayers,
        reads,
    };
}

/**
 * Wrap a layer read so the SAME edges answer every frontier that is a subset of
 * the first one read — one database read shared by two instants. A later
 * frontier that is not a subset reads again. The first read's cut, if any, is
 * reported on every answer it serves.
 */
export function memoisedLayerRead(
    read: (frontier: readonly string[], limit: number) => Promise<readonly ReachEdge[]>,
): ReachLayer['read'] & { readonly readsIssued: () => number } {
    let cached: { frontier: Set<string>; limit: number; edges: readonly ReachEdge[] } | null = null;
    let issued = 0;
    const fn = async (frontier: readonly string[], limit: number): Promise<ReachLayerReadResult> => {
        if (cached && cached.limit === limit && frontier.every((id) => cached!.frontier.has(id))) {
            const wanted = new Set(frontier);
            const firstWasCut = cached.edges.length >= limit;
            return { edges: cached.edges.filter((e) => wanted.has(e.from)), truncated: firstWasCut };
        }
        issued++;
        const edges = await read(frontier, limit);
        cached = { frontier: new Set(frontier), limit, edges };
        return edges;
    };
    return Object.assign(fn, { readsIssued: () => issued });
}
