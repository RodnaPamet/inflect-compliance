"use client";

import { Command } from "cmdk";
import { ChevronDown, ListFilter } from "lucide-react";
import { useTranslations } from "next-intl";
import { Fragment, useRef, useState, type ReactNode, type RefObject } from "react";

import { cn } from "@inflect/ui/lib/cn";

import { AnimatedSizeContainer } from "../animated-size-container";
import { HIT_AREA_CLASS } from "../hit-area";
import { useKeyboardShortcut, useMediaQuery } from "../hooks";
import { Popover } from "../popover";
import {
    FilterGlyph,
    FilterOptionMenu,
    MENU_LIST,
    MENU_ROW,
    MenuBox,
    MenuLine,
    foundBy,
    keepFocus,
} from "./filter-option-menu";
import { FilterRangePanel, leaveRangeBox } from "./filter-range-panel";
import { FilterScroll } from "./filter-scroll";
import { activeRangeTokenFor, hasAppliedRange, isOptionSelectedIn, isSingleSelect } from "./filter-select-utils";
import { parseRangeToken, type ActiveFilterInput, type Filter, type FilterOption } from "./types";

type Value = FilterOption["value"];

export interface FilterSelectProps {
    filters: Filter[];
    activeFilters?: ActiveFilterInput[];
    onSelect: (key: string, value: Value | Value[]) => void;
    onRemove: (key: string, value: Value) => void;
    onRemoveFilter?: (key: string) => void;
    /** With it the first box searches the page, and all filters stay listed. */
    searchPlaceholder?: string;
    /** The search the page is showing now. */
    searchValue?: string;
    /** Gets each change of the page search. The page may wait for a pause. */
    onSearchChange?: (text: string) => void;
    /** The person is done typing: what `onSearchChange` got last counts now. */
    onSearchCommit?: () => void;
    /** The id of the element around the box that searches the page. */
    searchId?: string;
    /** The region in which the F key opens the picker. Without it the key does nothing. */
    hostRef?: RefObject<HTMLElement | null>;
    /** The button's label, "Filter" without it. */
    children?: ReactNode;
    className?: string;
}

interface PageSearch {
    id?: string;
    text: string;
    placeholder: string;
    onText: (text: string) => void;
}

/** The first level: a box, and the filters to choose from. */
function FilterMenu({
    filters,
    search,
    onChoose,
    onClose,
    autoFocus,
}: {
    filters: Filter[];
    /** Without it the box narrows the filters instead. */
    search?: PageSearch;
    onChoose: (filter: Filter, room: { width: number; height: number }) => void;
    onClose: () => void;
    autoFocus: boolean;
}) {
    const tMenu = useTranslations("common.ui");
    const list = useRef<HTMLDivElement>(null);
    const [narrowing, setNarrowing] = useState("");
    const [searched, setSearched] = useState(false);

    const placeholder = search?.placeholder ?? `${tMenu("filter")}…`;
    const shown = search ? filters : foundBy(narrowing, filters, ({ label }) => [label]);

    const handleText = (text: string) => {
        if (!search) return setNarrowing(text);
        setSearched(true);
        search.onText(text);
    };

    const choose = (filter: Filter) => {
        const { offsetWidth: width = 0, offsetHeight: height = 0 } = list.current ?? {};
        onChoose(filter, { width, height });
    };

    return (
        <Command label={placeholder} shouldFilter={false} loop>
            <div id={search?.id}>
                <MenuBox
                    text={search?.text ?? narrowing}
                    onText={handleText}
                    onLeave={onClose}
                    placeholder={placeholder}
                    autoFocus={autoFocus}
                    hint={
                        <kbd
                            aria-hidden="true"
                            className="hidden shrink-0 rounded border border-border-subtle px-1.5 text-xs text-content-subtle md:block"
                        >
                            F
                        </kbd>
                    }
                />
            </div>
            <FilterScroll ref={list}>
                <div className={MENU_LIST}>
                    {/* Unnamed, cmdk calls the list "Suggestions", in English. */}
                    <Command.List label={tMenu("filter")} onMouseDown={keepFocus}>
                        {search && searched && (
                            // Typing marks the first row, and Enter picks the
                            // marked one. That has to be the search itself, not
                            // the first filter. The box shows it already.
                            <Command.Item value="search" onSelect={onClose} className="sr-only">
                                {search.text || placeholder}
                            </Command.Item>
                        )}
                        {shown.map((filter) => (
                            <Fragment key={filter.key}>
                                <Command.Item
                                    value={`filter ${filter.key}`}
                                    onSelect={() => choose(filter)}
                                    className={MENU_ROW}
                                >
                                    <FilterGlyph icon={filter.icon} />
                                    <span className="flex-1 break-words">{filter.label}</span>
                                </Command.Item>
                                {filter.separatorAfter && <MenuLine />}
                            </Fragment>
                        ))}
                    </Command.List>
                    {shown.length === 0 && (
                        <p role="status" className="px-3 py-2 text-sm text-content-muted">
                            {tMenu("noResults")}
                        </p>
                    )}
                </div>
            </FilterScroll>
        </Command>
    );
}

