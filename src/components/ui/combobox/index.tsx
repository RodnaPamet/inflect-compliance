"use client";

import { ChevronDown } from "lucide-react";
import { useTranslations } from "next-intl";
import {
    cloneElement,
    Fragment,
    isValidElement,
    useEffect,
    useReducer,
    useRef,
    useState,
    useSyncExternalStore,
    type ButtonHTMLAttributes,
    type ReactElement,
    type ReactNode,
} from "react";

import { cn } from "@inflect/ui/lib/cn";
import { Button, type ButtonProps } from "../button";
import type { Icon } from "../icons/icon-type";
import { Popover } from "../popover";
import { ComboboxPanel } from "./combobox-panel";
import { getComboboxMessages } from "./messages";
import { IconSlot } from "./option-row";

export { COMBOBOX_DEFAULT_MESSAGES } from "./messages";
export { COMBOBOX_VIRTUALIZE_THRESHOLD } from "./virtualized-options";

export type ComboboxOption<TMeta = unknown> = {
    /** What tells the option from the others. A search finds it too. */
    value: string;
    label: string | ReactNode;
    icon?: Icon | ReactElement;
    /** Why it cannot be picked. With a reason the option is dimmed. */
    disabledTooltip?: ReactNode;
    /** Whatever the page wants back with the option. */
    meta?: TMeta;
    /** Draws a line under it while nothing is searched. */
    separatorAfter?: boolean;
    /** Stands above the others, also above what is chosen. */
    first?: boolean;
    /** Other words that a search finds it by. */
    keywords?: string[];
};

interface ComboboxProps<TMultiple extends boolean | undefined, TMeta> {
    /** Several options can be chosen. It decides what `selected` and `setSelected` hold. */
    multiple?: TMultiple;
    selected: TMultiple extends true ? ComboboxOption<TMeta>[] : ComboboxOption<TMeta> | null;
    /** Gets the new choice. For one value that is null when the chosen option is picked again. */
    setSelected?: TMultiple extends true
        ? (options: ComboboxOption<TMeta>[]) => void
        : (option: ComboboxOption<TMeta> | null) => void;
    /** Gets the option that was picked, chosen before or not. */
    onSelect?: (option: ComboboxOption<TMeta>) => void;
    /** Undefined while they are loading. */
    options?: ComboboxOption<TMeta>[];
    loading?: boolean;
    /** How many can be chosen; 0 is none. */
    maxSelected?: number;

    /** Goes on the trigger, so that a `<label htmlFor>` names the picker. */
    id?: string;
    /** With it a form gets the value, or several joined with ",". */
    name?: string;
    disabled?: boolean;
    /** Tells a screen reader; it does not stop a form. */
    required?: boolean;
    invalid?: boolean;
    "aria-invalid"?: boolean | "true" | "false";
    "aria-describedby"?: string;
    "aria-required"?: boolean;
    "aria-label"?: string;
    "data-testid"?: string;

    placeholder?: ReactNode;
    searchPlaceholder?: string;
    /** Shown when nothing matches. */
    emptyState?: ReactNode;

    /** Offers to create what was typed. False, or a failure, keeps the list open with the text. */
    onCreate?: (search: string) => Promise<boolean>;
    createLabel?: (search: string) => ReactNode;

    /** For a page that opens and closes the list itself, together with `onOpenChange`. */
    open?: boolean;
    onOpenChange?: (open: boolean) => void;
    onSearchChange?: (search: string) => void;
    /** False when the page searches: it then gives the matching options, in its order. */
    shouldFilter?: boolean;
    hideSearch?: boolean;
    /** A dropdown on a phone too, instead of a bottom sheet. */
    forceDropdown?: boolean;
    /** The list is at least as wide as the trigger. */
    matchTriggerWidth?: boolean;

    /** Shows the arrow at the end of the trigger. */
    caret?: boolean;
    icon?: Icon | ReactElement;
    /** An element to open the list with, instead of the button. */
    trigger?: ReactNode;
    buttonProps?: ButtonProps & { "data-testid"?: string };
    labelProps?: { className?: string };
    optionDescription?: (option: ComboboxOption<TMeta>) => ReactNode;
    /** What stands at the end of an option's row. */
    optionRight?: (option: ComboboxOption<TMeta>) => ReactNode;
}

type TriggerAttributes = ButtonHTMLAttributes<HTMLButtonElement> & {
    "data-invalid"?: string;
    "data-testid"?: string;
};

