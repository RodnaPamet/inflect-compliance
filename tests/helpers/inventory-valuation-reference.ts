/**
 * A valuation worked out line by line, outside the database, from the rules as they are
 * written down (`lib/audit-inventory/valuation.ts`): what the SQL is held to. It shares
 * no expression with it. Amounts are fractions of whole numbers, so nothing is rounded
 * but what the rules round.
 */
export interface Plain {
    [column: string]: string | null | undefined;
}
export interface PlainRun {
    listDay: string;
    list: readonly Plain[];
    listCurrency: string;
    groups: ReadonlyArray<string | null> | null;
    selling:
        | null
        | ({ lines: readonly Plain[]; currency: string; sellingCost: string; completionCost: string; vatRate: string | null } & (
              | { from: 'PRICE_LIST'; /** The price list's own. */ day: string; discount: string; later: { days: number; used: boolean } }
              | { from: 'SALES'; firstDay: string; lastDay: string; smallestShare: string }
          ));
    purchases: null | { lines: readonly Plain[]; currency: string; vatRate: string | null };
    smallest: { amount: string; percent: string };
    ownArithmetic: boolean;
}

/** A number as a fraction. */
class F {
    constructor(
        readonly n: bigint,
        readonly d: bigint = BigInt(1),
    ) {}
    static of(text: string): F {
        const [whole, decimals = ''] = text.replace('-', '').split('.') as [string, string?];
        const n = BigInt(whole + decimals);
        return new F(text.startsWith('-') ? -n : n, BigInt(10) ** BigInt(decimals.length));
    }
    plus(o: F) {
        return new F(this.n * o.d + o.n * this.d, this.d * o.d);
    }
    minus(o: F) {
        return new F(this.n * o.d - o.n * this.d, this.d * o.d);
    }
    times(o: F) {
        return new F(this.n * o.n, this.d * o.d);
    }
    over(o: F) {
        return o.n < BigInt(0) ? new F(-this.n * o.d, this.d * -o.n) : new F(this.n * o.d, this.d * o.n);
    }
    abs() {
        return new F(this.n < BigInt(0) ? -this.n : this.n, this.d);
    }
    above(o: F) {
        return this.n * o.d > o.n * this.d;
    }
    is(o: F) {
        return this.n * o.d === o.n * this.d;
    }
    /** Half away from zero, to six decimals. */
    rounded() {
        const size = this.n < BigInt(0) ? -this.n : this.n;
        const [q, r] = [(size * BigInt(1_000_000)) / this.d, (size * BigInt(1_000_000)) % this.d];
        const up = r * BigInt(2) >= this.d ? q + BigInt(1) : q;
        return new F(this.n < BigInt(0) ? -up : up, BigInt(1_000_000));
    }
    text() {
        const { n, d } = this;
        if ((n * BigInt(1_000_000)) % d !== BigInt(0)) throw new Error('more than six decimals');
        const m = (n * BigInt(1_000_000)) / d;
        const digits = (m < BigInt(0) ? -m : m).toString().padStart(7, '0');
        const tail = digits.slice(-6).replace(/0+$/, '');
        return `${m < BigInt(0) ? '-' : ''}${digits.slice(0, -6)}${tail && `.${tail}`}`;
    }
}
const [ZERO, ONE, HUNDRED, LEV] = [F.of('0'), F.of('1'), F.of('100'), F.of('1.95583')];
const sum = (all: readonly F[]) => all.reduce((a, b) => a.plus(b), ZERO);
const has = (value: string | null | undefined): value is string => value !== null && value !== undefined;
const unitOf = (unit: string | null | undefined) => (has(unit) ? unit.toLowerCase().replace(/[. \u00a0]/g, '') || null : null);
const rate = (from: string, to: string) => (from === to ? ONE : from === 'EUR' ? LEV : ONE.over(LEV));
const decimalsOf = (lines: readonly Plain[], column: string) => Math.max(2, ...lines.map((line) => (has(line[column]) ? (line[column]!.split('.')[1]?.length ?? 0) : 0)));
const dayAfter = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const byCode = (lines: readonly Plain[]) => Map.groupBy(lines, (line) => line.itemCode!);

