"use client";

import * as RadixLabel from "@radix-ui/react-label";
import type { ComponentPropsWithRef } from "react";

import { cn } from "@inflect/ui/lib/cn";

export type LabelProps = ComponentPropsWithRef<typeof RadixLabel.Root>;

/**
 * The text that names a form field. Beside a disabled field that is marked
 * `peer` it dims with it.
 */
export function Label({ className, ref, ...props }: LabelProps) {
    return (
        <RadixLabel.Root
            ref={ref}
            className={cn(
                "text-sm font-medium leading-none tracking-[-0.005em] text-content-emphasis",
                "peer-disabled:cursor-not-allowed peer-disabled:opacity-50",
                className,
            )}
            {...props}
        />
    );
}
