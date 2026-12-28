'use client';

/**
 * The link that jumps past a frame's navigation to its `<main>`: the first
 * thing Tab, or a screen reader's swipe, reaches (WCAG 2.4.1, #6711). It
 * stands first in the frame, whose `<main>` carries `MAIN_CONTENT`.
 *
 * A 1px box until it has the focus. The click moves the focus itself:
 * following `#main-content` would leave the fragment in the address, where a
 * page's own `#…` belongs.
 */
import { MAIN_CONTENT } from './main-content';

export function SkipToContent({ label }: { label: string }) {
    return (
        <a
            href={`#${MAIN_CONTENT.id}`}
            onClick={(e) => {
                e.preventDefault();
                document.getElementById(MAIN_CONTENT.id)?.focus();
            }}
            className="no-print sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:inline-flex focus:min-h-11 focus:items-center focus:rounded-md focus:border focus:border-border-emphasis focus:bg-bg-default focus:px-4 focus:text-sm focus:font-medium focus:text-content-emphasis focus:outline-none focus:ring-2 focus:ring-[var(--ring)]"
            data-testid="skip-to-content"
        >
            {label}
        </a>
    );
}
