"use client";

import { X } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";

import { truncate } from "@/lib/text-utils";
import { cn } from "@inflect/ui/lib/cn";

import { AnimatedSizeContainer } from "../animated-size-container";
import { useKeyboardShortcut } from "../hooks";
import { Popover } from "../popover";
import { FILTER_PILL_FRAME } from "./filter-chip";
import { FilterGlyph, FilterOptionMenu } from "./filter-option-menu";
import { FilterRangePanel, leaveRangeBox } from "./filter-range-panel";
import { storageToDraft } from "./filter-range-utils";
import { hasAppliedRange, isSingleSelect } from "./filter-select-utils";
import {
    normalizeActiveFilter,
    parseRangeToken,
    type ActiveFilter,
    type ActiveFilterInput,
    type Filter,
    type FilterOption,
} from "./types";

type Value = FilterOption["value"];

export interface FilterListProps {
    filters: Filter[];
    activeFilters?: ActiveFilterInput[];
    /** Without it a pill can only take values away. */
    onSelect?: (key: string, value: Value | Value[]) => void;
    onRemove: (key: string, value: Value) => void;
    /** Takes a whole filter away at once. Without it its values go one by one. */
    onRemoveFilter?: (key: string) => void;
    onRemoveAll: () => void;
    /** A text is searched for beside the filters: Escape takes it away too, also when it is all there is. */
    hasSearch?: boolean;
}

/** A longer value is cut here; the menu under it shows the whole name. */
const VALUE_LENGTH = 30;

/**
 * How long a pill waits for options that are being loaded. After it the value
 * shows as it is stored: some filters never get options, and a value nobody
 * can read says less than a raw one.
 */
const OPTIONS_WAIT_MS = 1000;

// The row hides what does not fit while it grows, so a ring has to be inside.
const SEGMENT_BUTTON = cn(
    "flex items-center transition-colors enabled:hover:bg-bg-muted motion-reduce:transition-none",
    "outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
);

function PillText({ text }: { text: string }) {
    return <span className="min-w-0 truncate">{text}</span>;
}

/** Holds the place of a value's name for a while, then shows the value itself. */
function UnnamedValue({ value, loading }: { value: Value; loading: string }) {
    const [waited, setWaited] = useState(false);
    useEffect(() => {
        const timer = setTimeout(() => setWaited(true), OPTIONS_WAIT_MS);
        return () => clearTimeout(timer);
    }, []);

    if (waited) return <PillText text={truncate(String(value), VALUE_LENGTH) ?? ""} />;
    return (
        <span className="h-4 w-12 animate-pulse rounded bg-bg-muted motion-reduce:animate-none">
            <span className="sr-only">{loading}</span>
        </span>
    );
}

/** Both ends of a range. `open` has the words for an end that has no bound. */
function rangeText(filter: Filter, token: string, open: { min: string; max: string }): string {
    if (filter.formatRangePillLabel) return filter.formatRangePillLabel(token);

    const { min, max } = parseRangeToken(token);
    const shown = (bound: number) =>
        filter.formatRangeBound?.(bound) ?? storageToDraft(bound, filter.rangeDisplayScale ?? 1);
    return `${min === undefined ? open.min : shown(min)} – ${max === undefined ? open.max : shown(max)}`;
}

/** What a filter is set to: the name of one value, or how many there are. */
function ValueText({
    filter,
    values,
    several,
    loading,
}: {
    filter: Filter;
    values: Value[];
    /** "3 values", where the page has no word of its own for them. */
    several: string;
    loading: string;
}) {
    // An address may hold a value in other capitals than the option has.
    const optionOf = (value: Value) =>
        filter.options?.find((option) => String(option.value).toLowerCase() === String(value).toLowerCase());

    if (values.length > 1) {
        const icons = values.map((value) => optionOf(value)?.icon).filter(Boolean);
        return (
            <>
                {icons.slice(0, 3).map((icon, at) => (
                    <FilterGlyph key={at} icon={icon} />
                ))}
                <PillText text={filter.labelPlural ? `${values.length} ${filter.labelPlural}` : several} />
            </>
        );
    }

    const [value = ""] = values;
    const option = optionOf(value);
    const name =
        option?.displayLabel ?? option?.label ?? filter.getOptionLabel?.(value, { key: filter.key, option });
    if (name === undefined && filter.options === null) return <UnnamedValue value={value} loading={loading} />;
    return (
        <>
            {option?.icon && <FilterGlyph icon={option.icon} />}
            <PillText text={truncate(name ?? String(value), VALUE_LENGTH) ?? ""} />
        </>
    );
}

