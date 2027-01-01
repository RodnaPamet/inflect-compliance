/**
 * THE INVENTORY REGISTER (Infleqt Audit 7a): how the items of a stock list are
 * searched, filtered and ordered, and what a figure of one may say.
 *
 * Codes are ordered and searched in BYTE order. The database's own order differs
 * between servers, and a page read in one order with the last code of another
 * would leave items out.
 *
 * Pure.
 */
import { figure, type Figure } from '@/lib/audit-datasets/summary-reading';
import { canonicalText, fromMillionths, toMillionths } from '@/lib/audit-datasets/kinds';

export const REGISTER_PAGE = 50;
/** Largest value first is read by counting from the top; this far, and then the search has to be narrower. */
export const REGISTER_BY_VALUE_MAX = 10_000;
export const REGISTER_SEARCH_MAX = 100;
/** A name is searched for from this many letters. */
export const REGISTER_NAME_MIN = 3;
/** A list this long is not searched by name while a person types: a rare word reads every item, 2 seconds at a million. */
export const REGISTER_NAMES_WHILE_TYPING_MAX = 200_000;
export const REGISTER_GROUPS_SHOWN = 500;
/** Lines of one item shown on its sheet. */
export const REGISTER_ITEM_LINES = 50;
/** How long one read of the register may take before it is stopped by name. */
export const REGISTER_READ_TIMEOUT_MS = 15_000;

export const REGISTER_LOOKS = ['COST_MISSING', 'ZERO_QUANTITY', 'BELOW_ZERO', 'SEVERAL_UNITS'] as const;
export type RegisterLook = (typeof REGISTER_LOOKS)[number];
export const REGISTER_ORDERS = ['code', 'value'] as const;
export type RegisterOrder = (typeof REGISTER_ORDERS)[number];

/**
 * The group filter's choice, in the address and to the server: `=Tyres`, or `none`
 * for items without one. A group may be called anything, `none` too. Encoded,
 * because the address keeps its choices apart with a comma.
 */
export const WITHOUT_GROUP = 'none';
export const groupChoice = (group: string | null) => (group === null ? WITHOUT_GROUP : `=${encodeURIComponent(group)}`);
/** Undefined: no such choice. */
export function readGroupChoice(choice: string): string | null | undefined {
    if (choice === WITHOUT_GROUP) return null;
    if (!choice.startsWith('=') || choice.length === 1) return undefined;
    try {
        return decodeURIComponent(choice.slice(1));
    } catch {
        return undefined;
    }
}

/** Above every character, so `[text, text + this)` is every code that begins with `text`. */
const LAST = '\u{10FFFF}';

/** What the search looks for: codes that begin with one of these, and names that hold `name`. */
export interface RegisterSearch {
    codes: Array<{ from: string; below: string }>;
    name: string | null;
}

/** Null: nothing was typed. */
export function readSearch(typed: string | undefined): RegisterSearch | null {
    const text = canonicalText(typed ?? '');
    if (text === '') return null;
    return {
        // As typed and in capitals: a code is written in capitals far more often than it is typed so.
        codes: [...new Set([text, text.toUpperCase()])].map((from) => ({ from, below: from + LAST })),
        name: [...text].length >= REGISTER_NAME_MIN ? text : null,
    };
}

/** Letters that look the same in the two alphabets, each at one place in both. */
const LATIN = 'ABCEHKMOPTXYaceopxyk';
const CYRILLIC = 'АВСЕНКМОРТХУасеорхук';
const written = (text: string, from: string, to: string) => [...text].map((letter) => (from.includes(letter) ? to[from.indexOf(letter)]! : letter)).join('');

/**
 * The same code in the letters of the other alphabet: `A-1001` typed in Latin
 * where the client wrote a Cyrillic `А`. Asked only when nothing begins with what
 * was typed. Null: no other way to write it.
 */
