"use client";

import { Command, defaultFilter } from "cmdk";
import { useTranslations } from "next-intl";
import { isValidElement, useState, type KeyboardEvent, type ReactNode } from "react";

import { cn } from "@inflect/ui/lib/cn";

import { Check, LoadingSpinner } from "../icons";
import type { Icon } from "../icons/icon-type";
import { FilterScroll } from "./filter-scroll";
import { isSingleSelect } from "./filter-select-utils";
import type { Filter, FilterIcon, FilterOption } from "./types";

type Value = FilterOption["value"];

/** One row of a filter menu. Grey behind it says that Enter picks it. */
export const MENU_ROW = cn(
    "flex cursor-pointer select-none items-center gap-compact rounded-md px-3 py-2 text-left text-sm text-content-default",
    "data-[selected=true]:bg-bg-muted data-[selected=true]:text-content-emphasis pointer-coarse:min-h-11",
);

/** The least and the most a list is wide. Longer names wrap. */
export const MENU_LIST = "min-w-[180px] p-1 sm:max-w-96";

function isComponent(icon: FilterIcon): icon is Icon {
    if (typeof icon === "function") return true;
    // A Lucide icon is an object with a render function, and not a function.
    return typeof icon === "object" && icon !== null && !isValidElement(icon) && "$$typeof" in icon;
}

/** Draws a filter's or an option's icon in any of its three forms. */
export function FilterGlyph({ icon, className }: { icon: FilterIcon; className?: string }) {
    const look = cn("size-4 shrink-0 text-content-muted", className);
    if (isComponent(icon)) {
        const Drawn = icon;
        return <Drawn className={look} aria-hidden="true" />;
    }
    if (icon === null || icon === undefined || typeof icon === "boolean") return null;
    return (
        <span className={cn("inline-flex items-center justify-center", look)} aria-hidden="true">
            {icon}
        </span>
    );
}

/** The text box over a menu. */
export function MenuBox({
    text,
    onText,
    onLeave,
    placeholder,
    autoFocus,
    hint,
}: {
    text: string;
    onText: (text: string) => void;
    /** Backspace or Delete with nothing left to delete. */
    onLeave: () => void;
    placeholder: string;
    autoFocus?: boolean;
    hint?: ReactNode;
}) {
    const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
        // A key held down to empty the box must not leave the menu as well.
        if (text !== "" || event.repeat) return;
        if (event.key !== "Backspace" && event.key !== "Delete") return;
        event.preventDefault();
        onLeave();
    };

    return (
        <div className="flex items-center gap-tight border-b border-border-subtle px-4">
            <Command.Input
                autoFocus={autoFocus}
                value={text}
                onValueChange={onText}
                onKeyDown={handleKeyDown}
                placeholder={placeholder}
                className="h-11 min-w-0 flex-1 bg-transparent text-sm text-content-emphasis outline-none placeholder:text-content-subtle"
            />
            {hint}
        </div>
    );
}

/** A line between two groups of rows. */
export function MenuLine() {
    return <div role="presentation" data-menu-line className="-mx-1 my-1 border-t border-border-subtle" />;
}

/** A press on a row must not take the focus out of the box over it. */
export function keepFocus(event: { preventDefault: () => void }) {
    event.preventDefault();
}

/**
 * The items that a text finds, the best match first. Each word an item is
 * found by stands alone: a name joined to its value was not found.
 */
export function foundBy<T>(text: string, items: T[], wordsOf: (item: T) => [string, ...string[]]): T[] {
    const wanted = text.trim();
    if (wanted === "") return items;
    return items
        .map((item) => {
            const [name, ...more] = wordsOf(item);
            return { item, score: defaultFilter(name, wanted, more) };
        })
        .filter(({ score }) => score > 0)
        .sort((a, b) => b.score - a.score)
        .map(({ item }) => item);
}

