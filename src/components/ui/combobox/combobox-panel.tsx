"use client";

import { defaultFilter } from "cmdk";
import { useTranslations } from "next-intl";
import {
    Fragment,
    useEffect,
    useId,
    useMemo,
    useState,
    type HTMLAttributes,
    type KeyboardEvent,
    type ReactNode,
    type Ref,
} from "react";

import { cn } from "@inflect/ui/lib/cn";
import { useMediaQuery } from "@inflect/ui/components/ui/hooks/use-media-query";
import { Plus } from "@inflect/ui/components/ui/icons/glyphs/plus";
import { LoadingSpinner } from "@inflect/ui/components/ui/icons/loading-spinner";
import { AnimatedSizeContainer } from "../animated-size-container";
import { ScrollContainer } from "../scroll-container";
import type { ComboboxOption } from "./index";
import { OptionRow, ROW_CLASS } from "./option-row";
import {
    COMBOBOX_VIRTUALIZE_THRESHOLD,
    VIRTUALIZED_LIST_ID,
    VirtualizedComboboxOptions,
} from "./virtualized-options";

/** The "Create" row's place among the option values, which can be any text. */
const CREATE = Symbol("create");

type Highlight = { row: string | typeof CREATE; byPointer: boolean };

/** How much the text of the search box resembles an option; 0 is not at all. */
function scoreOf<TMeta>(option: ComboboxOption<TMeta>, search: string): number {
    const label = typeof option.label === "string" ? option.label : "";
    return defaultFilter(label, search, [option.value, ...(option.keywords ?? [])]);
}

/** The options that match, the best match first. */
function bestMatches<TMeta>(options: ComboboxOption<TMeta>[], search: string) {
    return options
        .map((option) => ({ option, score: scoreOf(option, search) }))
        .filter(({ score }) => score > 0)
        .sort((a, b) => b.score - a.score)
        .map(({ option }) => option);
}

/**
 * The whole list as it stands without a search: the options marked `first`,
 * those that were chosen when the list opened, and the rest. What is chosen
 * after that keeps its place, so no row moves under the mouse.
 */
function inOrder<TMeta>(
    options: ComboboxOption<TMeta>[],
    chosenAtOpening: ComboboxOption<TMeta>[],
    chosen: ComboboxOption<TMeta>[],
) {
    const offered = new Map(options.map((option) => [option.value, option]));
    const onTop = new Set(chosenAtOpening.map(({ value }) => value));
    const others = options.filter(({ value }) => !onTop.has(value));
    return [
        ...others.filter(({ first }) => first),
        // The words of an option can change while the list is open (#5996).
        ...chosenAtOpening.map(
            (option) =>
                offered.get(option.value) ??
                chosen.find(({ value }) => value === option.value) ??
                option,
        ),
        ...others.filter(({ first }) => !first),
        ...chosen.filter(({ value }) => !offered.has(value) && !onTop.has(value)),
    ];
}

/** The row a key moves to, out of the rows that can be picked. */
function rowAfterKey(key: string, rows: number[], current: number, wraps: boolean) {
    const at = rows.indexOf(current);
    const top = rows[0];
    const bottom = rows[rows.length - 1];
    if (key === "Home") return top;
    if (key === "End") return bottom;
    if (key === "ArrowDown") return rows[at + 1] ?? (wraps ? top : bottom);
    return at === -1 ? bottom : (rows[at - 1] ?? (wraps ? bottom : top));
}

const MOVE_KEYS = ["ArrowDown", "ArrowUp", "Home", "End"];

/**
 * What a key asks of the list; null when it is not for the list. Ctrl with N
 * and P are the arrows of a terminal, and the browser would print the page;
 * Cmd with an arrow goes to the end, as in a text on a Mac.
 */
function keyFor(event: KeyboardEvent) {
    const { key, shiftKey, ctrlKey, altKey, metaKey } = event;
    if (key === "Enter") return key;
    if (!shiftKey && !ctrlKey && !altKey && !metaKey) return key;
    if (shiftKey || altKey) return null;
    if (ctrlKey && !metaKey) return { n: "ArrowDown", p: "ArrowUp" }[key.toLowerCase()] ?? null;
    if (metaKey && !ctrlKey) return { ArrowDown: "End", ArrowUp: "Home" }[key] ?? null;
    return null;
}

