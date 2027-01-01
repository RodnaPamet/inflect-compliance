"use client";

import { useTranslations } from "next-intl";
import {
    useState,
    type ComponentPropsWithoutRef,
    type KeyboardEvent,
    type MouseEvent,
} from "react";

import { cn } from "@inflect/ui/lib/cn";
import { Minus } from "@inflect/ui/components/ui/icons/glyphs/minus";
import { Plus } from "@inflect/ui/components/ui/icons/glyphs/plus";

export interface NumberStepperProps
    extends Omit<ComponentPropsWithoutRef<"div">, "children" | "defaultValue" | "onChange" | "role"> {
    value: number;
    /** Called with a number that is already inside `min` and `max`. */
    onChange: (value: number) => void;
    min?: number;
    max?: number;
    /** How far one press of a button or an arrow key goes. */
    step?: number;
    disabled?: boolean;
    /** Goes on the field, so that a `<label htmlFor>` reaches it. */
    id?: string;
    /** How the value reads while nobody edits it, with a unit for example. */
    formatValue?: (value: number) => string;
    decrementAriaLabel?: string;
    incrementAriaLabel?: string;
    /** The field's name. With an `id` and no name of its own, the label that points at the `id` names it. */
    ariaLabel?: string;
    size?: "default" | "sm";
    /** `FormField` sets it on the field of an error. */
    invalid?: boolean;
}

const FRAME_SIZE = {
    default: "h-10 p-1 text-sm",
    sm: "h-8 p-0.5 text-xs",
};

const BUTTON_WIDTH = {
    default: "w-16",
    sm: "w-10",
};

const FOCUS_RING = "outline-none focus-visible:ring-2 focus-visible:ring-ring";

const DOWN_KEYS = ["ArrowLeft", "ArrowDown"];
const UP_KEYS = ["ArrowRight", "ArrowUp"];

/** The number a text stands for, or null while it is empty or only begun. */
function numberIn(text: string): number | null {
    const trimmed = text.trim();
    return /^[+-]?(\d+\.?\d*|\.\d+)$/.test(trimmed) ? Number(trimmed) : null;
}

/**
 * The press that focuses the field would also set the caret, which undoes the
 * selection. So that first press only focuses.
 */
function focusWithoutCaret(event: MouseEvent<HTMLInputElement>) {
    if (event.button !== 0 || document.activeElement === event.currentTarget) return;
    event.preventDefault();
    event.currentTarget.focus();
}

/** A number between two buttons, which can be stepped or typed. */
export function NumberStepper({
    value,
    onChange,
    min = -Infinity,
    max = Infinity,
    step = 1,
    disabled = false,
    className,
    id,
    formatValue,
    decrementAriaLabel,
    incrementAriaLabel,
    ariaLabel,
    size = "default",
    invalid = false,
    "aria-describedby": describedBy,
    "aria-invalid": ariaInvalid,
    "aria-required": ariaRequired,
    ...props
}: NumberStepperProps) {
    const t = useTranslations("common.ui");
    const [focused, setFocused] = useState(false);
    // What was typed, as it was typed. Null means that the field shows `value`,
    // so a value that changes from outside needs no copying.
    const [typed, setTyped] = useState<string | null>(null);

    const hold = (next: number) => Math.min(max, Math.max(min, next));
    const atMin = value <= min;
    const atMax = value >= max;
    // A field that becomes disabled under the cursor reports no blur.
    const formatted = formatValue && (disabled || !focused) ? formatValue(value) : null;

    const stepBy = (amount: number) => {
        setTyped(null);
        onChange(hold(value + amount));
    };

    const handleType = (text: string) => {
        setTyped(text);
        const next = numberIn(text);
        if (next !== null) onChange(hold(next));
    };

    const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
        if (event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return;
        if (DOWN_KEYS.includes(event.key)) {
            event.preventDefault();
            if (!atMin) stepBy(-step);
        } else if (UP_KEYS.includes(event.key)) {
            event.preventDefault();
            if (!atMax) stepBy(step);
        } else if (event.key === "Enter") {
            // It says that the number is typed, and shows what became of it.
            // It never sends the form around it: after the arrows or a
            // number, Enter means the number and not the whole form.
            event.preventDefault();
            setTyped(null);
        } else if (event.key === "Escape") {
            setTyped(null);
            event.currentTarget.blur();
        }
    };

    const buttonClass = cn(
        "flex h-full shrink-0 items-center justify-center rounded-md pointer-coarse:min-w-11",
        "text-content-muted transition-colors hover:bg-bg-muted hover:text-content-emphasis",
        // A stepper that is disabled as a whole is dimmed once, by its frame.
        "disabled:pointer-events-none",
        !disabled && "disabled:opacity-50",
        FOCUS_RING,
        BUTTON_WIDTH[size],
    );

    return (
        <div
            {...props}
            role="group"
            aria-disabled={disabled || undefined}
            className={cn(
                "flex w-full items-center rounded-lg border border-border-subtle bg-bg-default text-content-emphasis",
                FRAME_SIZE[size],
                // An input can carry no enlarged hit area of its own, so on a
                // touch screen the frame grows and what is in it fills it.
                "pointer-coarse:h-12 pointer-coarse:p-0",
                invalid && "border-border-error",
                disabled && "cursor-not-allowed opacity-50",
                className,
            )}
        >
            <button
                type="button"
                aria-label={decrementAriaLabel ?? t("decrease")}
                disabled={disabled || atMin}
                onClick={() => stepBy(-step)}
                className={buttonClass}
            >
                <Minus className="size-4" aria-hidden="true" />
            </button>
            <div className="relative h-full min-w-0 flex-1">
                <input
                    id={id}
                    type="text"
                    role="spinbutton"
                    inputMode="numeric"
                    autoComplete="off"
                    disabled={disabled}
                    value={typed ?? String(value)}
                    onChange={(event) => handleType(event.target.value)}
                    onKeyDown={handleKeyDown}
                    onMouseDown={focusWithoutCaret}
                    onFocus={(event) => {
                        setFocused(true);
                        // Typing then replaces the number.
                        event.currentTarget.select();
                    }}
                    onBlur={() => {
                        setFocused(false);
                        setTyped(null);
                    }}
                    aria-label={ariaLabel ?? (id ? undefined : t("numberInput"))}
                    aria-valuenow={value}
                    aria-valuemin={Number.isFinite(min) ? min : undefined}
                    aria-valuemax={Number.isFinite(max) ? max : undefined}
                    aria-valuetext={formatValue?.(value)}
                    aria-describedby={describedBy}
                    aria-invalid={ariaInvalid ?? (invalid || undefined)}
                    aria-required={ariaRequired}
                    className={cn(
                        "h-full w-full rounded-md bg-transparent text-center tabular-nums",
                        "disabled:cursor-not-allowed",
                        FOCUS_RING,
                        formatted !== null && "text-transparent",
                    )}
                />
                {formatted !== null && (
                    // Only paint: a press goes through to the field, and a
                    // screen reader hears the field's `aria-valuetext`.
                    <span
                        aria-hidden="true"
                        className="pointer-events-none absolute inset-0 flex items-center justify-center px-1"
                    >
                        <span className="truncate tabular-nums">{formatted}</span>
                    </span>
                )}
            </div>
            <button
                type="button"
                aria-label={incrementAriaLabel ?? t("increase")}
                disabled={disabled || atMax}
                onClick={() => stepBy(step)}
                className={buttonClass}
            >
                <Plus className="size-4" aria-hidden="true" />
            </button>
        </div>
    );
}

export default NumberStepper;
