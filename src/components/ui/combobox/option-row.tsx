"use client";

import { createElement, isValidElement, type ReactElement, type ReactNode } from "react";

import { cn } from "@inflect/ui/lib/cn";
import { Check2 } from "@inflect/ui/components/ui/icons/glyphs/check2";
import { CheckboxCheckedFill } from "@inflect/ui/components/ui/icons/glyphs/checkbox-checked-fill";
import { CheckboxUnchecked } from "@inflect/ui/components/ui/icons/glyphs/checkbox-unchecked";
import type { Icon } from "../icons/icon-type";
import { Tooltip } from "../tooltip";
import type { ComboboxOption } from "./index";

/** What an option and the "Create" row share, so that both are one list to the eye. */
export const ROW_CLASS =
    "flex items-center cursor-pointer select-none gap-compact rounded-md px-3 py-2 text-left text-sm text-content-default";

/** Draws an icon that was given as a component or as an element. */
export function IconSlot({ icon }: { icon: Icon | ReactElement }) {
    return isValidElement(icon) ? icon : createElement(icon as Icon, { className: "size-4" });
}

export interface OptionRowProps<TMeta> {
    option: ComboboxOption<TMeta>;
    /** The search box, or the list itself, points at the highlighted row by this id. */
    id: string;
    multiple: boolean;
    isChosen: boolean;
    /** The arrow keys or the mouse are on this row. */
    isActive: boolean;
    /** It cannot be picked now. */
    isBlocked: boolean;
    description?: ReactNode;
    right?: ReactNode;
    /** Its place in a list of which only a part is drawn, for a screen reader to count. */
    place?: { index: number; total: number };
    onHover: () => void;
    onPick: () => void;
}

/** One option of the list. */
export function OptionRow<TMeta>({
    option,
    id,
    multiple,
    isChosen,
    isActive,
    isBlocked,
    description,
    right,
    place,
    onHover,
    onPick,
}: OptionRowProps<TMeta>) {
    const Box = isChosen ? CheckboxCheckedFill : CheckboxUnchecked;
    const row = (
        <div
            id={id}
            role="option"
            aria-selected={isChosen}
            aria-disabled={isBlocked}
            aria-posinset={place && place.index + 1}
            aria-setsize={place?.total}
            data-value={option.value}
            data-virtualized-option-index={place?.index}
            data-active={isActive || undefined}
            // The focus stays where the keys are read: in the search box.
            onMouseDown={(event) => event.preventDefault()}
            // A move, not an enter: rows that scroll by under a resting mouse
            // would otherwise take the highlight from the arrow keys.
            onPointerMove={isActive || isBlocked ? undefined : onHover}
            onClick={isBlocked ? undefined : onPick}
            className={cn(
                ROW_CLASS,
                isActive && "bg-bg-subtle",
                isBlocked && "cursor-not-allowed opacity-50",
            )}
        >
            {multiple && (
                <Box
                    aria-hidden="true"
                    className={cn("size-4 shrink-0", !isChosen && "text-content-muted")}
                />
            )}
            {option.icon && (
                <span className="shrink-0">
                    <IconSlot icon={option.icon} />
                </span>
            )}
            <div className="flex min-w-0 grow flex-col">
                <span className={cn("grow break-words", description && "text-content-emphasis")}>
                    {option.label}
                </span>
                {description && (
                    <span className="break-words text-xs text-content-subtle">{description}</span>
                )}
            </div>
            {right}
            {!multiple && isChosen && <Check2 aria-hidden="true" className="size-4 shrink-0" />}
        </div>
    );

    if (!option.disabledTooltip) return row;
    return (
        // A tap does nothing else on a row that cannot be picked, so it may tell why.
        <Tooltip content={option.disabledTooltip} openOnTap>
            {row}
        </Tooltip>
    );
}
