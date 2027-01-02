/**
 * What a person states at a Bulgarian company's year end beside its figures
 * (Inflect Business P35.3): the yearly inventory count, and where the owner
 * sends the year's result. Pure and client-safe.
 *
 * STATUS: NOT_REVIEWED. The count is read from articles 26 to 28 of the
 * Accountancy Act and the small company's exemption from article 28; an
 * accountant has confirmed neither the areas nor the limit.
 */
export const INVENTORY_KINDS = ['COUNTED', 'EXEMPT_SMALL'] as const;
export type InventoryKind = (typeof INVENTORY_KINDS)[number];

/** What a count covers: everything the balance sheet says the company has and owes. */
export const INVENTORY_AREAS = ['FIXED_ASSETS', 'STOCK', 'CASH', 'BANK', 'RECEIVABLES', 'PAYABLES', 'OTHER'] as const;
export type InventoryArea = (typeof INVENTORY_AREAS)[number];

/** The count agreed with the books, they were put right by an amount, or the company holds none. */
export const INVENTORY_OUTCOMES = ['AGREES', 'ADJUSTED', 'NOTHING_HELD'] as const;
export type InventoryOutcome = (typeof INVENTORY_OUTCOMES)[number];

export interface InventoryAreaResult {
    readonly area: InventoryArea;
    readonly outcome: InventoryOutcome;
    /** By how much the books were put right, minor units; below zero when less was found. */
    readonly adjustedMinor: string | null;
}

/** A company selling no more than this in the year owes no yearly count (euro cents). */
export const INVENTORY_EXEMPT_SALES_MINOR = 13_000_000;
/** The first year kept here in euro, and so the first one that limit is read for. */
export const INVENTORY_FROM_YEAR = 2026;

export const inventoryExempt = (netSalesMinor: bigint): boolean => netSalesMinor <= BigInt(INVENTORY_EXEMPT_SALES_MINOR);

const MINOR = /^-?(0|[1-9][0-9]{0,14})$/;

/** Every area once and in this list's order, or the first one that is wrong. */
export function inventoryAreas(given: readonly { readonly area: unknown; readonly outcome: unknown; readonly adjustedMinor?: unknown }[]): InventoryAreaResult[] | { readonly wrong: string } {
    const out: InventoryAreaResult[] = [];
    for (const area of INVENTORY_AREAS) {
        const found = given.filter((g) => g.area === area);
        const outcome = INVENTORY_OUTCOMES.find((o) => o === found[0]?.outcome);
        if (found.length !== 1 || !outcome) return { wrong: area };
        const adjusted = found[0].adjustedMinor ?? null;
        if (outcome !== 'ADJUSTED') {
            if (adjusted !== null) return { wrong: area };
            out.push({ area, outcome, adjustedMinor: null });
            continue;
        }
        if (typeof adjusted !== 'string' || !MINOR.test(adjusted) || adjusted === '0' || adjusted === '-0') return { wrong: area };
        out.push({ area, outcome, adjustedMinor: adjusted });
    }
    return given.length === INVENTORY_AREAS.length ? out : { wrong: 'areas' };
}

// ─── The owner's decision on the result ───────────────────────────────────

export const PROFIT_ALLOCATIONS = ['DIVIDEND', 'RESERVES', 'COVER_LOSSES', 'RETAINED'] as const;
export const LOSS_ALLOCATIONS = ['CARRIED_FORWARD', 'FROM_RESERVES', 'FROM_PROFITS', 'OWNER_CONTRIBUTION'] as const;
export type AllocationCode = (typeof PROFIT_ALLOCATIONS)[number] | (typeof LOSS_ALLOCATIONS)[number];
export interface ResultAllocation { readonly code: AllocationCode; readonly minor: string }

/** Where a result of this sign may go; nowhere when there is none. */
export function allocationsFor(resultMinor: bigint): readonly AllocationCode[] {
    return resultMinor > BigInt(0) ? PROFIT_ALLOCATIONS : resultMinor < BigInt(0) ? LOSS_ALLOCATIONS : [];
}

export type AllocationCheck = { readonly ok: readonly ResultAllocation[] } | { readonly wrong: 'CODE' | 'AMOUNT' | 'TOTAL'; readonly leftMinor: string };

/** The parts add up to the whole result, each place named once. Amounts are above zero for a loss as well. */
export function checkAllocations(resultMinor: bigint, given: readonly { readonly code: unknown; readonly minor: unknown }[]): AllocationCheck {
    const whole = resultMinor < BigInt(0) ? -resultMinor : resultMinor;
    const allowed = allocationsFor(resultMinor);
    const out: ResultAllocation[] = [];
    let left = whole;
    for (const g of given) {
        const code = allowed.find((c) => c === g.code);
        if (!code || out.some((o) => o.code === code)) return { wrong: 'CODE', leftMinor: left.toString() };
        if (typeof g.minor !== 'string' || !/^[1-9][0-9]{0,14}$/.test(g.minor)) return { wrong: 'AMOUNT', leftMinor: left.toString() };
        out.push({ code, minor: g.minor });
        left -= BigInt(g.minor);
    }
    return left === BigInt(0) ? { ok: out } : { wrong: 'TOTAL', leftMinor: left.toString() };
}
