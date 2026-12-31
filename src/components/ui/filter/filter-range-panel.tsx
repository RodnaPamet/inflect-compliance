"use client";

import { ChevronLeft } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState, type KeyboardEvent, type Ref } from "react";

import { cn } from "@inflect/ui/lib/cn";

import { Tooltip } from "../tooltip";
import {
    draftToStorage,
    normalizeRangeBounds,
    sanitizeNumericDraft,
    stepDraft,
    storageToDraft,
} from "./filter-range-utils";
import { FilterScroll } from "./filter-scroll";
import { encodeRangeToken, parseRangeToken, type Filter } from "./types";

export type FilterRangePanelProps = {
    filter: Filter;
    /** The range that is applied now. */
    activeToken: string | undefined;
    /** Gets the new range, `"|"` for none. */
    onApply: (token: string) => void;
    onBack: () => void;
    /** Without it there is no Clear button. */
    onClear?: () => void;
    /** Escape while both bounds are applied: there is nothing left to do here. */
    onCloseOuter?: () => void;
    scrollRef?: Ref<HTMLDivElement | null>;
};

type Side = "min" | "max";

const FOCUS_RING = "outline-none focus-visible:ring-2 focus-visible:ring-ring";

const HEADER_BUTTON = cn(
    "flex h-8 shrink-0 items-center justify-center rounded-md text-content-muted transition",
    "hover:bg-bg-muted hover:text-content-emphasis pointer-coarse:min-h-11 pointer-coarse:min-w-11",
    "motion-safe:active:scale-[0.98] motion-reduce:transition-none",
    FOCUS_RING,
);

function moveTo(box: HTMLInputElement | null, end: "start" | "end") {
    if (!box) return;
    const at = end === "start" ? 0 : box.value.length;
    box.focus({ preventScroll: true });
    box.setSelectionRange(at, at);
}

/**
 * For a popover that is about to close over the panel. A box applies what it
 * holds when it is left, but one that is taken off the page is never left.
 */
export function leaveRangeBox() {
    const box = document.activeElement;
    if (box instanceof HTMLInputElement && box.closest("[data-range-panel]")) box.blur();
}

