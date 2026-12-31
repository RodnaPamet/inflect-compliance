"use client";

import { motion, type HTMLMotionProps, type Transition } from "motion/react";
import { useRef, useState, type ReactNode } from "react";

import { cn } from "@inflect/ui/lib/cn";
import { useResizeObserver } from "@inflect/ui/components/ui/hooks/use-resize-observer";

export interface AnimatedSizeContainerProps
    extends Omit<HTMLMotionProps<"div">, "animate" | "initial" | "children"> {
    /** Follow the content's width. */
    width?: boolean;
    /** Follow the content's height. */
    height?: boolean;
    children?: ReactNode;
}

// Without a bounce: a box larger than its content would show an empty strip.
const SHORT_SPRING: Transition = { type: "spring", duration: 0.3, bounce: 0 };
const AT_ONCE: Transition = { duration: 0 };

/**
 * A box that moves to the size of its content when that changes, instead of
 * jumping. What does not fit on the way is hidden.
 *
 * The content sits in an inner box that is as large as it wants to be. That
 * one is measured, and the outer box, which gets the caller's props, follows.
 */
export function AnimatedSizeContainer({
    width = false,
    height = false,
    transition = SHORT_SPRING,
    className,
    children,
    ...props
}: AnimatedSizeContainerProps) {
    const content = useRef<HTMLDivElement>(null);
    const measured = useResizeObserver(content);

    // The first size is not a change of size. It is taken at once, or a
    // popover would grow from nothing each time it opens.
    const [first, setFirst] = useState<ResizeObserverEntry>();
    if (measured && !first) setFirst(measured);
    const isFirst = !first || measured === first;

    return (
        <motion.div
            {...props}
            className={cn("overflow-hidden", className)}
            initial={false}
            animate={{
                width: width && measured ? measured.contentRect.width : "auto",
                height: height && measured ? measured.contentRect.height : "auto",
            }}
            transition={isFirst ? AT_ONCE : transition}
        >
            <div ref={content} className={cn(width && "w-max", height && "h-max")}>
                {children}
            </div>
        </motion.div>
    );
}