/**
 * Whole class names, as Tailwind finds them by reading this file. The room
 * left on the screen counts because a phone's keyboard takes half of it; the
 * search box needs 3.5rem of that room and so does the "Create" row. A bottom
 * sheet knows no such room, hence the fallback.
 */
const LIST_HEIGHT =
    "max-h-[min(50vh,250px,calc(var(--radix-popper-available-height,100vh)-3.5rem))]";
const LIST_HEIGHT_OVER_CREATE =
    "max-h-[calc(min(50vh,250px,calc(var(--radix-popper-available-height,100vh)-3.5rem))-3.5rem)]";

export interface ComboboxPanelProps<TMeta> {
    ref?: Ref<HTMLDivElement>;
    /** Undefined while the options are loading. */
    options: ComboboxOption<TMeta>[] | undefined;
    chosen: ComboboxOption<TMeta>[];
    multiple: boolean;
    maxSelected?: number;
    onPick: (option: ComboboxOption<TMeta>) => void;
    onClose: () => void;
    search: string;
    onSearch: (search: string) => void;
    /** False when the caller searches: the options are then shown as given. */
    shouldFilter: boolean;
    hideSearch: boolean;
    searchPlaceholder: string;
    emptyState: ReactNode;
    /** What the "Create" row says; without it there is none. */
    createLabel?: (search: string) => ReactNode;
    isCreating: boolean;
    onCreate: () => void;
    listLabel: string;
    matchTriggerWidth: boolean;
    optionRight?: (option: ComboboxOption<TMeta>) => ReactNode;
    optionDescription?: (option: ComboboxOption<TMeta>) => ReactNode;
}

/**
 * What the picker shows when it is open: the search box, the options and the
 * "Create" row. It is mounted on each opening, so what it remembers is of this
 * opening only.
 *
 * It draws its own list instead of cmdk's. There, `aria-selected` is the
 * highlight, which a screen reader reads out as "chosen", and the arrow keys
 * reach neither a row outside the list nor one that is not drawn yet. Only
 * cmdk's way of comparing texts is used.
 */