/** The two bounds of a range filter. Enter or leaving a box applies it. */
export function FilterRangePanel({
    filter,
    activeToken,
    onApply,
    onBack,
    onClear,
    onCloseOuter,
    scrollRef,
}: FilterRangePanelProps) {
    const t = useTranslations("common.ui");
    const minBox = useRef<HTMLInputElement>(null);
    const maxBox = useRef<HTMLInputElement>(null);
    // What was typed and is not applied yet. A box without a draft shows the
    // applied bound, so a range that changes from outside needs no copying.
    const [drafts, setDrafts] = useState<{ [side in Side]?: string }>({});

    const scale = filter.rangeDisplayScale ?? 1;
    const step = filter.rangeNumberStep ?? (scale === 1 ? 1 : 0.01);
    const applied = parseRangeToken(activeToken);
    const textOf = (side: Side) => drafts[side] ?? storageToDraft(applied[side], scale);

    useEffect(() => moveTo(minBox.current, "end"), []);

    const apply = () => {
        if (drafts.min === undefined && drafts.max === undefined) return;
        const boundOf = (side: Side) => {
            const draft = drafts[side];
            if (draft === undefined) return applied[side];
            const bound = draftToStorage(draft, scale, filter.parseRangeInput);
            return bound === null ? applied[side] : bound;
        };
        const { min, max } = normalizeRangeBounds(boundOf("min"), boundOf("max"));
        const token = encodeRangeToken(min, max);
        setDrafts({});
        if (token !== encodeRangeToken(applied.min, applied.max)) onApply(token);
    };

    const setDraft = (side: Side, text: string) => setDrafts((before) => ({ ...before, [side]: text }));

    const handleBoxKey = (side: Side, event: KeyboardEvent<HTMLInputElement>) => {
        if (event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return;
        const { value, selectionStart, selectionEnd } = event.currentTarget;
        const caretAt = (at: number) => selectionStart === at && selectionEnd === at;
        // Holding Backspace down empties this box and stops there.
        const goesLeft = event.key === "ArrowLeft" || (event.key === "Backspace" && !event.repeat);

        if (event.key === "Enter") {
            apply();
        } else if (event.key === "ArrowUp") {
            setDraft(side, stepDraft(value, step, scale));
        } else if (event.key === "ArrowDown") {
            setDraft(side, stepDraft(value, -step, scale));
        } else if (side === "min" && event.key === "ArrowRight" && caretAt(value.length)) {
            moveTo(maxBox.current, "start");
        } else if (side === "max" && goesLeft && caretAt(0)) {
            moveTo(minBox.current, "end");
        } else if (side === "min" && goesLeft && event.key === "Backspace" && value === "") {
            apply();
            onBack();
        } else {
            return;
        }
        event.preventDefault();
    };

    const handleKey = (event: KeyboardEvent<HTMLDivElement>) => {
        const inBox = event.target instanceof HTMLInputElement;
        // A popover around the panel hears Escape first, and says so.
        if (event.key === "Escape" && !event.defaultPrevented) {
            event.preventDefault();
            const complete = applied.min !== undefined && applied.max !== undefined;
            if (complete && onCloseOuter) onCloseOuter();
            else onBack();
        } else if (!inBox && !event.repeat && (event.key === "Backspace" || event.key === "Delete")) {
            event.preventDefault();
            onBack();
        }
        // What is typed is not for the page. Tab is for the popover, which
        // keeps the focus inside.
        if (inBox && event.key !== "Tab") event.stopPropagation();
    };

    const box = (side: Side) => (
        <input
            ref={side === "min" ? minBox : maxBox}
            type="text"
            inputMode={scale === 1 ? "numeric" : "decimal"}
            autoComplete="off"
            aria-label={side === "min" ? t("minValue") : t("maxValue")}
            placeholder={side === "min" ? t("noMin") : t("noMax")}
            value={textOf(side)}
            onChange={(event) => setDraft(side, sanitizeNumericDraft(event.target.value, scale))}
            onKeyDown={(event) => handleBoxKey(side, event)}
            onBlur={apply}
            className={cn(
                "h-10 w-full min-w-0 flex-1 rounded-md border border-border-default bg-bg-default px-2.5 pointer-coarse:h-11",
                // The words are smaller than the numbers: the Bulgarian ones are long.
                "text-sm tabular-nums text-content-emphasis placeholder:text-xs placeholder:text-content-subtle",
                FOCUS_RING,
            )}
        />
    );

    return (
        <div data-range-panel onKeyDown={handleKey} className="w-full sm:min-w-[282px] sm:max-w-[282px]">
            <div className="flex items-center gap-1 border-b border-border-subtle p-1.5">
                <Tooltip content={t("backToFilterList")}>
                    <button
                        type="button"
                        aria-label={t("backToFilterList")}
                        onClick={onBack}
                        className={cn(HEADER_BUTTON, "w-8")}
                    >
                        <ChevronLeft className="size-4" aria-hidden="true" />
                    </button>
                </Tooltip>
                <span className="min-w-0 flex-1 break-words text-sm font-medium text-content-emphasis">
                    {filter.label}
                </span>
                {onClear && (
                    <button type="button" onClick={onClear} className={cn(HEADER_BUTTON, "px-2.5 text-sm")}>
                        {t("clear")}
                    </button>
                )}
            </div>
            <FilterScroll ref={scrollRef}>
                <div className="flex items-center gap-tight p-3">
                    {box("min")}
                    <span className="shrink-0 text-sm text-content-muted">{t("rangeTo")}</span>
                    {box("max")}
                </div>
            </FilterScroll>
        </div>
    );
}