/** The words of the `<label>`s of a button, without the mark of a required field. */
function labelTextOf(id: string | undefined): string {
    const field = id ? document.getElementById(id) : null;
    if (!(field instanceof HTMLButtonElement)) return "";
    return Array.from(field.labels, (label) => {
        const words = label.cloneNode(true) as HTMLElement;
        words.querySelectorAll('[aria-hidden="true"], button').forEach((part) => part.remove());
        return words.textContent?.trim() ?? "";
    })
        .filter(Boolean)
        .join(" ");
}

const tellsNothing = () => () => {};

/**
 * The text of the label that points at the field, "" without one. The label
 * is the page's and may come after the picker, so the page is asked after each
 * render, and once more when the field gets the focus.
 */
function useLabelText(id: string | undefined) {
    const [, renderAgain] = useReducer((times: number) => times + 1, 0);
    const text = useSyncExternalStore(
        tellsNothing,
        () => labelTextOf(id),
        () => "",
    );
    const checkAgain = () => {
        if (labelTextOf(id) !== text) renderAgain();
    };
    return [text, checkAgain] as const;
}

/** Tells the page each new text of the search box. */
function useSearchReport(search: string, onSearchChange?: (search: string) => void) {
    const report = useRef(onSearchChange);
    useEffect(() => {
        report.current = onSearchChange;
    });
    useEffect(() => {
        report.current?.(search);
    }, [search]);
}

/** A picker of one or several options out of a list, with a search box. */
export function Combobox<
    TMultiple extends boolean | undefined = undefined,
    TMeta = unknown,
