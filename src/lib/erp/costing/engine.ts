/**
 * What stock is worth, as pure arithmetic (Inflect Business P26.1).
 *
 * A POOL is one item in one warehouse of one company's books: a quantity in
 * millionths and a value in euro cents. Everything here takes a pool and says
 * what an event does to it, or that the pool cannot take it; nothing reads a
 * clock or a database. Values are rounded half up, once per event, and the
 * last unit out always takes what is left, so an empty pool is worth nothing.
 *
 * Under FIFO a pool is also made of LAYERS, oldest first, each valued the same
 * way. The pool's figures are always the sum of its layers.
 */
import type { ErpCostMethod } from './contract';

const ZERO = BigInt(0);

export interface CostLayer {
    id: string;
    layerNo: number;
    purchaseOrderLineId: string | null;
    /** The day its goods were acquired (`YYYY-MM-DD`), kept through a transfer. */
    acquiredDay: string;
    quantity: bigint;
    valueMinor: number;
}

export interface CostPool {
    method: ErpCostMethod;
    quantity: bigint;
    valueMinor: number;
    /** What was written down on the goods still here, included in the value as a reduction. */
    writtenDownMinor: number;
    /** Under FIFO only, oldest first. A layer that is used up may still be listed, at zero. */
    layers: CostLayer[];
    /** The number of the newest layer ever made. */
    layerCount: number;
}

export interface LayerMove {
    layerId: string;
    quantityDelta: bigint;
    valueDeltaMinor: number;
}

/** What an event does to a pool. New layers are listed in `created`, and filled by `moves`. */
export interface PoolChange {
    quantityDelta: bigint;
    valueDeltaMinor: number;
    writtenDownDelta: number;
    created: Omit<CostLayer, 'quantity' | 'valueMinor'>[];
    moves: LayerMove[];
}

/** `amount x part / whole`, rounded half away from zero; exact in between. */
export function proportion(amount: number, part: bigint, whole: bigint): number {
    if (whole <= ZERO) throw new Error('A share is of something.');
    const product = BigInt(amount) * part;
    const magnitude = product < ZERO ? -product : product;
    const rounded = Number((magnitude * BigInt(2) + whole) / (whole * BigInt(2)));
    return product < ZERO ? -rounded || 0 : rounded;
}

/**
 * The slice of a total that belongs to units `from` to `to`, so that slices
 * taken one after another always add up to the total. This is how an order's
 * price is spread over the deliveries that answer it.
 */
export function slice(total: number, from: bigint, to: bigint, whole: bigint): number {
    return proportion(total, to, whole) - proportion(total, from, whole);
}

/** `amount` shared over `weights` in whole cents, the largest remainders first. */
export function shareByWeight(amount: number, weights: readonly bigint[]): number[] {
    const total = weights.reduce((sum, w) => sum + w, ZERO);
    if (total <= ZERO || weights.some((w) => w < ZERO)) throw new Error('A cost is shared over something.');
    const magnitude = BigInt(Math.abs(amount));
    const floors = weights.map((w) => (magnitude * w) / total);
    let left = Number(magnitude - floors.reduce((sum, f) => sum + f, ZERO));
    const order = weights
        .map((w, index) => ({ index, rest: (magnitude * w) % total }))
        .sort((a, b) => (a.rest === b.rest ? a.index - b.index : a.rest > b.rest ? -1 : 1));
    const shares = floors.map(Number);
    for (const { index } of order) {
        if (left === 0) break;
        shares[index] += 1;
        left -= 1;
    }
    return amount < 0 ? shares.map((s) => -s || 0) : shares;
}

export function emptyPool(method: ErpCostMethod): CostPool {
    return { method, quantity: ZERO, valueMinor: 0, writtenDownMinor: 0, layers: [], layerCount: 0 };
}

/** Whether a pool may hold these figures. */
export function validPosition(quantity: bigint, valueMinor: number): boolean {
    return quantity >= ZERO && valueMinor >= 0 && (quantity > ZERO || valueMinor === 0);
}