function Pill({
    filter,
    active,
    onSelect,
    onRemove,
    onRemoveFilter,
}: { filter: Filter; active: ActiveFilter } & Pick<FilterListProps, "onSelect" | "onRemove" | "onRemoveFilter">) {
    const tPill = useTranslations("ui.filterList");
    const tCommon = useTranslations("common.ui");
    const [isOpen, setIsOpen] = useState(false);
    const close = () => setIsOpen(false);

    const { key, values, operator } = active;
    const isRange = filter.type === "range";
    const token = String(values[0]);

    const removeFilter = () => {
        if (onRemoveFilter) onRemoveFilter(key);
        else values.forEach((value) => onRemove(key, value));
    };
    const chooseValue = (value: Value) => {
        if (values.includes(value)) onRemove(key, value);
        else onSelect?.(key, value);
        if (isSingleSelect(filter)) close();
    };

    return (
        <motion.div
            data-testid={`filter-pill-${key}`}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            className={cn(FILTER_PILL_FRAME, "pointer-coarse:min-h-11")}
        >
            <span className="flex max-w-44 shrink-0 items-center gap-2.5 px-3 py-2">
                <FilterGlyph icon={filter.icon} />
                <span className="min-w-0 break-words">{filter.label}</span>
            </span>
            <span className="flex shrink-0 items-center px-3 py-2 text-content-muted">
                {operator === "IS_NOT" || operator === "IS_NOT_ONE_OF" ? tPill("operatorIsNot") : tPill("operatorIs")}
            </span>
            <Popover
                openPopover={isOpen}
                setOpenPopover={(opens) => {
                    if (!opens) leaveRangeBox();
                    setIsOpen(opens);
                }}
                onEscapeKeyDown={(event) => {
                    // Used up here, so that the page does not clear its filters.
                    event.preventDefault();
                    close();
                }}
                align="start"
                contentLabel={filter.label}
                popoverContentClassName="max-w-[calc(100vw-1rem)]"
                content={
                    isRange ? (
                        <FilterRangePanel
                            filter={filter}
                            activeToken={token}
                            onApply={(next) => (hasAppliedRange(next) ? onSelect?.(key, next) : removeFilter())}
                            onBack={close}
                            onClear={removeFilter}
                            onCloseOuter={close}
                        />
                    ) : (
                        <FilterOptionMenu
                            filter={filter}
                            isOn={(value) => values.includes(value)}
                            onChoose={chooseValue}
                            onLeave={close}
                            chosenFirst
                        />
                    )
                }
            >
                <button
                    type="button"
                    // Nothing to choose from: free text is changed in the picker.
                    disabled={!isRange && !filter.options?.length}
                    className={cn(SEGMENT_BUTTON, "min-w-0 gap-tight px-3 py-2")}
                >
                    {isRange ? (
                        <PillText text={rangeText(filter, token, { min: tCommon("noMin"), max: tCommon("noMax") })} />
                    ) : (
                        <ValueText
                            filter={filter}
                            values={values}
                            several={tPill("severalValues", { count: values.length })}
                            loading={tCommon("loading")}
                        />
                    )}
                </button>
            </Popover>
            <button
                type="button"
                aria-label={tPill("removeFilter", { label: filter.label })}
                onClick={removeFilter}
                className={cn(
                    SEGMENT_BUTTON,
                    "shrink-0 justify-center rounded-r-lg px-2.5 text-content-muted pointer-coarse:min-w-11",
                )}
            >
                <X className="size-4" aria-hidden="true" />
            </button>
        </motion.div>
    );
}

/** The filters that are on, each in a pill that can change or remove it. */
export function FilterList({
    filters,
    activeFilters = [],
    onSelect,
    onRemove,
    onRemoveFilter,
    onRemoveAll,
    hasSearch = false,
}: FilterListProps) {
    const t = useTranslations("ui.filterList");

    const pills: { filter: Filter; active: ActiveFilter }[] = [];
    const unknownKeys: string[] = [];
    for (const active of activeFilters.map(normalizeActiveFilter)) {
        const filter = filters.find(({ key }) => key === active.key);
        if (!filter) unknownKeys.push(active.key);
        else if (active.values.length > 0) pills.push({ filter, active });
    }

    const unknown = unknownKeys.join(", ");
    useEffect(() => {
        if (unknown) console.error(`Filter.List: no definition for the active filter ${unknown}`);
    }, [unknown]);

    useKeyboardShortcut("Escape", () => onRemoveAll(), {
        // A selection in the table and anything that is open come first.
        priority: 1,
        enabled: pills.length > 0 || hasSearch,
        description: t("shortcutClearAll"),
    });

    return (
        <AnimatedSizeContainer height className="w-full">
            <div className="flex w-full flex-wrap items-center gap-tight sm:flex-nowrap">
                <div className="flex min-w-0 max-w-full flex-wrap items-center gap-tight">
                    {/* The pills a page opens with are simply there. */}
                    <AnimatePresence initial={false}>
                        {pills.map(({ filter, active }) => (
                            <Pill
                                key={filter.key}
                                filter={filter}
                                active={active}
                                onSelect={onSelect}
                                onRemove={onRemove}
                                onRemoveFilter={onRemoveFilter}
                            />
                        ))}
                    </AnimatePresence>
                </div>
                {pills.length > 0 && (
                    <button
                        type="button"
                        data-testid="filter-list-clear"
                        onClick={() => onRemoveAll()}
                        className={cn(
                            "flex h-9 shrink-0 items-center gap-tight whitespace-nowrap rounded-lg px-3 text-sm text-content-muted",
                            "transition hover:bg-bg-muted hover:text-content-emphasis pointer-coarse:min-h-11",
                            "outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                            "motion-safe:active:scale-[0.98] motion-reduce:transition-none",
                        )}
                    >
                        {t("clearFilters")}
                        {/* Read out too: a page's own "Clear filters" button is another one. */}
                        <kbd className="rounded border border-border-subtle px-1.5 text-xs text-content-subtle pointer-coarse:hidden">
                            ESC
                        </kbd>
                    </button>
                )}
            </div>
        </AnimatedSizeContainer>
    );
}
