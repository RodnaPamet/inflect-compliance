/**
 * The shapes the filter bar works with, and the two small formats a filter is
 * stored in. Nothing here needs React at run time: node tests load this file.
 */

import type { ReactNode } from "react";

import type { Icon } from "../icons/icon-type";

/** A Lucide icon or any other SVG component, or a node that is already drawn. */
export type FilterIcon = Icon | ReactNode;

export type FilterOperator = "IS" | "IS_NOT" | "IS_ONE_OF" | "IS_NOT_ONE_OF";

/** What "clear" means for a filter. Pages set it; no component reads it yet. */
export type FilterResetBehavior = "clearable" | "sticky" | "resetsToDefault";

export interface FilterOption {
    /** What the address and the server get. */
    value: string | number;
    /** What the lists of options show. */
    label: string;
    /** A shorter name for the pill, where `label` carries more than a pill has room for. */
    displayLabel?: string;
    icon?: FilterIcon;
    /** Shown at the end of the option's row, a count for example. */
    right?: ReactNode;
    /** More words the option is found by, such as its stored text beside a translated label. */
    keywords?: string[];
}

export interface Filter {
    key: string;
    icon: FilterIcon;
    label: string;
    /** Said after the number of chosen values. Without it the pill says "3 values". */
    labelPlural?: string;
    /** `null`: they are still being loaded. An empty list: any typed text is a value. */
    options: FilterOption[] | null;
    /** A `range` has two bounds instead of options, stored as a range token. */
    type?: "default" | "range";
    /** Several values can be on at once. */
    multiple?: boolean;
    /** Only one value at a time, also where `multiple` is set. */
    singleSelect?: boolean;
    /** `false` where the options are narrowed elsewhere, so that all of them show. */
    shouldFilter?: boolean;
    /** Draws a line under the filter in the picker. */
    separatorAfter?: boolean;
    /** False: only the page itself turns it on, say by a press on a chart, and the picker does not offer it. */
    offered?: boolean;
    /** The pill's text for a value, where the options have none for it. */
    getOptionLabel?: (value: FilterOption["value"], about: { key: string; option?: FilterOption }) => string;

    // Set by pages, read by no component.
    description?: string;
    group?: string;
    resetBehavior?: FilterResetBehavior;

    // Only for a `range`.
    /** One bound as the pill shows it. */
    formatRangeBound?: (bound: number) => string;
    /** The whole pill, from the token. */
    formatRangePillLabel?: (token: string) => string;
    /** How many stored units one shown unit is: 100 shows a stored 550 as 5.5. */
    rangeDisplayScale?: number;
    /** How far an arrow key moves a bound, in shown units. */
    rangeNumberStep?: number;
    /** Reads a typed bound as a stored one, instead of the scale. */
    parseRangeInput?: (typed: string) => number;
}

/** A filter that is on, with its values. */
export interface ActiveFilter {
    key: string;
    values: FilterOption["value"][];
    operator: FilterOperator;
}

export interface LegacyActiveFilterSingular {
    key: string;
    value: FilterOption["value"];
}

export interface LegacyActiveFilterPlural {
    key: string;
    values: FilterOption["value"][];
}

export type ActiveFilterInput = ActiveFilter | LegacyActiveFilterSingular | LegacyActiveFilterPlural;

/** An active filter whose key and values are known to the compiler. */
export interface TypedActiveFilter<K extends string, V extends PersistableFilterValue> {
    key: K;
    values: V[];
    operator: FilterOperator;
}

/** An option whose value is known to the compiler. */
export type TypedFilterOption<V extends FilterOption["value"]> = Omit<FilterOption, "value"> & { value: V };

/** What can be kept in an address. */
export type PersistableFilterValue = string | number | boolean;

/** Writes a value into an address and reads it back; `null` is a text that stands for none. */
export interface FilterValueCodec<V> {
    encode: (value: V) => string;
    decode: (raw: string) => V | null;
}

/** One shape for the three an active filter may arrive in. */
export function normalizeActiveFilter(input: ActiveFilterInput): ActiveFilter {
    if ("values" in input && input.values) {
        if ("operator" in input && input.operator) return input;
        return { key: input.key, values: input.values, operator: input.values.length > 1 ? "IS_ONE_OF" : "IS" };
    }
    const values = "value" in input && input.value !== undefined ? [input.value] : [];
    return { key: input.key, values, operator: "IS" };
}

function boundIn(side: string | undefined): number | undefined {
    if (!side?.trim()) return undefined;
    const bound = Number(side);
    return Number.isFinite(bound) ? bound : undefined;
}

/** The bounds in `"min|max"`. A side that is empty or no number is left out. */
export function parseRangeToken(token?: string | null): { min?: number; max?: number } {
    const [first, second] = (token ?? "").split("|");
    const min = boundIn(first);
    const max = boundIn(second);
    return { ...(min === undefined ? {} : { min }), ...(max === undefined ? {} : { max }) };
}

/** `"min|max"` in whole numbers, `"|"` for no bound at all. */
export function encodeRangeToken(min?: number, max?: number): string {
    const side = (bound?: number) => (bound === undefined ? "" : String(Math.trunc(bound)));
    return `${side(min)}|${side(max)}`;
}