export function lookAlikeSearch(typed: string | undefined): RegisterSearch | null {
    const own = readSearch(typed);
    if (own === null) return null;
    const known = new Set(own.codes.map(({ from }) => from));
    const others = own.codes.flatMap(({ from }) => [written(from, LATIN, CYRILLIC), written(from, CYRILLIC, LATIN)]).filter((from) => !known.has(from));
    return others.length === 0 ? null : { codes: [...new Set(others)].map((from) => ({ from, below: from + LAST })), name: null };
}

/** One item, as it is stored. Amounts are decimal text. */
export interface StoredItem {
    itemCode: string;
    itemName: string | null;
    productGroup: string | null;
    unit: string | null;
    unitVariants: number;
    rowCount: number;
    quantity: string | null;
    quantityRows: number | null;
    value: string | null;
    valueRows: number | null;
}

/** One item, as it is shown. */
export interface RegisterItem {
    code: string;
    name: string | null;
    group: string | null;
    unit: string | null;
    /** Its lines name more than one unit, so its quantity adds pieces to boxes. */
    severalUnits: boolean;
    lines: number;
    quantity: Figure;
    value: Figure;
    /** Its value divided by its quantity. Null where the list cannot say (`whyNoUnitCost`). */
    unitCost: string | null;
    /** What the register's filters find in it, in their order: what a finding can be raised about (7f). */
    looks: RegisterLook[];
}

const MILLION = BigInt(1_000_000);
const ZERO = BigInt(0);

/** Value by quantity, to 6 decimals, half away from zero. Shown only: nothing is worked out from it. */
export function costPerPiece(value: string, quantity: string): string | null {
    const [worth, pieces] = [toMillionths(value), toMillionths(quantity)];
    if (pieces <= ZERO) return null;
    const size = (((worth < ZERO ? -worth : worth) * MILLION * BigInt(2) + pieces) / (pieces * BigInt(2)));
    return fromMillionths(worth < ZERO ? -size : size);
}

export function toRegisterItem(item: StoredItem): RegisterItem {
    const severalUnits = item.unitVariants > 1;
    const quantity = figure(item.quantity, item.quantityRows, item.rowCount);
    const value = figure(item.value, item.valueRows, item.rowCount);
    return {
        code: item.itemCode,
        name: item.itemName,
        group: item.productGroup,
        unit: item.unit,
        severalUnits,
        lines: item.rowCount,
        quantity,
        value,
        unitCost: value.whole && quantity.whole && !severalUnits ? costPerPiece(value.value!, quantity.value!) : null,
        looks: looksOf(item),
    };
}

/** The register's looks an item shows, as `AuditInventoryReadRepository` filters by them. */
export function looksOf(item: Pick<StoredItem, 'valueRows' | 'rowCount' | 'quantity' | 'value' | 'unitVariants'>): RegisterLook[] {
    const below = (text: string | null) => text !== null && toMillionths(text) < ZERO;
    const shows: Record<RegisterLook, boolean> = {
        // `IS DISTINCT FROM`: no row with a value is not every row.
        COST_MISSING: item.valueRows === null || Number(item.valueRows) !== Number(item.rowCount),
        ZERO_QUANTITY: item.quantity !== null && toMillionths(item.quantity) === ZERO,
        BELOW_ZERO: below(item.quantity) || below(item.value),
        SEVERAL_UNITS: Number(item.unitVariants) > 1,
    };
    return REGISTER_LOOKS.filter((look) => shows[look]);
}

/** Why an item has no average cost. */
export type NoUnitCost = 'SEVERAL_UNITS' | 'VALUE_NOT_WHOLE' | 'QUANTITY_NOT_ABOVE_ZERO';
export function whyNoUnitCost(item: Pick<RegisterItem, 'unitCost' | 'severalUnits' | 'value'>): NoUnitCost | null {
    if (item.unitCost !== null) return null;
    if (item.severalUnits) return 'SEVERAL_UNITS';
    return item.value.whole ? 'QUANTITY_NOT_ABOVE_ZERO' : 'VALUE_NOT_WHOLE';
}
