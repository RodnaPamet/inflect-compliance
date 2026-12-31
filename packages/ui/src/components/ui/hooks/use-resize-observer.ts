import { useEffect, useState, type RefObject } from "react";

/**
 * The latest `ResizeObserverEntry` of the element in `ref`, or undefined until
 * the browser reports the first one.
 *
 * Where `ResizeObserver` does not exist (the server, jsdom) nothing is ever
 * reported, so a caller must be able to live with undefined.
 */
export function useResizeObserver(
    ref: RefObject<Element | null>,
): ResizeObserverEntry | undefined {
    const [latest, setLatest] = useState<ResizeObserverEntry>();

    useEffect(() => {
        const element = ref.current;
        if (!element || typeof ResizeObserver === "undefined") return;

        const observer = new ResizeObserver((entries) => {
            // One element is watched. Should a batch hold more than one entry
            // for it, the last is the current size.
            setLatest(entries[entries.length - 1]);
        });
        observer.observe(element);
        return () => observer.disconnect();
    }, [ref]);

    return latest;
}