function CheckBox({ on }: { on: boolean }) {
    return (
        <span
            aria-hidden="true"
            className={cn(
                "flex size-4 shrink-0 items-center justify-center rounded border",
                on ? "border-brand-emphasis bg-brand-emphasis text-content-inverted" : "border-border-strong",
            )}
        >
            {on && <Check className="size-3.5" />}
        </span>
    );
}

export interface FilterOptionMenuProps {
    filter: Filter;
    isOn: (value: Value) => boolean;
    /** Gets an option's value, or the typed text where the filter has no options. */
    onChoose: (value: Value) => void;
    /** Backspace or Delete in the empty box. */
    onLeave: () => void;
    /** Lists what is on when the menu opens before the rest. */
    chosenFirst?: boolean;
    autoFocus?: boolean;
    /** The room the spinner takes while the options are being loaded: that of the list before. */
    room?: { width: number; height: number };
}

/**
 * The options of one filter under a box that searches them. The picker and the
 * pill of a filter that is on both show this menu.
 */
export function FilterOptionMenu({
    filter,
    isOn,
    onChoose,
    onLeave,
    chosenFirst = false,
    autoFocus,
    room,
}: FilterOptionMenuProps) {
    const t = useTranslations("common.ui");
    const tList = useTranslations("ui.filterList");
    const [text, setText] = useState("");
    // Taken once: a row that is chosen must not jump away from the pointer.
    const [atOpening] = useState(
        () => new Set(chosenFirst ? filter.options?.map(({ value }) => value).filter(isOn) : []),
    );

    const typed = text.trim();
    const single = isSingleSelect(filter);
    const freeText = filter.options?.length === 0;
    const searched = typed !== "" && filter.shouldFilter !== false;
    const placeholder = `${filter.label}…`;

    const found = (): FilterOption[] => {
        const options = filter.options ?? [];
        if (freeText) return typed ? [{ value: typed, label: typed }] : [];
        if (!searched) return options;
        return foundBy(typed, options, (option) => [
            option.label,
            String(option.value),
            ...(option.keywords ?? []),
        ]);
    };
    const shown = found();
    // A search puts the best match first instead.
    const first = searched ? [] : shown.filter(({ value }) => atOpening.has(value));
    const rest = shown.filter((option) => !first.includes(option));

    const row = (option: FilterOption) => {
        const on = isOn(option.value);
        return (
            <Command.Item
                key={option.value}
                value={`option ${option.value}`}
                onSelect={() => onChoose(option.value)}
                aria-checked={on}
                className={MENU_ROW}
            >
                {!single && <CheckBox on={on} />}
                <FilterGlyph icon={option.icon} />
                <span className="flex-1 break-words">{option.label}</span>
                {single && on ? (
                    <Check className="size-4 shrink-0" aria-hidden="true" />
                ) : (
                    option.right !== undefined && (
                        <span className="shrink-0 text-content-muted">{option.right}</span>
                    )
                )}
            </Command.Item>
        );
    };

    return (
        <Command label={placeholder} shouldFilter={false} loop>
            <MenuBox
                text={text}
                onText={setText}
                onLeave={onLeave}
                placeholder={placeholder}
                autoFocus={autoFocus}
            />
            <FilterScroll>
                <div className={MENU_LIST}>
                    <Command.List label={filter.label} onMouseDown={keepFocus}>
                        {first.map(row)}
                        {!single && first.length > 0 && rest.length > 0 && <MenuLine />}
                        {rest.map(row)}
                    </Command.List>
                    {filter.options !== null && shown.length === 0 && (
                        <p role="status" className="px-3 py-2 text-sm text-content-muted">
                            {freeText ? tList("startTyping") : t("noResults")}
                        </p>
                    )}
                    {filter.options === null && (
                        <div role="status" className="flex min-h-16 items-center justify-center" style={room}>
                            <LoadingSpinner className="size-4 text-content-muted" />
                            <span className="sr-only">{t("loading")}</span>
                        </div>
                    )}
                </div>
            </FilterScroll>
        </Command>
    );
}
