/**
 * A plain walk over the lines of a stock list and its movements (Infleqt Audit 7d), to
 * hold the SQL of an ageing to: what each item's dates and quantities are, read line by
 * line in JavaScript, and judged by `judgeAgeing`, the one statement of the rules. It
 * shares nothing with `AuditInventoryAgeingSql.ts` but those rules.
 */
import { fromMillionths, toMillionths } from '@/lib/audit-datasets/kinds';
import { daysForYears, judgeAgeing, shiftDay, type AgedItem, type AgeingParameters, type DataToAge, type ItemToAge } from '@/lib/audit-inventory/ageing';

export interface PlainListLine {
    itemCode: string;
    quantity: string | null;
    amount?: string | null;
    productGroup?: string | null;
    unit?: string | null;
    lastMovementOn?: string | null;
}
export interface PlainMovement {
    itemCode: string;
    onDate: string;
    flow: 'IN' | 'OUT' | 'TRANSFER' | 'OPENING';
    /** OUT negative, as the files are stored. */
    quantity: string;
    movementType?: string | null;
}

export interface PlainAged extends AgedItem {
    code: string;
    quantity: string | null;
    value: string | null;
    unknown: boolean;
    severalUnits: boolean;
    movedAfter: boolean;
}

const sum = (amounts: ReadonlyArray<string>) => fromMillionths(amounts.reduce((all, one) => all + toMillionths(one), BigInt(0)));

/**
 * Every item of the groups chosen, with a quantity other than zero, aged. `movements` in
 * the order of their files and lines: a later line on the same day counts back first.
 */
export function agePlainly(listDay: string, list: readonly PlainListLine[], movements: readonly PlainMovement[], parameters: AgeingParameters, firstDay: string | null): PlainAged[] {
    const groups = parameters.groups;
    const chosen = list.filter(({ productGroup = null }) => groups === null || groups.includes(productGroup));
    const byCode = Map.groupBy(chosen, ({ itemCode }) => itemCode);
    const source = parameters.source;
    const ticked = (type: string | null | undefined) => source.from === 'MOVEMENTS' && source.leftOut.includes(type ?? null);
    const used = movements.filter((line) => byCode.has(line.itemCode));
    // A fact about the data, whatever the groups chosen.
    const hasOpenings = movements.some(({ flow }) => flow === 'OPENING');
    const yearDays = firstDay === null ? null : daysForYears({ listDay, firstDay });
    const data: DataToAge = {
        listDay,
        from: source.from,
        basis: source.from === 'MOVEMENTS' ? source.basis : 'ANY_MOVEMENT',
        firstDay,
        hasOpenings,
        slowDays: parameters.slowDays,
        obsoleteDays: parameters.obsoleteDays,
        yearsLimit: parameters.yearsLimit,
    };
    const aged: PlainAged[] = [];
    for (const [code, lines] of byCode) {
        const withQuantity = lines.filter(({ quantity }) => quantity !== null);
        const quantity = withQuantity.length === lines.length ? sum(withQuantity.map(({ quantity }) => quantity!)) : null;
        if (quantity !== null && toMillionths(quantity) === BigInt(0)) continue;
        const valued = lines.filter(({ amount }) => amount !== undefined && amount !== null);
        const units = new Set(lines.map(({ unit = null }) => unit));
        const severalUnits = units.size > 1;
        const own = used.filter((line) => line.itemCode === code);
        const counts = own.filter((line) => !ticked(line.movementType) && (line.flow === 'IN' || line.flow === 'OUT') && toMillionths(line.quantity) !== BigInt(0));
        const upTo = counts.filter(({ onDate }) => onDate <= listDay);
        const outs = upTo.filter(({ flow, quantity }) => flow === 'OUT' && toMillionths(quantity) < BigInt(0));
        const ins = upTo.filter(({ flow, quantity }) => flow === 'IN' && toMillionths(quantity) > BigInt(0));
        const latest = (rows: readonly PlainMovement[]) => rows.reduce<string | null>((last, { onDate }) => (last === null || onDate > last ? onDate : last), null);
        const receipts = ins.map((line, i) => ({ line, i })).sort((a, b) => (a.line.onDate === b.line.onDate ? b.i - a.i : a.line.onDate < b.line.onDate ? 1 : -1)).map(({ line }) => ({ on: line.onDate, quantity: line.quantity }));
        const yearFrom = yearDays === null ? null : shiftDay(listDay, -(yearDays - 1));
        const inYear = yearFrom === null ? [] : outs.filter(({ onDate }) => onDate >= yearFrom);
        const item: ItemToAge = {
            quantity,
            severalUnits,
            lastOut: latest(outs),
            lastIn: latest(ins),
            receipts,
            hasOpening: own.some(({ flow }) => flow === 'OPENING'),
            issued: inYear.length === 0 ? null : fromMillionths(-toMillionths(sum(inYear.map(({ quantity }) => quantity)))),
            ...(source.from === 'LIST' ? { listLastMovement: latest(lines.flatMap(({ lastMovementOn }) => (lastMovementOn ? [{ onDate: lastMovementOn } as PlainMovement] : []))), listLastMovementMissing: lines.some(({ lastMovementOn }) => !lastMovementOn) } : {}),
        };
        aged.push({
            ...judgeAgeing(item, data),
            code,
            quantity,
            value: valued.length === 0 ? null : sum(valued.map(({ amount }) => amount!)),
            unknown: valued.length !== lines.length,
            severalUnits,
            movedAfter: counts.some(({ onDate }) => onDate > listDay),
        });
    }
    return aged;
}