/** The pool after a change. Throws where the change does not belong to it. */
export function applyChange(pool: CostPool, change: PoolChange): CostPool {
    const layers = pool.layers.map((l) => ({ ...l }));
    let layerCount = pool.layerCount;
    for (const made of change.created) {
        layerCount += 1;
        if (made.layerNo !== layerCount) throw new Error('Layers follow one another.');
        layers.push({ ...made, quantity: ZERO, valueMinor: 0 });
    }
    for (const move of change.moves) {
        const layer = layers.find((l) => l.id === move.layerId);
        if (!layer) throw new Error('A move is of a layer of the pool.');
        layer.quantity += move.quantityDelta;
        layer.valueMinor += move.valueDeltaMinor;
        if (!validPosition(layer.quantity, layer.valueMinor)) throw new Error('A layer is never below nothing.');
    }
    const next: CostPool = {
        method: pool.method,
        quantity: pool.quantity + change.quantityDelta,
        valueMinor: pool.valueMinor + change.valueDeltaMinor,
        writtenDownMinor: pool.writtenDownMinor + change.writtenDownDelta,
        layers,
        layerCount,
    };
    if (!validPosition(next.quantity, next.valueMinor) || next.writtenDownMinor < 0) throw new Error('A pool is never below nothing.');
    return next;
}

const NO_CHANGE: PoolChange = { quantityDelta: ZERO, valueDeltaMinor: 0, writtenDownDelta: 0, created: [], moves: [] };

function moveTotals(moves: readonly LayerMove[]): { quantityDelta: bigint; valueDeltaMinor: number } {
    return {
        quantityDelta: moves.reduce((sum, m) => sum + m.quantityDelta, ZERO),
        valueDeltaMinor: moves.reduce((sum, m) => sum + m.valueDeltaMinor, 0),
    };
}

/** Units out of layers, in the order given, each layer valued as a pool of its own. */
function takeFrom(layers: readonly CostLayer[], quantity: bigint): LayerMove[] {
    const moves: LayerMove[] = [];
    let left = quantity;
    for (const layer of layers) {
        if (left === ZERO) break;
        if (layer.quantity === ZERO) continue;
        const taken = left < layer.quantity ? left : layer.quantity;
        moves.push({ layerId: layer.id, quantityDelta: -taken, valueDeltaMinor: -proportion(layer.valueMinor, taken, layer.quantity) || 0 });
        left -= taken;
    }
    if (left > ZERO) throw new Error('More goods left than there were.');
    return moves;
}

/**
 * Units leaving at what they are worth now. Under FIFO the oldest goods go
 * first, unless the units are named as one order line's (goods sent back to
 * their supplier), which go before the rest.
 */
export function issue(pool: CostPool, quantity: bigint, first?: { purchaseOrderLineId: string }): PoolChange {
    if (quantity <= ZERO || quantity > pool.quantity) throw new Error('More goods left than there were.');
    const writtenDownDelta = -proportion(pool.writtenDownMinor, quantity, pool.quantity) || 0;
    if (pool.method === 'WEIGHTED_AVERAGE') {
        return { ...NO_CHANGE, quantityDelta: -quantity, valueDeltaMinor: -proportion(pool.valueMinor, quantity, pool.quantity) || 0, writtenDownDelta };
    }
    const named = (l: CostLayer) => first !== undefined && l.purchaseOrderLineId === first.purchaseOrderLineId;
    const moves = takeFrom([...pool.layers.filter(named), ...pool.layers.filter((l) => !named(l))], quantity);
    return { ...moveTotals(moves), writtenDownDelta, created: [], moves };
}

export interface NewLayer {
    id: string;
    purchaseOrderLineId: string | null;
    acquiredDay: string;
    quantity: bigint;
    valueMinor: number;
}

/** Units arriving at a known value: one layer for each lot of goods, where the pool has layers. */
export function receive(pool: CostPool, goods: readonly NewLayer[]): PoolChange {
    const quantityDelta = goods.reduce((sum, g) => sum + g.quantity, ZERO);
    const valueDeltaMinor = goods.reduce((sum, g) => sum + g.valueMinor, 0);
    if (goods.length === 0 || goods.some((g) => g.quantity <= ZERO || g.valueMinor < 0)) throw new Error('Goods arrive with a value.');
    if (pool.method === 'WEIGHTED_AVERAGE') return { ...NO_CHANGE, quantityDelta, valueDeltaMinor };
    return {
        quantityDelta,
        valueDeltaMinor,
        writtenDownDelta: 0,
        created: goods.map((g, index) => ({ id: g.id, layerNo: pool.layerCount + index + 1, purchaseOrderLineId: g.purchaseOrderLineId, acquiredDay: g.acquiredDay })),
        moves: goods.map((g) => ({ layerId: g.id, quantityDelta: g.quantity, valueDeltaMinor: g.valueMinor })),
    };
}

