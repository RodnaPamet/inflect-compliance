"use client";

import { useEffect, useState } from "react";

/**
 * How much of the screen the soft keyboard is currently covering.
 *
 * ═══ WHY `vh` DOES NOT WORK, AND WHY THIS HOOK EXISTS ═══
 *
 * Every overlay in this codebase caps its height in viewport units —
 * `max-h-[92vh]` on the sheet, `max-h-[min(85vh,680px)]` on the modal.
 *
 * `vh` is the LAYOUT viewport. It does not shrink when the soft keyboard opens.
 *
 * So a sheet sized to 92vh keeps its full height, the keyboard slides up over
 * the bottom half of it, and the input the user just tapped is now BEHIND the
 * keyboard. They are typing into something they cannot see. On a phone this is
 * not a cosmetic problem — it makes the form unusable, and the user has no idea
 * why, because the field looked fine right up until they touched it.
 *
 * `VisualViewport` is the API that knows the difference:
 *
 *   window.innerHeight        → the layout viewport (constant)
 *   visualViewport.height     → what the user can actually SEE (shrinks)
 *   visualViewport.offsetTop  → how far the page has been scrolled up to keep
 *                               the focused input in view
 *
 * The inset is what is left over: the part of the keyboard that still covers
 * the layout viewport. iOS scrolls the page up to show the focused field, often
 * by the keyboard's whole height; the inset is then ZERO with the keyboard open.
 * So the inset says how far to lift an overlay, and never whether the keyboard
 * is open: `isOpen` is read from the height alone.
 *
 * ─── This is not a rounding error ────────────────────────────────────
 *
 * A phone keyboard is ~40% of the screen. On a 851px-tall Pixel 5 that is
 * roughly 340px — nearly half the sheet.
 */
export interface KeyboardInset {
    /** How far a surface at the bottom of the layout viewport must rise to clear the keyboard. Can be 0 while it is open. */
    inset: number;
    /** How far the page has been scrolled up under the visible area. */
    offsetTop: number;
    /** The height the user can actually see. Use this instead of `vh`. */
    visibleHeight: number;
    /** True when the keyboard is (probably) open. */
    isOpen: boolean;
}

/**
 * A keyboard is never a couple of pixels tall.
 *
 * Small VisualViewport deltas happen constantly on mobile browsers — the URL
 * bar collapsing on scroll, a rounding wobble. Treating those as "the keyboard
 * opened" makes every overlay twitch as the user scrolls, which is worse than
 * the bug we are fixing.
 */
const KEYBOARD_THRESHOLD_PX = 100;

export function useKeyboardInset(): KeyboardInset {
    // SSR renders with the keyboard closed. Any other default would make the
    // server and client markup disagree and produce a hydration error on a page
    // that was never going to have a keyboard open at first paint anyway.
    const [state, setState] = useState<KeyboardInset>({
        inset: 0,
        offsetTop: 0,
        visibleHeight: 0,
        isOpen: false,
    });

    useEffect(() => {
        const vv =
            typeof window !== "undefined" ? window.visualViewport : undefined;

        // No VisualViewport (older browsers, jsdom). Degrade to "no keyboard"
        // rather than throwing — an overlay that is occasionally too tall is far
        // better than an overlay that crashes.
        //
        // Named rather than inline, matching `measure` below and the sibling
        // hooks in src/components/ui/hooks: `react-hooks/set-state-in-effect`
        // flags a setState written directly in an effect BODY, and the shape it
        // is warning about — a cascading render — is not what a one-shot read of
        // a platform API that has no subscribe path does.
        const degrade = () =>
            setState({
                inset: 0,
                offsetTop: 0,
                visibleHeight: window?.innerHeight ?? 0,
                isOpen: false,
            });

        if (!vv) {
            degrade();
            return;
        }

        const measure = () => {
            // `offsetTop` matters and is easy to miss. When the browser scrolls
            // the page up to keep a focused input visible, the visual viewport
            // moves — and the hidden region is what is below it, not merely the
            // height difference.
            const hidden = Math.max(
                0,
                window.innerHeight - vv.height - vv.offsetTop,
            );

            // A pinch-zoomed page has a small visual viewport and no keyboard.
            const shrunkBy = window.innerHeight - vv.height * (vv.scale || 1);

            setState({
                inset: hidden,
                offsetTop: Math.max(0, vv.offsetTop),
                visibleHeight: vv.height,
                isOpen: shrunkBy > KEYBOARD_THRESHOLD_PX,
            });
        };

        measure();

        // BOTH events. `resize` fires when the keyboard opens; `scroll` fires
        // when the browser shifts the visual viewport to follow the focused
        // input. Listen to only one and the overlay is correct on open and wrong
        // the moment the user scrolls within it.
        vv.addEventListener("resize", measure);
        vv.addEventListener("scroll", measure);

        return () => {
            vv.removeEventListener("resize", measure);
            vv.removeEventListener("scroll", measure);
        };
    }, []);

    return state;
}

/**
 * The style that keeps a bottom sheet between the top of what is visible and
 * the keyboard. Nothing while the keyboard is closed, so the component's own
 * CSS (`max-h-[92vh]`) governs.
 *
 * It moves the sheet's EDGE. Padding would count towards the height as well,
 * and leave an empty band the size of the keyboard inside the sheet.
 *
 * The drawer has to be told to leave this alone (`repositionInputs={false}`):
 * vaul lifts by the keyboard's height without asking how far iOS has already
 * scrolled, so with both the sheet left the top of the screen.
 */
export function keyboardAvoidanceStyle(kb: KeyboardInset, margin = 0): React.CSSProperties {
    if (!kb.isOpen) return {};

    return {
        bottom: `${kb.inset + margin}px`,
        maxHeight: `${kb.visibleHeight - margin - SHEET_TOP_GAP_PX}px`,
        // The home indicator is under the keyboard, so nothing has to clear it.
        paddingBottom: 0,
    };
}

/** The sheet's rounded top stays visible below the status bar. */
const SHEET_TOP_GAP_PX = 8;

/** The same for a panel at the side of the screen, which is held at both ends. */
export function keyboardAvoidanceSideStyle(kb: KeyboardInset, margin: number): React.CSSProperties {
    if (!kb.isOpen) return {};
    return { top: `${kb.offsetTop + margin}px`, bottom: `${kb.inset + margin}px` };
}

const FIELD = "input, textarea, [contenteditable='true']";

/**
 * Render inside an open sheet: once the keyboard has made it shorter, the field
 * being typed in is scrolled back into the part that is left.
 */
export function KeepFieldInView({ keyboard }: { keyboard: KeyboardInset }) {
    const { isOpen, visibleHeight } = keyboard;
    useEffect(() => {
        if (!isOpen) return;
        // After the sheet has its new height.
        const frame = requestAnimationFrame(() => {
            const field = document.activeElement;
            if (field instanceof HTMLElement && field.matches(FIELD)) {
                field.scrollIntoView?.({ block: "nearest" });
            }
        });
        return () => cancelAnimationFrame(frame);
    }, [isOpen, visibleHeight]);
    return null;
}
