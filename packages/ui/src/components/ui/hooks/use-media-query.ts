import { useLayoutEffect, useReducer, useSyncExternalStore } from "react";

export type Device = "mobile" | "tablet" | "desktop";

export interface UseMediaQueryResult {
    /** Null on the server and in the render that hydrates its markup. */
    device: Device | null;
    /** The window's inner size in CSS pixels, undefined while `device` is null. */
    width: number | undefined;
    height: number | undefined;
    isMobile: boolean;
    isTablet: boolean;
    isDesktop: boolean;
}

const TABLET_UP = "(min-width: 640px)";
const DESKTOP_UP = "(min-width: 1024px)";

const UNKNOWN: UseMediaQueryResult = {
    device: null,
    width: undefined,
    height: undefined,
    isMobile: false,
    isTablet: false,
    isDesktop: false,
};

function currentDevice(): Device {
    if (window.matchMedia(DESKTOP_UP).matches) return "desktop";
    if (window.matchMedia(TABLET_UP).matches) return "tablet";
    return "mobile";
}

/**
 * The last answer, shared by every caller. React compares snapshots by
 * identity, so an unchanged window has to give back the same object.
 */
let last = UNKNOWN;

function readWindow(): UseMediaQueryResult {
    if (typeof window.matchMedia !== "function") return UNKNOWN;
    const device = currentDevice();
    const { innerWidth: width, innerHeight: height } = window;
    if (last.device !== device || last.width !== width || last.height !== height) {
        last = {
            device,
            width,
            height,
            isMobile: device === "mobile",
            isTablet: device === "tablet",
            isDesktop: device === "desktop",
        };
    }
    return last;
}

function readServer(): UseMediaQueryResult {
    return UNKNOWN;
}

function onWindowResize(notify: () => void): () => void {
    window.addEventListener("resize", notify);
    return () => window.removeEventListener("resize", notify);
}

/**
 * Which kind of screen this is, and the window's size, kept up to date while
 * the window is resized.
 *
 * The server cannot know the screen, so the server render and the client
 * render that hydrates it both say "unknown". The device is known before the
 * next paint: callers swap a popover for a drawer by it, and a control that is
 * shown and then replaced loses the tap or the focus it took.
 */
export function useMediaQuery(): UseMediaQueryResult {
    const viewport = useSyncExternalStore(onWindowResize, readWindow, readServer);

    // After hydration React compares the snapshot again only in a passive
    // effect, which may run after a paint. Rendering again from a layout
    // effect reads the window before it.
    const [, renderAgain] = useReducer((count: number) => count + 1, 0);
    const unknown = viewport.device === null;
    useLayoutEffect(() => {
        if (unknown) renderAgain();
    }, [unknown]);

    return viewport;
}