/** The button of a filter bar, and the menu in which filters are set. */
export function FilterSelect({
    filters,
    activeFilters = [],
    onSelect,
    onRemove,
    onRemoveFilter,
    searchPlaceholder,
    searchValue = "",
    onSearchChange,
    onSearchCommit,
    searchId,
    hostRef,
    children,
    className,
}: FilterSelectProps) {
    const t = useTranslations("common.ui");
    const tShortcut = useTranslations("shortcutDescriptions");
    const { isMobile } = useMediaQuery();
    const nowhere = useRef<HTMLElement>(null);

    const [isOpen, setIsOpen] = useState(false);
    // The filter whose options are shown, and the room its spinner may take.
    const [level, setLevel] = useState<{ key: string; room: { width: number; height: number } } | null>(null);
    // The box of the level before went away with the focus in it. A popover
    // that opens is given the focus, or on a phone no focus, by itself.
    const [levelChanged, setLevelChanged] = useState(false);
    const autoFocus = levelChanged && !isMobile;

    // What was typed and is not the page's search yet.
    const [draft, setDraft] = useState<string | null>(null);
    const [seenSearch, setSeenSearch] = useState(searchValue);
    if (seenSearch !== searchValue) {
        setSeenSearch(searchValue);
        setDraft(null);
    }
    const search = draft ?? searchValue;

    const open = () => {
        setLevel(null);
        setLevelChanged(false);
        setIsOpen(true);
    };
    const close = () => {
        onSearchCommit?.();
        setIsOpen(false);
    };

    useKeyboardShortcut("f", open, {
        enabled: !isOpen,
        within: hostRef ?? nowhere,
        description: tShortcut("openFilters"),
    });

    const chosen = filters.find(({ key }) => key === level?.key);
    const rangeToken = activeRangeTokenFor(chosen, activeFilters);
    const range = parseRangeToken(rangeToken);
    const rangeComplete = range.min !== undefined && range.max !== undefined;

    const goBack = () => {
        setLevel(null);
        setLevelChanged(true);
    };
    const stepBack = () => (chosen && !rangeComplete ? goBack() : close());

    const searchPage = (text: string) => {
        if (text === search) return;
        setDraft(text);
        onSearchChange?.(text);
    };

    const chooseValue = (filter: Filter, value: Value) => {
        if (isOptionSelectedIn(activeFilters, filter.key, value)) onRemove(filter.key, value);
        else onSelect(filter.key, value);
        if (isSingleSelect(filter)) close();
    };

    const clearRange = (filter: Filter) => {
        if (onRemoveFilter) onRemoveFilter(filter.key);
        else if (rangeToken !== undefined) onRemove(filter.key, rangeToken);
    };

    const menu = () => {
        if (!chosen) {
            return (
                <FilterMenu
                    filters={filters.filter(({ offered }) => offered !== false)}
                    search={
                        searchPlaceholder === undefined
                            ? undefined
                            : { id: searchId, text: search, placeholder: searchPlaceholder, onText: searchPage }
                    }
                    onChoose={({ key }, room) => {
                        setLevel({ key, room });
                        setLevelChanged(true);
                    }}
                    onClose={close}
                    autoFocus={autoFocus}
                />
            );
        }
        if (chosen.type === "range") {
            return (
                <FilterRangePanel
                    filter={chosen}
                    activeToken={rangeToken}
                    onApply={(token) =>
                        hasAppliedRange(token) ? onSelect(chosen.key, token) : clearRange(chosen)
                    }
                    onBack={goBack}
                    onClear={hasAppliedRange(rangeToken) ? () => clearRange(chosen) : undefined}
                    onCloseOuter={close}
                />
            );
        }
        return (
            <FilterOptionMenu
                key={chosen.key}
                filter={chosen}
                isOn={(value) => isOptionSelectedIn(activeFilters, chosen.key, value)}
                onChoose={(value) => chooseValue(chosen, value)}
                onLeave={goBack}
                autoFocus={autoFocus}
                room={level?.room}
            />
        );
    };

    const count = activeFilters.length + (searchValue === "" ? 0 : 1);

    return (
        <Popover
            openPopover={isOpen}
            setOpenPopover={(opens) => {
                if (opens) return open();
                leaveRangeBox();
                close();
            }}
            onEscapeKeyDown={(event) => {
                // The key is used up here: the page must not clear its filters too.
                event.preventDefault();
                stepBack();
            }}
            align="start"
            contentLabel={t("filter")}
            popoverContentClassName="max-w-[calc(100vw-1rem)]"
            content={
                <AnimatedSizeContainer width={!isMobile} height>
                    {menu()}
                </AnimatedSizeContainer>
            }
        >
            <button
                type="button"
                data-filter-trigger
                aria-keyshortcuts="F"
                className={cn(
                    "relative",
                    HIT_AREA_CLASS,
                    "flex h-10 max-w-full items-center gap-tight rounded-lg border border-border-default bg-bg-default px-3",
                    "text-sm text-content-emphasis transition hover:bg-bg-muted pointer-coarse:min-h-11",
                    "outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    "motion-safe:active:scale-[0.98] motion-reduce:transition-none",
                    className,
                )}
            >
                <ListFilter aria-hidden="true" className="size-4 shrink-0" />
                {/* The label gives way, not the button: a button that cuts its overflow loses its corners. */}
                <span className="min-w-0 truncate">{children ?? t("filter")}</span>
                {count > 0 ? (
                    <span className="flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full bg-brand-emphasis px-1 text-xs tabular-nums text-content-inverted">
                        {count}
                    </span>
                ) : (
                    <>
                        <kbd
                            data-filter-shortcut-hint
                            aria-hidden="true"
                            className="hidden shrink-0 rounded border border-border-subtle px-1.5 text-xs text-content-subtle md:block"
                        >
                            F
                        </kbd>
                        <ChevronDown
                            aria-hidden="true"
                            className={cn(
                                "size-4 shrink-0 text-content-muted transition-transform motion-reduce:transition-none",
                                isOpen && "rotate-180",
                            )}
                        />
                    </>
                )}
            </button>
        </Popover>
    );
}