/** What `quantity` more units are worth at the pool's present average, or `null` where it has none. */
export function presentWorth(pool: CostPool, quantity: bigint): number | null {
    return pool.quantity > ZERO ? proportion(pool.valueMinor, quantity, pool.quantity) : null;
}

/**
 * A change of value with no goods moving. A rise goes on the layers named (or
 * all of them) by quantity; a fall comes off by value, so no layer goes below
 * nothing. The caller keeps a fall within the pool's value.
 */
export function revalue(pool: CostPool, amountMinor: number, only?: { purchaseOrderLineId: string } | { layerIds: ReadonlySet<string> }): PoolChange {
    if (amountMinor === 0) return NO_CHANGE;
    if (!validPosition(pool.quantity, pool.valueMinor + amountMinor)) throw new Error('A pool is never below nothing.');
    if (pool.method === 'WEIGHTED_AVERAGE') return { ...NO_CHANGE, valueDeltaMinor: amountMinor };
    const held = pool.layers.filter((l) => l.quantity > ZERO);
    const named = !only ? held : 'layerIds' in only ? held.filter((l) => only.layerIds.has(l.id)) : layersOfOrder(held, only.purchaseOrderLineId);
    // Named layers that could not carry a fall leave it to all of them.
    const target = named.length > 0 && named.reduce((sum, l) => sum + l.valueMinor, 0) + amountMinor >= 0 ? named : held;
    const shares = shareByWeight(amountMinor, target.map((l) => (amountMinor > 0 ? l.quantity : BigInt(l.valueMinor))));
    const moves = target
        .map((l, index) => ({ layerId: l.id, quantityDelta: ZERO, valueDeltaMinor: shares[index] }))
        .filter((m) => m.valueDeltaMinor !== 0);
    return { quantityDelta: ZERO, valueDeltaMinor: amountMinor, writtenDownDelta: 0, created: [], moves };
}

/** An order line's own layers; where there are none, those that no longer say which order they came from. */
function layersOfOrder(held: readonly CostLayer[], purchaseOrderLineId: string): CostLayer[] {
    const own = held.filter((l) => l.purchaseOrderLineId === purchaseOrderLineId);
    return own.length > 0 ? own : held.filter((l) => l.purchaseOrderLineId === null);
}

/**
 * How much of an order line's goods a pool may still hold. Under an average
 * any unit may be one of them. Under FIFO the layers say, so freight on goods
 * all sold never lands on another delivery.
 */
export function heldOfOrder(pool: CostPool, purchaseOrderLineId: string | null): bigint {
    if (pool.method === 'WEIGHTED_AVERAGE' || purchaseOrderLineId === null) return pool.quantity;
    return layersOfOrder(pool.layers.filter((l) => l.quantity > ZERO), purchaseOrderLineId).reduce((sum, l) => sum + l.quantity, ZERO);
}

/**
 * Undo what an entry did. Goods that had left come back at exactly what they
 * left at, into the layers they left. Goods that had arrived go out at what
 * they came in at, where the pool still holds that much. What the pool could
 * not give back is `shortMinor`: goods sold since carried too much of it, so
 * the caller takes it off the cost of sales (and adds it there where it is
 * below zero, because the goods taken were worth more).
 */
export function undo(
    pool: CostPool,
    done: { quantityDelta: bigint; valueDeltaMinor: number; writtenDownDelta: number; moves: readonly LayerMove[] },
    /** Where goods come back to that left before the pool had layers. */
    fresh: { id: string; acquiredDay: string },
): { change: PoolChange; shortMinor: number } {
    if (done.quantityDelta < ZERO) {
        const back = { quantityDelta: -done.quantityDelta, valueDeltaMinor: -done.valueDeltaMinor || 0, writtenDownDelta: -done.writtenDownDelta || 0 };
        if (pool.method === 'WEIGHTED_AVERAGE') return { change: { ...back, created: [], moves: [] }, shortMinor: 0 };
        if (done.moves.length === 0) {
            const goods = { ...fresh, purchaseOrderLineId: null, quantity: back.quantityDelta, valueMinor: back.valueDeltaMinor };
            return { change: { ...receive(pool, [goods]), writtenDownDelta: back.writtenDownDelta }, shortMinor: 0 };
        }
        return {
            change: {
                ...back,
                created: [],
                moves: done.moves.map((m) => ({ layerId: m.layerId, quantityDelta: -m.quantityDelta, valueDeltaMinor: -m.valueDeltaMinor || 0 })),
            },
            shortMinor: 0,
        };
    }
    const quantity = done.quantityDelta;
    if (pool.method === 'WEIGHTED_AVERAGE') {
        const { writtenDownDelta } = issue(pool, quantity);
        const taken = quantity === pool.quantity ? pool.valueMinor : Math.min(done.valueDeltaMinor, pool.valueMinor);
        return {
            change: { ...NO_CHANGE, quantityDelta: -quantity, valueDeltaMinor: -taken || 0, writtenDownDelta },
            shortMinor: done.valueDeltaMinor - taken,
        };
    }
    const own = new Set(done.moves.map((m) => m.layerId));
    const moves = takeFrom([...pool.layers.filter((l) => own.has(l.id)), ...pool.layers.filter((l) => !own.has(l.id))], quantity);
    const totals = moveTotals(moves);
    const { writtenDownDelta } = issue(pool, quantity);
    return { change: { ...totals, writtenDownDelta, created: [], moves }, shortMinor: done.valueDeltaMinor + totals.valueDeltaMinor };
}

