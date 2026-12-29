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
 * (`OverlayTitle`), and the stand-in goes. The hidden description goes wherever
 * a visible one is shown, `description` prop or not, or the same sentence would
 * be read twice. Vaul's Title and Description are Radix's own, so one pair
 * serves a dialog and a drawer.
 */
import * as Dialog from "@radix-ui/react-dialog";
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

type Named = "title" | "description";

const Shows = createContext<((part: Named) => () => void) | null>(null);

function useShows(part: Named): void {
    const shows = useContext(Shows);
    // Before the paint, and before Radix looks for the title.
    useLayoutEffect(() => shows?.(part), [shows, part]);
}

/** The visible title of a dialog or a sheet, wherever in it that stands. */
export function OverlayTitle(props: ComponentProps<typeof Dialog.Title>) {
    useShows("title");
    return <Dialog.Title {...props} />;
}

/** The visible description of a dialog or a sheet. */
export function OverlayDescription(props: ComponentProps<typeof Dialog.Description>) {
    useShows("description");
    return <Dialog.Description {...props} />;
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
    return {
        hiddenName: (
            <VisuallyHidden.Root>
                {title === undefined && shown.title > 0 ? null : <Dialog.Title>{title ?? fallback}</Dialog.Title>}
                {shown.description > 0 ? null : <Dialog.Description>{description ?? ""}</Dialog.Description>}
            </VisuallyHidden.Root>
        ),
        named: (children: ReactNode) => <Shows.Provider value={shows}>{children}</Shows.Provider>,
    };
}
