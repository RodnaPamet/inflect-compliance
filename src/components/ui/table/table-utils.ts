/**
 * Table-local utility functions.
 *
 * Previously imported from a vendored utils package. Inlined here so the
 * table module is self-contained and doesn't depend on that shim layer.
 */
import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";
import { type MouseEvent } from "react";

/** Tailwind class merge utility. */
export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

/** Shallow-recursive deep equality check for plain objects. */
export function deepEqual(obj1: unknown, obj2: unknown): boolean {
  if (obj1 === obj2) return true;
  if (
    typeof obj1 !== "object" ||
    typeof obj2 !== "object" ||
    obj1 === null ||
    obj2 === null
  )
    return false;

  const a = obj1 as Record<string, unknown>;
  const b = obj2 as Record<string, unknown>;
  const keys1 = Object.keys(a);
  const keys2 = Object.keys(b);
  if (keys1.length !== keys2.length) return false;

  for (const key of keys1) {
    if (!keys2.includes(key) || !deepEqual(a[key], b[key])) return false;
  }
  return true;
}

/**
 * Returns true if the click target is an interactive child element
 * (button, input, textarea, or an open overlay/popper) — used to
 * ignore row-click handlers when the user clicks on an action
 * control within a row.
 *
 * R13-PR15 — `<a>` was REMOVED from the banned tags so clicks on
 * the title-cell link (and any other inline `<a>` in a row) bubble
 * to the row's onClick. The title link drives navigation via
 * modifier-clicks (cmd/ctrl for new tab) and double-click on the
 * row body; plain left-clicks on it `preventDefault` so the row
 * can handle the click for selection. See
 * `src/components/ui/table-title-cell.tsx` for the link's onClick
 * contract.
 */
export function isClickOnInteractiveChild(e: MouseEvent) {
  for (
    let target = e.target as HTMLElement, i = 0;
    target && target !== e.currentTarget && i < 50;
    target = target.parentElement as HTMLElement, i++
  ) {
    if (
      ["button", "input", "textarea"].includes(
        target.tagName.toLowerCase(),
      ) ||
      target.getAttribute("role") === "dialog" ||
      target.id === "modal-backdrop" ||
      [
        "data-radix-popper-content-wrapper",
        "data-vaul-overlay",
        "data-vaul-drawer",
      ].some((attr) => target.getAttribute(attr) !== null)
    )
      return true;
  }
  return false;
}

/**
 * Whether the click is on a link of the row. The link goes there by itself, in this tab or in a
 * new one, so the row's own action stays out: with both, a click on a title asked the server for
 * its page twice, and one with Ctrl held opened a new tab and left the list behind as well.
 */
export function isClickOnLink(e: MouseEvent): boolean {
  const link = (e.target as Element).closest?.("a[href]");
  return !!link && e.currentTarget.contains(link);
}