/** The layers a change of costing makes or empties. Quantity and value stay. */
export function changeMethod(pool: CostPool, to: ErpCostMethod, layer: { id: string; acquiredDay: string }): PoolChange {
    if (pool.method === to || pool.quantity === ZERO) return NO_CHANGE;
    if (to === 'FIFO') {
        return {
            ...NO_CHANGE,
            created: [{ id: layer.id, layerNo: pool.layerCount + 1, purchaseOrderLineId: null, acquiredDay: layer.acquiredDay }],
            moves: [{ layerId: layer.id, quantityDelta: pool.quantity, valueDeltaMinor: pool.valueMinor }],
        };
    }
    return {
        ...NO_CHANGE,
        moves: pool.layers.filter((l) => l.quantity > ZERO).map((l) => ({ layerId: l.id, quantityDelta: -l.quantity, valueDeltaMinor: -l.valueMinor || 0 })),
    };
}

/**
 * How an average splits a late cost of goods received: the part still here,
 * then the part moved to other warehouses (each up to what is there now), and
 * the rest, which has been sold. Of a receipt that was undone nothing is left:
 * all of it goes where its undoing put the difference, to cost of sales.
 */
export function shareStillHeld(
    amountMinor: number,
    received: bigint,
    here: bigint,
    elsewhere: readonly bigint[],
): { hereMinor: number; elsewhereMinor: number[]; soldMinor: number } {
    if (received <= ZERO) return { hereMinor: 0, elsewhereMinor: elsewhere.map(() => 0), soldMinor: amountMinor };
    let left = received;
    const take = (quantity: bigint) => {
        const taken = quantity < left ? quantity : left;
        left -= taken;
        return taken;
    };
    const parts = [here, ...elsewhere].map(take);
    const shares = shareByWeight(amountMinor, [...parts, left]);
    return { hereMinor: shares[0], elsewhereMinor: shares.slice(1, -1), soldMinor: shares[shares.length - 1] };
}

/** What a pool's entries did on each day after some day, oldest first. */
export interface TailDay {
    day: string;
    quantityDelta: bigint;
    valueDeltaMinor: number;
}

/**
 * The first day, not before `day`, from which every later end-of-day position
 * of the pool can carry this change. Goods recorded late as sent out are never
 * booked before the day that had them. `null` where even today's cannot.
 */
export function firstDayThatCovers(
    pool: Pick<CostPool, 'quantity' | 'valueMinor'>,
    tail: readonly TailDay[],
    day: string,
    change: { quantityDelta: bigint; valueDeltaMinor: number },
): string | null {
    let quantity = pool.quantity + change.quantityDelta;
    let value = pool.valueMinor + change.valueDeltaMinor;
    if (!validPosition(quantity, value)) return null;
    for (let index = tail.length - 1; index >= 0 && tail[index].day > day; index -= 1) {
        quantity -= tail[index].quantityDelta;
        value -= tail[index].valueDeltaMinor;
        if (!validPosition(quantity, value)) return tail[index].day;
    }
    return day;
}

/** How much of the goods in these layers is still held. Under an average the layers say nothing, and any unit may be one of them. */
export function heldInLayers(pool: CostPool, layerIds: ReadonlySet<string>): bigint {
    if (pool.method === 'WEIGHTED_AVERAGE') return pool.quantity;
    return pool.layers.reduce((sum, l) => (layerIds.has(l.id) ? sum + l.quantity : sum), ZERO);
}