export function ComboboxPanel<TMeta>({
    ref,
    options,
    chosen,
    multiple,
    maxSelected,
    onPick,
    onClose,
    search,
    onSearch,
    shouldFilter,
    hideSearch,
    searchPlaceholder,
    emptyState,
    createLabel,
    isCreating,
    onCreate,
    listLabel,
    matchTriggerWidth,
    optionRight,
    optionDescription,
}: ComboboxPanelProps<TMeta>) {
    const t = useTranslations("common.ui");
    const { isMobile } = useMediaQuery();
    const ownId = useId();
    const [chosenAtOpening] = useState(chosen);
    const [highlight, setHighlight] = useState<Highlight | null>(null);

    const loading = options === undefined;
    const ordered = useMemo(
        () => (options ? inOrder(options, chosenAtOpening, chosen) : []),
        [options, chosenAtOpening, chosen],
    );
    const shown = useMemo(() => {
        if (search === "") return ordered;
        return shouldFilter ? bestMatches(ordered, search) : (options ?? []);
    }, [ordered, options, search, shouldFilter]);

    const isLong = ordered.length > COMBOBOX_VIRTUALIZE_THRESHOLD && shown.length > 0;
    const listId = isLong ? VIRTUALIZED_LIST_ID : `${ownId}-list`;
    const createId = `${ownId}-create`;

    // Several values: only a text can be created, and what matches it shows first.
    const canCreate = createLabel !== undefined && (!multiple || (search !== "" && !loading));
    const isEmpty = !loading && shown.length === 0 && !(multiple && canCreate);

    const chosenValues = useMemo(() => new Set(chosen.map(({ value }) => value)), [chosen]);
    const isFull = maxSelected !== undefined && chosen.length >= maxSelected;
    const isBlocked = (option: ComboboxOption<TMeta>) =>
        Boolean(option.disabledTooltip) || (isFull && !chosenValues.has(option.value));

    // The rows by number: the options as shown, then the "Create" row.
    const createRow = shown.length;
    const pickable = shown.flatMap((option, index) => (isBlocked(option) ? [] : [index]));
    const reachable = canCreate ? [...pickable, createRow] : pickable;
    const highlighted =
        highlight?.row === CREATE
            ? createRow
            : shown.findIndex(({ value }) => value === highlight?.row);
    // Nothing to pick for the text that was typed: Enter then creates it.
    const firstRow = pickable[0] ?? (canCreate && search !== "" && !loading ? createRow : -1);
    const activeRow = reachable.includes(highlighted) ? highlighted : firstRow;
    const activeId =
        activeRow === -1 ? undefined : activeRow === createRow ? createId : `${listId}-${activeRow}`;
    // The mouse is on a row that is in view already. Scrolling would move it away.
    const rowToReveal = highlight && !highlight.byPointer ? activeRow : -1;

    const highlightRow = (row: number, byPointer: boolean) =>
        setHighlight({ row: shown[row]?.value ?? CREATE, byPointer });

    const press = (row: number) => {
        const option = shown[row];
        if (option) onPick(option);
        else if (row === createRow && canCreate) onCreate();
    };

    useEffect(() => {
        if (rowToReveal === -1 || isLong) return;
        document.getElementById(`${listId}-${rowToReveal}`)?.scrollIntoView({ block: "nearest" });
    }, [rowToReveal, isLong, listId]);

    // Another text, another list: it is read from its top.
    useEffect(() => {
        const list = document.getElementById(listId);
        if (list) list.scrollTop = 0;
    }, [search, listId]);

    const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
        // Keys that an input method (for Chinese, say) uses to write a word.
        if (event.nativeEvent.isComposing || event.keyCode === 229) return;
        const key = keyFor(event);
        if (key === null) return;

        const isMove = MOVE_KEYS.includes(key);
        const isPick = key === "Enter" || (hideSearch && key === " ");
        const isLeave = key === "Backspace" && !hideSearch && search === "";
        if (!isMove && !isPick && !isLeave) return;

        // The page around the picker is not meant, and React would tell it.
        event.stopPropagation();
        if (isMove) {
            event.preventDefault();
            const row = rowAfterKey(key, reachable, activeRow, !isLong);
            if (row !== undefined) highlightRow(row, false);
            return;
        }
        // The Enter that opened the list, or the Backspace that emptied the
        // search box, may still be held down.
        if (isPick) event.preventDefault();
        if (event.repeat) return;
        if (isPick) press(activeRow);
        else onClose();
    };

    const listProps: HTMLAttributes<HTMLDivElement> = {
        id: listId,
        role: "listbox",
        "aria-label": listLabel,
        "aria-multiselectable": multiple || undefined,
        "aria-activedescendant": activeId,
        "aria-busy": loading || undefined,
        // The row stands below the part that scrolls, and is an option all the same.
        "aria-owns": canCreate ? createId : undefined,
        // Without a search box the list has the focus itself.
        tabIndex: hideSearch ? 0 : -1,
    };

    return (
        <AnimatedSizeContainer
            // On a phone the sheet gives the width.
            width={!isMobile}
            height
            transition={{ duration: 0.1, ease: "easeInOut" }}
        >
            <div
                ref={ref}
                onKeyDown={handleKeyDown}
                className={cn(
                    // On a phone as wide as the sheet or the popover allows.
                    "flex w-[100vw] max-w-full flex-col sm:w-full sm:max-w-[calc(100vw-1rem)]",
                    // This box is measured, so it needs the width too: the rows fill it.
                    matchTriggerWidth && "sm:min-w-[var(--radix-popover-trigger-width)]",
                    // Of a long list only a part is drawn, which tells no width.
                    isLong && !matchTriggerWidth && "sm:min-w-72",
                )}
            >
                {!hideSearch && (
                    <input
                        type="text"
                        role="combobox"
                        aria-expanded="true"
                        aria-controls={listId}
                        aria-autocomplete="list"
                        aria-activedescendant={activeId}
                        autoComplete="off"
                        autoCorrect="off"
                        spellCheck={false}
                        placeholder={searchPlaceholder}
                        value={search}
                        onChange={(event) => {
                            setHighlight(null);
                            onSearch(event.target.value);
                        }}
                        className="w-full border-0 border-b border-border-subtle bg-transparent px-4 py-3 text-sm text-content-emphasis outline-none placeholder:text-content-subtle focus:border-border-subtle focus:ring-0"
                    />
                )}
                {isLong ? (
                    <VirtualizedComboboxOptions
                        options={shown}
                        chosenValues={chosenValues}
                        isBlocked={isBlocked}
                        multiple={multiple}
                        activeIndex={activeRow}
                        revealIndex={rowToReveal}
                        onHover={(row) => highlightRow(row, true)}
                        onPick={onPick}
                        optionRight={optionRight}
                        optionDescription={optionDescription}
                        listProps={listProps}
                        roomClassName={canCreate ? LIST_HEIGHT_OVER_CREATE : LIST_HEIGHT}
                    />
                ) : (
                    <ScrollContainer
                        asChild
                        className={cn(
                            "w-full max-w-none",
                            canCreate ? LIST_HEIGHT_OVER_CREATE : LIST_HEIGHT,
                        )}
                    >
                        <div
                            {...listProps}
                            className={cn(
                                "flex flex-col gap-1 outline-none",
                                shown.length > 0 && "p-1",
                            )}
                        >
                            {shown.map((option, index) => (
                                <Fragment key={option.value}>
                                    <OptionRow
                                        option={option}
                                        id={`${listId}-${index}`}
                                        multiple={multiple}
                                        isChosen={chosenValues.has(option.value)}
                                        isActive={index === activeRow}
                                        isBlocked={isBlocked(option)}
                                        description={optionDescription?.(option)}
                                        right={optionRight?.(option)}
                                        onHover={() => highlightRow(index, true)}
                                        onPick={() => onPick(option)}
                                    />
                                    {option.separatorAfter && search === "" && (
                                        <div
                                            aria-hidden="true"
                                            className="-mx-1 h-px shrink-0 bg-border-subtle"
                                        />
                                    )}
                                </Fragment>
                            ))}
                        </div>
                    </ScrollContainer>
                )}
                {loading && (
                    <div
                        role="status"
                        data-combobox-loading
                        className="flex h-12 items-center justify-center text-content-subtle"
                    >
                        <LoadingSpinner className="size-4" />
                        <span className="sr-only">{t("loading")}</span>
                    </div>
                )}
                {isEmpty && (
                    <div
                        role="status"
                        data-combobox-empty
                        className="flex min-h-12 items-center justify-center px-3 text-center text-sm text-content-subtle"
                    >
                        {emptyState}
                    </div>
                )}
                {canCreate && (
                    <div
                        className={cn(
                            "p-1",
                            !multiple && "border-t border-border-subtle",
                            multiple && shown.length > 0 && "pt-0",
                        )}
                    >
                        <div
                            id={createId}
                            role="option"
                            aria-selected={false}
                            aria-disabled={isCreating}
                            aria-busy={isCreating || undefined}
                            data-active={activeRow === createRow || undefined}
                            onMouseDown={(event) => event.preventDefault()}
                            onPointerMove={() => {
                                if (activeRow !== createRow) highlightRow(createRow, true);
                            }}
                            onClick={onCreate}
                            className={cn(ROW_CLASS, activeRow === createRow && "bg-bg-subtle")}
                        >
                            {isCreating ? (
                                <LoadingSpinner className="size-4 shrink-0" />
                            ) : (
                                <Plus aria-hidden="true" className="size-4 shrink-0" />
                            )}
                            <div className="grow break-words">{createLabel?.(search)}</div>
                        </div>
                    </div>
                )}
            </div>
        </AnimatedSizeContainer>
    );
}
