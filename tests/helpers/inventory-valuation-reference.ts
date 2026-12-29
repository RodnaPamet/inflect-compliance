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
              | { from: 'PRICE_LIST'; discount: string; later: { days: number; used: boolean } }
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

export function valuePlainly(run: PlainRun): PlainItem[] {
    const { selling, purchases, smallest } = run;
    const costDecimals = purchases && decimalsOf(purchases.lines, 'unitCost');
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
        const item: PlainItem = { code, value: known.length === 0 ? null : value.text(), sellingWhyNot: null, purchaseWhyNot: null, netPrice: null, laterPrice: null, realisable: null, excess: null, purchaseCost: null, purchaseExcess: null, multiplied: null, signs: [], outcomes: [], nothing };
        const fits = (line: Plain) => !has(unitOf(line.unit)) || units.length === 0 || unitOf(line.unit) === units[0];
        const unnamed = (line: Plain) => !has(unitOf(line.unit)) || units.length === 0;
        let notNamed = false;

        if (selling !== null) {
            const its = offered.get(code) ?? [];
            const vat = HUNDRED.plus(F.of(selling.vatRate ?? '0')).over(HUNDRED);
            const net = (price: F) => price.times(rate(selling.currency, run.listCurrency)).times(HUNDRED.minus(F.of(selling.from === 'PRICE_LIST' ? selling.discount : '0'))).over(vat.times(HUNDRED));
            let why: string | null = null;
            let price: F | null = null;
            let mark = false;
            let few = false;
            if (selling.from === 'PRICE_LIST') {
                const before = its.filter(({ validFrom }) => !has(validFrom) || validFrom <= run.listDay);
                const last = before.map(({ validFrom }) => validFrom ?? '').sort().at(-1);
                const ofTheDay = before.filter(({ validFrom }) => (validFrom ?? '') === last);
                const usable = ofTheDay.filter(fits);
                const prices = usable.map(({ unitPrice }) => F.of(unitPrice!));
                if (its.length === 0) why = 'NOT_IN_PRICES';
                else if (before.length === 0) why = 'FIRST_PRICE_IS_LATER';
                else if (usable.length === 0) why = 'UNITS_DIFFER';
                else if (prices.some((one) => !one.is(prices[0]!))) why = 'SEVERAL_PRICES';
                else if (!prices[0]!.above(ZERO)) why = 'PRICE_NOT_POSITIVE';
                else price = prices[0]!;
                mark = usable.some(unnamed);
                if (price !== null) {
                    item.netPrice = net(price).rounded().text();
                    const later = its.filter((line) => has(line.validFrom) && line.validFrom > run.listDay && line.validFrom <= dayAfter(run.listDay, selling.later.days) && fits(line) && F.of(line.unitPrice!).above(ZERO));
                    const lowest = later.reduce<Plain | null>((a, b) => (a === null || F.of(a.unitPrice!).above(F.of(b.unitPrice!)) || (F.of(a.unitPrice!).is(F.of(b.unitPrice!)) && b.validFrom! < a.validFrom!) ? b : a), null);
                    if (lowest !== null && price.above(F.of(lowest.unitPrice!))) {
                        item.laterPrice = net(F.of(lowest.unitPrice!)).rounded().text();
                        item.signs.push('LOWER_PRICE_LATER');
                        if (selling.later.used) {
                            price = F.of(lowest.unitPrice!);
                            mark ||= later.filter((line) => F.of(line.unitPrice!).is(price!) && line.validFrom === lowest.validFrom).every(unnamed);
                        }
                    }
                }
            } else {
                const asked = its.filter(({ onDate }) => onDate! >= selling.firstDay && onDate! <= selling.lastDay);
                const sold = asked.filter((line) => F.of(line.quantity!).above(ZERO));
                const money = (line: Plain) => (has(line.amount) ? F.of(line.amount) : F.of(line.quantity!).times(F.of(line.unitPrice!)).rounded());
                const total = sum([...sold, ...asked.filter((line) => F.of(line.quantity!).is(ZERO))].map(money));
                const pieces = sum(sold.map((line) => F.of(line.quantity!)));
                if (sold.length === 0) why = 'NOT_SOLD_IN_THESE_DAYS';
                else if (sold.some((line) => !fits(line))) why = 'UNITS_DIFFER';
                else if (!total.above(ZERO)) why = 'PRICE_NOT_POSITIVE';
                else price = total.over(pieces);
                mark = sold.some(unnamed);
                if (price !== null) item.netPrice = net(price).rounded().text();
                if (asked.some((line) => ZERO.above(F.of(line.quantity!)))) item.signs.push('RETURNS_LEFT_OUT');
                few = sold.length > 0 && F.of(selling.smallestShare).times(quantity).above(pieces.times(HUNDRED));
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
                if (item.sellingWhyNot === null && mark) notNamed = true;
            }
            if (few && !nothing) item.signs.push('FEW_SOLD');
        }

        if (purchases !== null) {
            const its = (bought.get(code) ?? []).map((line, n) => ({ line, n })).filter(({ line }) => line.onDate! <= run.listDay && (!has(line.quantity) || F.of(line.quantity).above(ZERO)));
            const cost = ({ unitCost, amount }: Plain) => (has(amount) && F.of(amount).is(ZERO) ? ZERO : has(unitCost) ? F.of(unitCost) : F.of(amount!));
            const paid = its.filter(({ line }) => cost(line).above(ZERO));
            const free = its.filter(({ line }) => cost(line).is(ZERO));
            const lastDay = paid.map(({ line }) => line.onDate!).sort().at(-1);
            const last = paid.filter(({ line }) => line.onDate === lastDay && fits(line)).at(-1)?.line;
            const isFree = free.some(({ line }) => lastDay === undefined || line.onDate! >= lastDay);
            const back = rate(purchases.currency, run.listCurrency).over(HUNDRED.plus(F.of(purchases.vatRate ?? '0')).over(HUNDRED));
            if (itemWhy !== null) item.purchaseWhyNot = nothing ? null : itemWhy;
            else if (paid.length === 0) item.purchaseWhyNot = free.length > 0 ? 'COST_IS_ZERO' : 'NOT_IN_PURCHASES';
            else if (last === undefined) item.purchaseWhyNot = 'UNITS_DIFFER';
            if (last !== undefined) {
                const byUnit = has(last.unitCost);
                const each = byUnit ? F.of(last.unitCost!) : F.of(last.amount!).over(F.of(last.quantity!));
                item.purchaseCost = each.times(back).rounded().text();
                if (itemWhy === null) {
                    const excess = value.minus(each.times(back).times(quantity).rounded());
                    const half = byUnit ? quantity.times(new F(BigInt(1), BigInt(2) * BigInt(10) ** BigInt(costDecimals!))).times(back) : ZERO;
                    if (excess.above(half) && listed(excess)) {
                        item.purchaseExcess = excess.text();
                        item.outcomes.push('ABOVE_LAST_PURCHASE');
                    }
                    if (unnamed(last)) notNamed = true;
                }
            }
            if (isFree) item.signs.push('FREE_GOODS');
        }

        if (run.ownArithmetic) {
            const both = lines.filter(({ amount, unitCost }) => has(amount) && has(unitCost));
            const off = sum(both.map((line) => F.of(line.amount!).minus(F.of(line.quantity!).times(F.of(line.unitCost!)).rounded())));
            const half = sum(both.map((line) => F.of(line.quantity!).abs())).times(new F(BigInt(1), BigInt(2) * BigInt(10) ** BigInt(ownDecimals)));
            if (off.abs().above(half) && listed(off.abs())) {
                item.multiplied = off.text();
                item.outcomes.push('DOES_NOT_MULTIPLY');
            }
        }
        if (notNamed) item.signs.push('UNIT_NOT_NAMED');
        // Of an item that cannot be tested itself no price is shown and nothing is marked.
        if (itemWhy !== null) Object.assign(item, { netPrice: null, laterPrice: null, purchaseCost: null, signs: [] });
        if ((selling === null ? item.purchaseWhyNot : item.sellingWhyNot) !== null) item.outcomes.push('NOT_TESTED');
        items.push(item);
    }
    return items;
}
