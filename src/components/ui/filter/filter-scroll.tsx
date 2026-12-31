"use client";

import { useImperativeHandle, useRef, type PropsWithChildren, type Ref } from "react";

import { useScrollProgress } from "@inflect/ui/components/ui/hooks/use-scroll-progress";

export type FilterScrollProps = PropsWithChildren<{
    /** Reaches the element that scrolls. */
    ref?: Ref<HTMLDivElement | null>;
}>;

/**
 * Scrolls a menu that is taller than half the screen. It shows no scroll bar,
 * so a fade at the bottom says that there is more, until the end is near.
 */
export function FilterScroll({ ref, children }: FilterScrollProps) {
    const scroller = useRef<HTMLDivElement>(null);
    useImperativeHandle<HTMLDivElement | null, HTMLDivElement | null>(ref, () => scroller.current, []);
    const { scrollProgress, updateScrollProgress } = useScrollProgress(scroller);

    return (
        <div className="relative">
            <div
                ref={scroller}
                onScroll={updateScrollProgress}
                className="max-h-[50vh] overflow-y-scroll scrollbar-hide"
            >
                {children}
            </div>
            <div
                aria-hidden="true"
                data-scroll-fade
                className="pointer-events-none absolute inset-x-0 bottom-0 hidden h-16 rounded-b-lg bg-gradient-to-t from-bg-default sm:block"
                style={{ opacity: 1 - scrollProgress ** 2 }}
            />
        </div>
    );
}
