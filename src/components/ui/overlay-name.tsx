"use client";

/**
 * What a dialog or a sheet is called, and what describes it.
 *
 * Radix gives every `Dialog.Title` of one surface the same id, and a screen
 * reader reads the first one in the document. A `Dialog.Description` has an id
 * of its own, and a surface is described by all of them, one after the other.
 * `<Modal>` and `<Sheet>` each rendered a hidden title of their own above the
 * one their header shows, so a surface that was named in its header alone was
 * announced as "Dialog" (#6855).
 *
 * So the hidden title stands where the surface was given a `title` prop, or
 * where nothing else names it. A visible title says that it is there
 * (`OverlayTitle`), and the stand-in goes. Where the surface was given a
 * `description` prop, that one describes it, and the header's is an ordinary
 * paragraph: with both, the same sentence would be read twice. Vaul's Title and
 * Description are Radix's own, so one pair serves a dialog and a drawer.
 *
 * A surface has ONE `Dialog.Title` in every render. Radix counts them, and a
 * development build warns about a second one, also when the second is there
 * for a single render. So a visible title is Radix's only in a render where the
 * surface renders no hidden one, and is an ordinary heading otherwise: beside a
 * `title` prop for good, and beside the stand-in for the one render it takes
 * the stand-in to go. And the stand-in waits for the content's first layout,
 * when its visible title, if it has one, has said so.
 */
import * as Dialog from "@radix-ui/react-dialog";
import { Slot } from "@radix-ui/react-slot";
import * as VisuallyHidden from "@radix-ui/react-visually-hidden";
import {
    createContext,
    useCallback,
    useContext,
    useLayoutEffect,
    useState,
    type ComponentProps,
    type ReactNode,
} from "react";

import { Heading } from "@/components/ui/typography";

type Named = "title" | "description";

const Shows = createContext<((part: Named) => () => void) | null>(null);

/** Whether the surface describes itself, by its `description` prop. */
const Described = createContext(false);

/**
 * Whether a visible title is the surface's `Dialog.Title` in this render: the
 * surface renders no hidden one. Outside a surface of ours it always is.
 */
const VisibleTitleNames = createContext(true);

function useShows(part: Named): void {
    const shows = useContext(Shows);
    // Before the paint, and before Radix looks for the title.
    useLayoutEffect(() => shows?.(part), [shows, part]);
}

/** The visible title of a dialog or a sheet, wherever in it that stands. */
export function OverlayTitle({ asChild, ...props }: ComponentProps<typeof Dialog.Title>) {
    useShows("title");
    if (useContext(VisibleTitleNames)) return <Dialog.Title asChild={asChild} {...props} />;
    // What Radix would render, without the dialog's title id: the child it was
    // given, or a second-level heading. The sheet's title is the one caller
    // without a child, and its classes are that level's own.
    return asChild ? <Slot {...props} /> : <Heading level={2} {...props} />;
}

/** Tells the surface when its content has been laid out, and when it is gone. */
function ContentLaidOut({ onChange }: { onChange: (laidOut: boolean) => void }) {
    useLayoutEffect(() => {
        onChange(true);
        return () => onChange(false);
    }, [onChange]);
    return null;
}

/** The visible description of a dialog or a sheet. */
export function OverlayDescription({ asChild, ...props }: ComponentProps<typeof Dialog.Description>) {
    useShows("description");
    if (!useContext(Described)) return <Dialog.Description asChild={asChild} {...props} />;
    return asChild ? <>{props.children}</> : <p {...props} />;
}

/**
 * In the surface: the hidden pair to render first in its content, and what to
 * put around its children so that their title is heard of. `fallback` names a
 * surface that nothing else does.
 */
export function useOverlayName({ title, description, fallback }: { title?: string; description?: string; fallback: string }) {
    const [shown, setShown] = useState({ title: 0, description: 0 });
    const shows = useCallback((part: Named) => {
        const count = (by: number) => setShown((now) => ({ ...now, [part]: now[part] + by }));
        count(1);
        return () => count(-1);
    }, []);
    // Until the content's first layout nothing has said whether it shows a
    // title, so the stand-in is not there yet to be a second one.
    const [laidOut, setLaidOut] = useState(false);
    const hiddenTitle = title !== undefined || (laidOut && shown.title === 0);
    return {
        hiddenName: (
            <VisuallyHidden.Root>
                <ContentLaidOut onChange={setLaidOut} />
                {hiddenTitle ? <Dialog.Title>{title ?? fallback}</Dialog.Title> : null}
                {description === undefined && shown.description > 0 ? null : <Dialog.Description>{description ?? ""}</Dialog.Description>}
            </VisuallyHidden.Root>
        ),
        named: (children: ReactNode) => (
            <Shows.Provider value={shows}>
                <VisibleTitleNames.Provider value={!hiddenTitle}>
                    <Described.Provider value={description !== undefined}>{children}</Described.Provider>
                </VisibleTitleNames.Provider>
            </Shows.Provider>
        ),
    };
}
