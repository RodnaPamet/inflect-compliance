"use client";

import * as RadixSlider from "@radix-ui/react-slider";

import { cn } from "@inflect/ui/lib/cn";
import { TOUCH_HIT_AREA_CLASS } from "@inflect/ui/components/ui/hit-area";

interface SliderControlProps {
    value: number;
    onChange: (value: number) => void;
    min: number;
    max: number;
    step: number;
    /** The marks, as places on the track. `covered` ones lie on the fill. */
    dots: { percent: number; covered: boolean }[];
    disabled: boolean;
    id?: string;
    ariaLabel?: string;
    ariaLabelledBy?: string;
    ariaDescribedBy?: string;
    /** The text over the thumb. A screen reader hears it instead of the number. */
    thumbLabel?: string;
}

/**
 * The part of `Slider` that needs Radix, in a file of its own so that
 * `slider.tsx` can load it on demand. Import `Slider`, not this.
 *
 * The geometry: the thumb is 26px wide and Radix keeps all of it on the track,
 * so its middle moves between 13px from the left end and 13px from the right
 * end. The fill and the dots are placed in a scale with the same two margins.
 * Then both meet the middle of the thumb at every value, and the fill never
 * comes out on the far side of it.
 */
export function SliderControl({
    value,
    onChange,
    min,
    max,
    step,
    dots,
    disabled,
    id,
    ariaLabel,
    ariaLabelledBy,
    ariaDescribedBy,
    thumbLabel,
}: SliderControlProps) {
    return (
        <RadixSlider.Root
            value={[value]}
            onValueChange={([next]) => {
                if (next !== undefined) onChange(next);
            }}
            min={min}
            max={max}
            step={step}
            disabled={disabled}
            className={cn(
                // As high as the thumb: a tap beside the thin track counts too.
                "relative flex h-full w-full touch-none select-none items-center",
                disabled ? "cursor-not-allowed opacity-50" : "cursor-pointer",
            )}
        >
            <RadixSlider.Track className="relative h-2 w-full overflow-hidden rounded-full bg-bg-subtle">
                <span className="absolute inset-x-3.25 inset-y-0">
                    <RadixSlider.Range
                        className={cn(
                            "absolute h-full bg-content-emphasis",
                            // Fills the left margin of the scale.
                            "before:absolute before:right-full before:h-full before:w-3.25 before:bg-content-emphasis before:content-['']",
                        )}
                    />
                    {dots.map(({ percent, covered }) => (
                        <span
                            key={percent}
                            aria-hidden="true"
                            style={{ left: `${percent}%` }}
                            className={cn(
                                "absolute top-1/2 size-1 -translate-x-1/2 -translate-y-1/2 rounded-full",
                                covered ? "bg-bg-default" : "bg-content-subtle",
                            )}
                        />
                    ))}
                </span>
            </RadixSlider.Track>
            <RadixSlider.Thumb
                id={id}
                aria-label={ariaLabel}
                aria-labelledby={ariaLabelledBy}
                aria-describedby={ariaDescribedBy}
                aria-valuetext={thumbLabel}
                className={cn(
                    "relative block size-6.5 rounded-full border-2 border-content-emphasis bg-bg-default outline-none",
                    "focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-bg-default",
                    TOUCH_HIT_AREA_CLASS,
                )}
            >
                {thumbLabel !== undefined && (
                    <span
                        aria-hidden="true"
                        className="absolute bottom-full left-1/2 -translate-x-1/2 whitespace-nowrap text-xs tabular-nums text-content-emphasis"
                    >
                        {thumbLabel}
                    </span>
                )}
            </RadixSlider.Thumb>
        </RadixSlider.Root>
    );
}