>({
    multiple,
    selected,
    setSelected,
    onSelect,
    options,
    loading = false,
    maxSelected,
    id,
    name,
    disabled,
    required,
    invalid,
    "aria-invalid": ariaInvalid,
    "aria-describedby": describedBy,
    "aria-required": ariaRequired,
    "aria-label": ariaLabel,
    "data-testid": testId,
    placeholder,
    searchPlaceholder,
    emptyState,
    onCreate,
    createLabel,
    open,
    onOpenChange,
    onSearchChange,
    shouldFilter = true,
    hideSearch = false,
    forceDropdown = false,
    matchTriggerWidth = false,
    caret = false,
    icon,
    trigger,
    buttonProps,
    labelProps,
    optionDescription,
    optionRight,
}: ComboboxProps<TMultiple, TMeta>) {
    const t = useTranslations("ui.combobox");
    const messages = getComboboxMessages(t);
    const panel = useRef<HTMLDivElement>(null);

    // ── The choice ──
    // TypeScript does not tell one value from several by `multiple` in here.
    // The props above have paired them already.
    const current = selected as ComboboxOption<TMeta> | ComboboxOption<TMeta>[] | null;
    const setChoice = setSelected as ((next: typeof current) => void) | undefined;
    const isMultiple = multiple === true;
    const chosen = Array.isArray(current) ? current : current ? [current] : [];

    // ── Open and closed ──
    const [ownOpen, setOwnOpen] = useState(false);
    const isOpen = open ?? ownOpen;
    const changeOpen = (next: boolean) => {
        setOwnOpen(next);
        onOpenChange?.(next);
    };

    const [search, setSearch] = useState("");
    // Whoever closed it, a closed picker keeps no search.
    if (!isOpen && search !== "") setSearch("");
    useSearchReport(search, onSearchChange);

    const pick = (option: ComboboxOption<TMeta>) => {
        const isChosen = chosen.some(({ value }) => value === option.value);
        onSelect?.(option);
        if (isMultiple) {
            setChoice?.(
                isChosen
                    ? chosen.filter(({ value }) => value !== option.value)
                    : [...chosen, option],
            );
            return;
        }
        setChoice?.(isChosen ? null : option);
        changeOpen(false);
    };

    const [isCreating, setIsCreating] = useState(false);
    const create = async () => {
        if (!onCreate || isCreating) return;
        setIsCreating(true);
        let isCreated = false;
        try {
            isCreated = await onCreate(search);
        } catch {
            // To say why is the page's: here a failure is the same as a "no".
        } finally {
            setIsCreating(false);
        }
        if (isCreated) changeOpen(false);
    };

    // ── The names ──
    const ownTrigger = isValidElement<TriggerAttributes>(trigger) ? trigger : null;
    const givenName =
        buttonProps?.["aria-label"] ?? ariaLabel ?? ownTrigger?.props["aria-label"];
    const [labelText, checkLabel] = useLabelText(givenName ? undefined : id);
    const shownPlaceholder = placeholder === undefined ? messages.placeholder : placeholder;
    const chosenText = chosen
        .map(({ label }) => label)
        .filter((label) => typeof label === "string")
        .join(", ");
    // A combobox is not named by what stands in it, and an `aria-label` would
    // hide the field's own label (#6856).
    const fallbackName =
        chosenText ||
        (typeof shownPlaceholder === "string" && shownPlaceholder) ||
        t("triggerLabel");
    const listLabel = givenName || labelText || t("listLabel");

    const isInvalid = Boolean(invalid) || ariaInvalid === true || ariaInvalid === "true";
    const attributes: TriggerAttributes = {
        id,
        disabled: disabled || buttonProps?.disabled,
        role: "combobox",
        "aria-haspopup": "listbox",
        "aria-label": givenName || (labelText ? undefined : fallbackName),
        "aria-invalid": isInvalid || undefined,
        "aria-describedby": describedBy,
        "aria-required": required || ariaRequired || undefined,
        "data-invalid": isInvalid ? "" : undefined,
        "data-testid": buttonProps?.["data-testid"] ?? testId,
        onFocus: checkLabel,
    };

    return (
        <>
            <Popover
                openPopover={isOpen}
                setOpenPopover={changeOpen}
                align="start"
                forceDropdown={forceDropdown}
                contentLabel={listLabel}
                popoverContentClassName={cn(
                    "max-w-[calc(100vw-1rem)]",
                    // At least as wide, never exactly: a narrow trigger would cut the options.
                    matchTriggerWidth && "sm:min-w-[var(--radix-popover-trigger-width)]",
                )}
                onOpenAutoFocus={(event) => {
                    event.preventDefault();
                    // The search box, or the list when there is none.
                    panel.current
                        ?.querySelector<HTMLElement>('[role="combobox"], [role="listbox"]')
                        ?.focus({ preventScroll: true });
                }}
                onEscapeKeyDown={(event) => {
                    // Only the list closes: the dialog or the page around it hears no Escape.
                    event.preventDefault();
                    event.stopPropagation();
                    changeOpen(false);
                }}
                // A dialog around the picker stops the wheel of everything outside itself.
                onWheel={(event) => event.stopPropagation()}
                content={
                    <ComboboxPanel
                        ref={panel}
                        options={loading ? undefined : options}
                        chosen={chosen}
                        multiple={isMultiple}
                        maxSelected={maxSelected}
                        onPick={pick}
                        onClose={() => changeOpen(false)}
                        search={search}
                        onSearch={setSearch}
                        shouldFilter={shouldFilter}
                        hideSearch={hideSearch}
                        searchPlaceholder={searchPlaceholder ?? messages.searchPlaceholder}
                        emptyState={emptyState ?? messages.emptyState}
                        createLabel={onCreate && (createLabel ?? messages.createLabel)}
                        isCreating={isCreating}
                        onCreate={create}
                        listLabel={listLabel}
                        matchTriggerWidth={matchTriggerWidth}
                        optionRight={optionRight}
                        optionDescription={optionDescription}
                    />
                }
            >
                {ownTrigger ? (
                    cloneElement(ownTrigger, { ...attributes, ...ownTrigger.props })
                ) : (
                    <Button
                        type="button"
                        variant="secondary"
                        {...buttonProps}
                        {...attributes}
                        icon={icon && <IconSlot icon={icon} />}
                        textWrapperClassName={cn("grow text-left", labelProps?.className)}
                        right={
                            caret && (
                                <ChevronDown
                                    aria-hidden="true"
                                    className={cn(
                                        "ml-auto size-4 shrink-0 text-content-muted transition-transform duration-100 ease-out motion-reduce:transition-none",
                                        isOpen && "rotate-180",
                                    )}
                                />
                            )
                        }
                        className={cn(
                            "max-w-full",
                            buttonProps?.className,
                            isInvalid && "border-border-error",
                        )}
                    >
                        {chosen.length > 0
                            ? chosen.map(({ value, label }, index) => (
                                  <Fragment key={value}>
                                      {index > 0 && ", "}
                                      {label}
                                  </Fragment>
                              ))
                            : shownPlaceholder}
                    </Button>
                )}
            </Popover>
            {name && (
                <input type="hidden" name={name} value={chosen.map(({ value }) => value).join(",")} />
            )}
        </>
    );
}
