"use client";

/**
 * The rows of a long option list. Only those in view, and a few around them,
 * are in the page (through the shared `<VirtualizedList>`), so that a list of
 * a thousand options opens as fast as one of ten.
 *
 * It draws; it decides nothing. The panel around it knows what matches, which
 * row is highlighted and what the keys do, for a short list and a long one
 * alike (`combobox-panel.tsx`).
 *
 * The element that scrolls is the listbox itself. axe asks of anything that
 * scrolls that the keyboard can reach it, and lets off only the list that a
 * combobox controls.
 */

import * as React from "react";

import {
    VirtualizedList,
    type VirtualizedListHandle,
} from "@/components/ui/virtualized-list";
import { cn } from "@inflect/ui/lib/cn";

import type { ComboboxOption } from "./index";
import { OptionRow } from "./option-row";

/** Auto-virtualize when the visible option count exceeds this. */
export const COMBOBOX_VIRTUALIZE_THRESHOLD = 50;

/** A row of one line, as `OptionRow` draws it: 8px, 20px of text, 8px. */
const SINGLE_LINE_OPTION_HEIGHT = 36;
/** Max viewport height — matches the legacy ScrollContainer cap. */
const MAX_VIEWPORT_PX = 250;

// ── Wrapped-row sizing (canonical "never truncate an option name") ──
// Virtualized rows wrap their full label instead of truncating, so each row's
// height varies with how many lines the label wraps to. react-window needs a
// deterministic per-index size, so we measure the label's wrapped line count
// against the rendered panel width with an offscreen canvas (no DOM layout) and
// derive the row height. Biased to OVER-estimate (generous chrome reserve) so a
// row is never SHORTER than its content — under-estimating would overlap the
// next row.
const LABEL_FONT = "14px ui-sans-serif, system-ui, -apple-system, sans-serif"; // text-sm
const LINE_HEIGHT_PX = 20; // text-sm line box
const ROW_VPAD_PX = 16; // py-2 (8px top + 8px bottom)
const DESCRIPTION_LINE_PX = 16; // text-xs line box
// Horizontal chrome reserved per row before the label: px-3 (24) + checkbox /
// icon / trailing check + gaps. Generous so available text width stays
// conservative (→ more lines, taller row, never an overlap).
const ROW_CHROME_PX = 80;

let _measureCtx: CanvasRenderingContext2D | null | undefined;
function getMeasureCtx(): CanvasRenderingContext2D | null {
    if (_measureCtx !== undefined) return _measureCtx;
    if (typeof document === "undefined") {
        _measureCtx = null;
        return null;
    }
    const ctx = document.createElement("canvas").getContext("2d");
    if (ctx) ctx.font = LABEL_FONT;
    _measureCtx = ctx;
    return ctx;
}

const _wordWidthCache = new Map<string, number>();
function measureWord(word: string, ctx: CanvasRenderingContext2D): number {
    const hit = _wordWidthCache.get(word);
    if (hit !== undefined) return hit;
    const w = ctx.measureText(word).width;
    _wordWidthCache.set(word, w);
    return w;
}

/**
 * Greedy word-wrap line count for `text` at `maxWidth` px — mirrors how the
 * browser wraps `whitespace-normal break-words`. Returns 1 when we can't
 * measure (SSR / jsdom has no canvas) so rows fall back to single-line height.
 */
function countWrappedLines(text: string, maxWidth: number): number {
    if (maxWidth <= 0 || !text) return 1;
    const ctx = getMeasureCtx();
    if (!ctx) return 1;
    const spaceW = measureWord(" ", ctx);
    let lines = 1;
    let cur = 0;
    for (const word of text.split(/\s+/)) {
        if (!word) continue;
        const w = measureWord(word, ctx);
        if (w > maxWidth) {
            // A single word wider than the line: break-words splits it.
            if (cur > 0) lines++;
            const whole = Math.ceil(w / maxWidth);
            lines += whole - 1;
            cur = w - (whole - 1) * maxWidth;
            continue;
        }
        if (cur === 0) cur = w;
        else if (cur + spaceW + w <= maxWidth) cur += spaceW + w;
        else {
            lines++;
            cur = w;
        }
    }
    return Math.max(1, lines);
}

/** The id of the list. Only one picker is open at a time, so it can be fixed. */
export const VIRTUALIZED_LIST_ID = "combobox-virt";

export interface VirtualizedComboboxOptionsProps<TMeta> {
    /** What matches the search, the best match first. */
    options: ComboboxOption<TMeta>[];
    chosenValues: ReadonlySet<string>;
    isBlocked: (option: ComboboxOption<TMeta>) => boolean;
    multiple: boolean;
    /** The highlighted row, or -1. */
    activeIndex: number;
    /** The row to scroll to, or -1 to leave the list where it is. */
    revealIndex: number;
    onHover: (index: number) => void;
    onPick: (option: ComboboxOption<TMeta>) => void;
    optionRight?: (option: ComboboxOption<TMeta>) => React.ReactNode;
    optionDescription?: (option: ComboboxOption<TMeta>) => React.ReactNode;
    /** What makes the scrolling element the listbox: its id, role and name. */
    listProps: React.HTMLAttributes<HTMLDivElement>;
    /** The greatest height the list may have, as the class a short list wears. */
    roomClassName: string;
}