export interface PlainItem {
    code: string;
    value: string | null;
    /** Nothing, or not everything, is known of what it is carried at. */
    unknown: boolean;
    quantitySold: string | null;
    quantityReturned: string | null;
    quantityCancelled: string | null;
    priceCorrections: string | null;
    priceLow: string | null;
    priceHigh: string | null;
    rowsCompared: number | null;
    rowsQuantity: string | null;
    rowsUnitCost: string | null;
    rowsMultiplied: string | null;
    rowsAmount: string | null;
    rowsApart: string | null;
    sellingWhyNot: string | null;
    purchaseWhyNot: string | null;
    netPrice: string | null;
    laterPrice: string | null;
    realisable: string | null;
    excess: string | null;
    purchaseCost: string | null;
    purchaseExcess: string | null;
    multiplied: string | null;
    signs: string[];
    outcomes: string[];
    nothing: boolean;
}

const NO_COLUMNS = {
    quantitySold: null, quantityReturned: null, quantityCancelled: null, priceCorrections: null, priceLow: null, priceHigh: null,
    rowsCompared: null, rowsQuantity: null, rowsUnitCost: null, rowsMultiplied: null, rowsAmount: null, rowsApart: null,
} as const;

export function valuePlainly(run: PlainRun): PlainItem[] {
    const { selling, purchases, smallest } = run;
    const costDecimals = purchases && { each: decimalsOf(purchases.lines, 'unitCost'), whole: decimalsOf(purchases.lines, 'amount') };
    const ownDecimals = decimalsOf(run.list.filter(({ amount, unitCost }) => has(amount) && has(unitCost)), 'unitCost');
    const [offered, bought] = [byCode(selling?.lines ?? []), byCode(purchases?.lines ?? [])];
    const items: PlainItem[] = [];
    for (const [code, lines] of byCode(run.list)) {
        // The register shows the first group in order of an item with several.
        const group = lines.map(({ productGroup }) => productGroup).filter(has).sort()[0] ?? null;
        if (run.groups !== null && !run.groups.includes(group)) continue;
        const units = [...new Set(lines.map(({ unit }) => unitOf(unit)).filter(has))];
        const quantity = sum(lines.map((line) => F.of(line.quantity!)));
        const worth = lines.map((line) => (has(line.amount) ? F.of(line.amount) : has(line.unitCost) ? F.of(line.quantity!).times(F.of(line.unitCost)).rounded() : null));
        const known = worth.filter((one) => one !== null);
        const value = sum(known);
        const listed = (difference: F) => difference.above(F.of(smallest.amount)) && difference.times(HUNDRED).above(F.of(smallest.percent).times(value.abs()));

        const itemWhy = units.length > 1 ? 'ITEM_HAS_SEVERAL_UNITS' : quantity.is(ZERO) && value.is(ZERO) && known.length === worth.length ? 'NOTHING' : known.length < worth.length ? 'COST_INCOMPLETE' : !quantity.above(ZERO) ? 'QUANTITY_NOT_POSITIVE' : null;
        const nothing = itemWhy === 'NOTHING';
        const item: PlainItem = { code, value: known.length === 0 ? null : value.text(), unknown: known.length < worth.length, ...NO_COLUMNS, sellingWhyNot: null, purchaseWhyNot: null, netPrice: null, laterPrice: null, realisable: null, excess: null, purchaseCost: null, purchaseExcess: null, multiplied: null, signs: [], outcomes: [], nothing };
        const fits = (line: Plain) => !has(unitOf(line.unit)) || units.length === 0 || unitOf(line.unit) === units[0];
        const unnamed = (line: Plain) => !has(unitOf(line.unit));
        const marks: string[] = [];
        let tested = false;

        if (selling !== null) {
            const its = offered.get(code) ?? [];
            const vat = HUNDRED.plus(F.of(selling.vatRate ?? '0')).over(HUNDRED);
            const net = (price: F) => price.times(rate(selling.currency, run.listCurrency)).times(HUNDRED.minus(F.of(selling.from === 'PRICE_LIST' ? selling.discount : '0'))).over(vat.times(HUNDRED));
            let why: string | null = null;
            let price: F | null = null;
            let mark = false;
            let few = false;
            let onlyLater = false;
            if (selling.from === 'PRICE_LIST') {
                const from = ({ validFrom }: Plain) => validFrom ?? selling.day;
                const before = its.filter((line) => from(line) <= run.listDay);
                const last = before.map(from).sort().at(-1);
                const ofTheDay = before.filter((line) => from(line) === last);
                const usable = ofTheDay.filter(fits);
                const prices = usable.map(({ unitPrice }) => F.of(unitPrice!));
                if (its.length === 0) why = 'NOT_IN_PRICES';
                else if (before.length === 0) onlyLater = true;
                else if (usable.length === 0) why = 'UNITS_DIFFER';
                else if (prices.some((one) => !one.is(prices[0]!))) why = 'SEVERAL_PRICES';
                else if (!prices[0]!.above(ZERO)) why = 'PRICE_NOT_POSITIVE';
                else price = prices[0]!;
                mark = usable.some(unnamed);
                const later = its.filter((line) => from(line) > run.listDay && from(line) <= dayAfter(run.listDay, selling.later.days) && fits(line) && F.of(line.unitPrice!).above(ZERO));
                const lowest = later.reduce<Plain | null>((a, b) => (a === null || F.of(a.unitPrice!).above(F.of(b.unitPrice!)) || (F.of(a.unitPrice!).is(F.of(b.unitPrice!)) && from(b) < from(a)) ? b : a), null);
                if (price !== null) item.netPrice = net(price).rounded().text();
                if (onlyLater && (lowest === null || !selling.later.used)) {
                    why = 'FIRST_PRICE_IS_LATER';
                    onlyLater = false;
                }
                if (lowest !== null && (onlyLater || (price !== null && price.above(F.of(lowest.unitPrice!))))) {
                    item.laterPrice = net(F.of(lowest.unitPrice!)).rounded().text();
                    item.signs.push(onlyLater ? 'ONLY_LATER_PRICE' : 'LOWER_PRICE_LATER');
                    if (!onlyLater) marks.push('LOWER_PRICE_LATER');
                    if (selling.later.used) {
                        price = F.of(lowest.unitPrice!);
                        mark ||= later.filter((line) => F.of(line.unitPrice!).is(price!) && from(line) === from(lowest)).every(unnamed);
                    }
                }
            } else {
                const asked = its.filter(({ onDate }) => onDate! >= selling.firstDay && onDate! <= selling.lastDay);
                const money = (line: Plain) => (has(line.amount) ? F.of(line.amount) : has(line.unitPrice) ? F.of(line.quantity!).times(F.of(line.unitPrice)).rounded() : null);
                const allSold = asked.filter((line) => F.of(line.quantity!).above(ZERO));
                const back = asked.filter((line) => ZERO.above(F.of(line.quantity!)));
                const notes = asked.filter((line) => F.of(line.quantity!).is(ZERO));
                // Each return takes with it one sale of the same quantity, worth and unit, while there is one.
                const cancelled: Plain[] = [];
                const kept = [...allSold];
                const returned = back.filter((line) => {
                    const at = kept.findIndex((sale) => unitOf(sale.unit) === unitOf(line.unit) && F.of(sale.quantity!).plus(F.of(line.quantity!)).is(ZERO) && money(sale) !== null && money(line) !== null && money(sale)!.plus(money(line)!).is(ZERO));
                    if (at === -1) return true;
                    cancelled.push(...kept.splice(at, 1));
                    return false;
                });
                const pieces = sum(kept.map((line) => F.of(line.quantity!)));
                const cameBack = ZERO.minus(sum(returned.map((line) => F.of(line.quantity!))));
                const really = pieces.minus(cameBack);
                const total = sum([...kept, ...notes].map((line) => money(line) ?? ZERO));
                if (allSold.length === 0) why = 'NOT_SOLD_IN_THESE_DAYS';
                else if (kept.some((line) => !fits(line)) || (back.length > 0 && returned.some((line) => !fits(line)))) why = 'UNITS_DIFFER';
                else if (!really.above(ZERO)) why = 'ALL_RETURNED';
                else if ([...allSold, ...notes].some((line) => money(line) === null)) why = 'PRICE_INCOMPLETE';
                else if (!total.above(ZERO)) why = 'PRICE_NOT_POSITIVE';
                mark = kept.some(unnamed);
                if (total.above(ZERO) && pieces.above(ZERO) && !kept.some((line) => !fits(line)) && !returned.some((line) => !fits(line))) {
                    price = total.over(pieces);
                    item.netPrice = net(price).rounded().text();
                }
                const eachOf = kept.flatMap((line) => (money(line) === null ? [] : [money(line)!.over(F.of(line.quantity!)).rounded()]));
                if (allSold.length > 0) item.quantitySold = pieces.text();
                if (returned.length > 0) item.quantityReturned = cameBack.text();
                if (cancelled.length > 0) item.quantityCancelled = sum(cancelled.map((line) => F.of(line.quantity!))).text();
                const corrections = sum(notes.map((line) => money(line) ?? ZERO));
                if (!corrections.is(ZERO)) item.priceCorrections = corrections.text();
                if (eachOf.length > 0) {
                    item.priceLow = eachOf.reduce((a, b) => (a.above(b) ? b : a)).text();
                    item.priceHigh = eachOf.reduce((a, b) => (b.above(a) ? b : a)).text();
                }
                for (const [sign, lines] of [['RETURNS_LEFT_OUT', returned], ['SALES_CANCELLED', cancelled]] as const) {
                    if (lines.length === 0) continue;
                    item.signs.push(sign);
                    marks.push(sign);
                }
                few = allSold.length > 0 && F.of(selling.smallestShare).times(quantity).above(really.times(HUNDRED));
            }
            if (itemWhy !== null) {
                item.sellingWhyNot = nothing ? null : itemWhy;
            } else if (why !== null) {
                item.sellingWhyNot = why;
            } else {
                const left = HUNDRED.minus(F.of(selling.sellingCost)).minus(F.of(selling.completionCost)).over(HUNDRED);
                const realisable = net(price!).times(quantity).times(left).rounded();
                item.realisable = realisable.text();
                const excess = value.minus(realisable);
                if (listed(excess)) {
                    item.excess = excess.text();
                    item.outcomes.push('ABOVE_SELLING_PRICE');
                } else if (few) item.sellingWhyNot = 'SOLD_TOO_FEW';
                if (item.sellingWhyNot === null) {
                    tested = true;
                    if (mark) item.signs.push('UNIT_NOT_IN_PRICES');
                    if (item.excess === null && marks.length > 0) item.outcomes.push('MARKED');
                }
            }
            if (few && !nothing) item.signs.push('FEW_SOLD');
        }

        if (purchases !== null) {
            const its = (bought.get(code) ?? []).map((line, n) => ({ line, n })).filter(({ line }) => line.onDate! <= run.listDay && (!has(line.quantity) || F.of(line.quantity).above(ZERO)));
            // The amount for the quantity, and the unit cost where one of the two is missing.
            const byUnit = ({ amount, quantity: pieces }: Plain) => !has(amount) || !has(pieces);
            const free = its.filter(({ line }) => (has(line.amount) ? F.of(line.amount).is(ZERO) : has(line.unitCost) && F.of(line.unitCost).is(ZERO)));
            const paid = its.filter(({ line }) => !free.some((one) => one.line === line) && (byUnit(line) ? has(line.unitCost) && F.of(line.unitCost).above(ZERO) : F.of(line.amount!).above(ZERO)));
            const lastDay = paid.map(({ line }) => line.onDate!).sort().at(-1);
            const last = paid.filter(({ line }) => line.onDate === lastDay && fits(line)).at(-1)?.line;
            const isFree = free.some(({ line }) => lastDay === undefined || line.onDate! >= lastDay);
            const back = rate(purchases.currency, run.listCurrency).over(HUNDRED.plus(F.of(purchases.vatRate ?? '0')).over(HUNDRED));
            if (itemWhy !== null) item.purchaseWhyNot = nothing ? null : itemWhy;
            else if (paid.length === 0) item.purchaseWhyNot = free.length > 0 ? 'COST_IS_ZERO' : 'NOT_IN_PURCHASES';
            else if (last === undefined) item.purchaseWhyNot = 'UNITS_DIFFER';
            if (last !== undefined) {
                const each = byUnit(last) ? F.of(last.unitCost!) : F.of(last.amount!).over(F.of(last.quantity!));
                item.purchaseCost = each.times(back).rounded().text();
                if (itemWhy === null) {
                    const excess = value.minus(each.times(back).times(quantity).rounded());
                    const digit = new F(BigInt(1), BigInt(2) * BigInt(10) ** BigInt(byUnit(last) ? costDecimals!.each : costDecimals!.whole));
                    const half = quantity.times(digit).times(back).over(byUnit(last) ? ONE : F.of(last.quantity!));
                    if (excess.above(half) && listed(excess)) {
                        item.purchaseExcess = excess.text();
                        item.outcomes.push('ABOVE_LAST_PURCHASE');
                    }
                    tested = true;
                    if (unnamed(last)) item.signs.push('UNIT_NOT_IN_PURCHASES');
                    if (item.purchaseExcess === null && isFree) item.outcomes.push('MARKED');
                }
            }
            if (isFree) item.signs.push('FREE_GOODS');
        }

        let evenOut = false;
        const own: Partial<PlainItem> = {};
        if (run.ownArithmetic) {
            const both = lines.filter(({ amount, unitCost }) => has(amount) && has(unitCost));
            const single = both.map((line) => F.of(line.amount!).minus(F.of(line.quantity!).times(F.of(line.unitCost!)).rounded()));
            const off = sum(single);
            const apart = sum(single.map((one) => one.abs()));
            const half = sum(both.map((line) => F.of(line.quantity!).abs())).times(new F(BigInt(1), BigInt(2) * BigInt(10) ** BigInt(ownDecimals)));
            const isOff = off.abs().above(half) && listed(off.abs());
            evenOut = !isOff && !apart.is(off.abs()) && apart.above(half) && listed(apart);
            if (isOff || evenOut) {
                item.outcomes.push(isOff ? 'DOES_NOT_MULTIPLY' : 'MARKED');
                Object.assign(own, {
                    multiplied: off.text(),
                    rowsCompared: both.length,
                    rowsQuantity: sum(both.map((line) => F.of(line.quantity!))).text(),
                    rowsUnitCost: both.length === 1 ? F.of(both[0]!.unitCost!).text() : null,
                    rowsMultiplied: sum(both.map((line) => F.of(line.quantity!).times(F.of(line.unitCost!)).rounded())).text(),
                    rowsAmount: sum(both.map((line) => F.of(line.amount!))).text(),
                    rowsApart: apart.text(),
                });
            }
        }
        if (tested && units.length === 0) item.signs.push('UNIT_NOT_IN_LIST');
        // Of an item that cannot be tested itself no price is shown and nothing is marked, but for its own arithmetic.
        if (itemWhy !== null) Object.assign(item, NO_COLUMNS, { netPrice: null, laterPrice: null, purchaseCost: null, signs: [] });
        Object.assign(item, own);
        if (evenOut) item.signs.push('ROWS_EVEN_OUT');
        item.outcomes = [...new Set(item.outcomes)];
        if (selling !== null && item.purchaseWhyNot !== null) item.outcomes.push('NOT_COMPARED_WITH_PURCHASE');
        if ((selling === null ? item.purchaseWhyNot : item.sellingWhyNot) !== null) item.outcomes.push('NOT_TESTED');
        items.push(item);
    }
    return items;
}
