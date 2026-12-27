"use client";

/**
 * Where the focus goes when a dialog or a sheet closes, and how a panel takes it
 * when it opens. Shared by `<Modal>` and `<Sheet>`: both are controlled, so
 * neither has the Radix Trigger that Radix would give the focus back to.
 */

import { useCallback, useState } from "react";

/** What each overlay was opened from, by its surface: the likeliest first. */
const openedFrom = new WeakMap<Element, readonly HTMLElement[]>();

/**
 * What a dialog that is about to open is opened from. When it opens from another
 * dialog, or in its place (the second step of two, a secret shown once its form
 * has closed), what THAT one was opened from follows: the control in it is gone
 * by the time focus has to go back. The other dialog is looked for and not asked
 * of the focus, which a submit button loses while it is disabled to save. An
 * entry of a menu is gone with its menu: the menu's button follows it.
 */
function openers(): readonly HTMLElement[] {
    if (typeof document === "undefined") return [];
    const active = document.activeElement;
    const before = [...document.querySelectorAll('[role="dialog"]')].filter((d) => openedFrom.has(d)).at(-1);
    const menuButtons = [...document.querySelectorAll<HTMLElement>("[aria-haspopup][aria-controls]")].filter((b) =>
        document.getElementById(b.getAttribute("aria-controls") ?? "")?.contains(active),
    );
    return [
        ...(active instanceof HTMLElement && active !== document.body ? [active] : []),
        ...menuButtons,
        ...((before && openedFrom.get(before)) ?? []),
    ];
}

const holdsFocus = (el: Element) => document.activeElement === el;
const nothingHasFocus = () => document.activeElement === null || holdsFocus(document.body);
/** Another dialog is open over it: Radix hides the page from a screen reader then. */
const isCovered = (el: Element) => el.closest('[aria-hidden="true"], [inert]') !== null;

/**
 * Where focus goes for want of the control: the dialog that is still open, or
 * the page's heading, which a screen reader says and the next Tab begins at. It
 * is no tab stop, and the page does not scroll to it.
 */
function focusHeading() {
    const heading = document.querySelector<HTMLElement>("main h1") ?? document.querySelector<HTMLElement>("main");
    const place =
        heading && !isCovered(heading)
            ? heading
            : [...document.querySelectorAll<HTMLElement>('[role="dialog"][data-state="open"]')].filter((d) => !isCovered(d)).at(-1);
    if (!place) return;
    if (!place.hasAttribute("tabindex")) place.tabIndex = -1;
    place.focus({ preventScroll: true });
}

/** The control can go a moment later, when the list it stood in is read again. */
function mindRemoval(opener: HTMLElement) {
    const changes = new MutationObserver(() => {
        if (holdsFocus(opener)) return;
        changes.disconnect();
        if (!opener.isConnected && nothingHasFocus()) focusHeading();
    });
    changes.observe(document.body, { childList: true, subtree: true });
}

function returnFocus(from: readonly HTMLElement[]) {
    for (const opener of from) {
        if (!opener.isConnected || isCovered(opener)) continue;
        // A disabled control takes no focus and says nothing about it.
        opener.focus();
        if (holdsFocus(opener)) return mindRemoval(opener);
    }
    // Whatever took this dialog's place has the focus already.
    if (nothingHasFocus()) focusHeading();
}

/**
 * What an overlay was opened from, so that the focus can go back to it. Read as
 * it opens and not in `onOpenAutoFocus`, which Radix does not send where a field
 * inside has `autoFocus`, and sends too late where one takes another's place.
 *
 * `surface` goes on the overlay's own element as its ref; `returnToOpener` is
 * for `onCloseAutoFocus`.
 */
export function useOverlayOpener(open: boolean) {
    const [wasOpen, setWasOpen] = useState(false);
    const [from, setFrom] = useState<readonly HTMLElement[]>([]);
    if (open !== wasOpen) {
        setWasOpen(open);
        if (open) setFrom(openers());
    }
    // One function while the overlay is open: Radix reads its surface through it.
    const surface = useCallback(
        (node: HTMLElement | null) => {
            if (node) openedFrom.set(node, from);
        },
        [from],
    );
    return { surface, returnToOpener: () => returnFocus(from) };
}

/**
 * The focus on the panel itself, for `onOpenAutoFocus` of a vaul drawer: vaul
 * prevents Radix's own first-field focus and moves none instead, so it would
 * stay on the page behind. Radix gives the panel tabIndex -1: it holds the focus
 * without being a tab stop, its title is said, no phone keyboard rises, and the
 * next Tab lands on its first control.
 */
export function focusSurface(event: Event) {
    const surface = event.currentTarget;
    if (surface instanceof HTMLElement) surface.focus({ preventScroll: true });
}
