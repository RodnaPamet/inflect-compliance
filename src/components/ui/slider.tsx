"use client";

import { useTranslations } from "next-intl";
import dynamic from "next/dynamic";
import { useId } from "react";

import { cn } from "@inflect/ui/lib/cn";

/**
 * Loading (#5906): Radix's slider is loaded when a slider first shows. A page
 * that only CAN show one, in a dialog for example, must not carry it in its
 * first load. Until it is there, a bare track holds the place.
 */
const SliderControl = dynamic(
    () => import("./slider-control").then((m) => m.SliderControl),
    { ssr: false, loading: () => <div className="h-2 w-full rounded-full bg-bg-subtle" /> },
);

export interface SliderProps {
    value: number;
    onChange: (value: number) => void;
    min: number;
    max: number;
    step?: number;
    /** Values that get a dot. The default is both ends and the two thirds between. */
    marks?: number[];
    className?: string;
    /** A line of text under the track. */
    hint?: string;
    disabled?: boolean;
    ariaLabel?: string;
    /** The id of a visible label. It wins over `ariaLabel`. */
    ariaLabelledBy?: string;
    /** Goes on the thumb, the element that takes the focus. */
    id?: string;
    /** What a small label over the thumb says. Without it there is none. */
    formatLabel?: (value: number) => string;
}

function thirdsOf(min: number, max: number): number[] {
    const third = (max - min) / 3;
    return [min, min + third, max - third, max];
}

export function Slider({
    value,
    onChange,
    min,
    max,
    step = 1,
    marks = thirdsOf(min, max),
    className,
    hint,
    disabled = false,
    ariaLabel,
    ariaLabelledBy,
    id,
    formatLabel,
}: SliderProps) {
    const t = useTranslations("common.ui");
    const hintId = useId();

    const percentOf = (at: number) =>
        max > min ? (100 * (Math.min(max, Math.max(min, at)) - min)) / (max - min) : 0;

    return (
        <div className={cn("w-full", className)}>
            <span hidden data-value-percent={percentOf(value).toFixed(2)} />
            {/* The height is here, so that it is the same before and after the control loads. */}
            <div className={cn("flex h-6.5 items-center", formatLabel && "mt-5")}>
                <SliderControl
                    value={value}
                    onChange={onChange}
                    min={min}
                    max={max}
                    step={step}
                    dots={[...new Set(marks)].map((at) => ({
                        percent: percentOf(at),
                        covered: at <= value,
                    }))}
                    disabled={disabled}
                    id={id}
                    ariaLabel={ariaLabelledBy ? undefined : (ariaLabel ?? t("slider"))}
                    ariaLabelledBy={ariaLabelledBy}
                    ariaDescribedBy={hint ? hintId : undefined}
                    thumbLabel={formatLabel?.(value)}
                />
            </div>
            {hint && (
                <p id={hintId} className="mt-1 text-xs text-content-muted">
                    {hint}
                </p>
            )}
        </div>
    );
}