export function VirtualizedComboboxOptions<TMeta>({
    options,
    chosenValues,
    isBlocked,
    multiple,
    activeIndex,
    revealIndex,
    onHover,
    onPick,
    optionRight,
    optionDescription,
    listProps,
    roomClassName,
}: VirtualizedComboboxOptionsProps<TMeta>) {
    const listRef = React.useRef<VirtualizedListHandle>(null);

    // Track the rendered panel width so row heights can be computed from the
    // label's wrapped line count (canonical "never truncate"). Starts 0 →
    // rows fall back to single-line height until the observer reports a width
    // (and in jsdom, which lacks ResizeObserver + canvas, they stay there).
    const containerRef = React.useRef<HTMLDivElement>(null);
    const [contentWidth, setContentWidth] = React.useState(0);
    React.useEffect(() => {
        const el = containerRef.current;
        if (!el || typeof ResizeObserver === "undefined") return;
        const ro = new ResizeObserver((entries) => {
            const w = entries[0]?.contentRect.width ?? 0;
            if (w > 0) setContentWidth(w);
        });
        ro.observe(el);
        return () => ro.disconnect();
    }, []);

    // The list wants its height as a number, and the class says how much room the
    // screen leaves: a strip beside the rows wears the class and is measured.
    const roomRef = React.useRef<HTMLDivElement>(null);
    const [room, setRoom] = React.useState(MAX_VIEWPORT_PX);
    React.useLayoutEffect(() => {
        const strip = roomRef.current;
        if (!strip) return;
        // Not what is painted: the popover grows into its place.
        const measure = () => {
            // One pixel wide wherever it is laid out: no height is then no room, and one row can still be scrolled.
            if (strip.offsetWidth > 0 || strip.offsetHeight > 0) {
                setRoom(Math.min(MAX_VIEWPORT_PX, Math.max(SINGLE_LINE_OPTION_HEIGHT, strip.offsetHeight)));
            }
        };
        measure();
        if (typeof ResizeObserver === "undefined") return;
        const observer = new ResizeObserver(measure);
        observer.observe(strip);
        return () => observer.disconnect();
    }, []);

    React.useEffect(() => {
        if (revealIndex === -1) return;
        // The list guesses the height of rows it has not reached yet, so a jump
        // to the end can stop short of it. It is right once the rows there are
        // drawn, a few frames later; a row that is in view stays where it is.
        let frame = 0;
        let jumpsLeft = 10;
        const reveal = () => {
            listRef.current?.scrollToItem(revealIndex);
            jumpsLeft -= 1;
            if (jumpsLeft > 0) frame = requestAnimationFrame(reveal);
        };
        reveal();
        return () => cancelAnimationFrame(frame);
    }, [revealIndex]);

    // Per-row height — the label wraps to its FULL text (never truncated), so
    // height grows with the wrapped line count measured against the panel
    // width. Deterministic per index → safe for react-window's function-form
    // `rowHeight`.
    const availTextWidth = contentWidth - ROW_CHROME_PX;
    const getItemSize = React.useCallback(
        (index: number) => {
            const option = options[index];
            if (!option) return SINGLE_LINE_OPTION_HEIGHT;
            // Only a text can be measured; an element falls back to one line.
            const linesOf = (content: React.ReactNode) =>
                typeof content === "string" ? countWrappedLines(content, availTextWidth) : 1;
            const description = optionDescription?.(option);
            return (
                ROW_VPAD_PX +
                linesOf(option.label) * LINE_HEIGHT_PX +
                (description ? linesOf(description) * DESCRIPTION_LINE_PX : 0)
            );
        },
        [options, optionDescription, availTextWidth],
    );

    // Invalidate react-window's cached offsets whenever the measured width or
    // the option set changes (heights may now differ).
    React.useEffect(() => {
        listRef.current?.resetAfterIndex(0);
    }, [getItemSize]);

    // Cap viewport at the room there is; sum the leading rows' heights (bounded —
    // stops once the cap is reached) so a short list shows fewer rows.
    let viewportHeight = 0;
    for (let i = 0; i < options.length && viewportHeight < room; i++) {
        viewportHeight += getItemSize(i);
    }
    viewportHeight = Math.min(room, viewportHeight);

    return (
        <div ref={containerRef} className="relative p-1">
            <div
                ref={roomRef}
                aria-hidden="true"
                data-combobox-room=""
                className={cn("pointer-events-none invisible absolute left-0 top-0 h-[250px] w-px", roomClassName)}
            />
            <VirtualizedList
                ref={listRef}
                itemCount={options.length}
                itemSize={getItemSize}
                height={viewportHeight}
                width="100%"
                overscanCount={5}
                innerClassName="outline-none"
                scrollerProps={{ ...listProps, "data-virtualized-combobox": "" }}
                renderItem={({ index, style }) => {
                    const option = options[index];
                    if (!option) return null;
                    return (
                        <div style={style} key={option.value}>
                            <OptionRow
                                option={option}
                                id={`${listProps.id}-${index}`}
                                multiple={multiple}
                                isChosen={chosenValues.has(option.value)}
                                isActive={index === activeIndex}
                                isBlocked={isBlocked(option)}
                                description={optionDescription?.(option)}
                                right={optionRight?.(option)}
                                place={{ index, total: options.length }}
                                onHover={() => onHover(index)}
                                onPick={() => onPick(option)}
                            />
                        </div>
                    );
                }}
            />
        </div>
    );
}
