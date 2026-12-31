'use client';

/**
 * What the assistant can see of the page you are on (#3841).
 *
 * A provider rather than a prop drilled from every page, because the launcher
 * mounts once in `AppShell` and the pages that have context to offer are
 * dozens of levels away from it. A page that has nothing to add registers
 * nothing and the assistant simply gets the route.
 *
 * The route is read from `usePathname()` rather than reported by pages, so the
 * baseline context is correct on every page with no per-page wiring — the same
 * reason the launcher mounts in the shell.
 */

import { createContext, useCallback, useContext, useMemo, useState, useSyncExternalStore } from 'react';
import { usePathname } from 'next/navigation';

/**
 * The parts a page can contribute. Mirrors `PageContextSchema` on the server,
 * minus `route`, which the provider supplies itself.
 */
export interface AssistantPageFacts {
    /** The entity type in view, as a slug: `control`, `risk`, `vendor`. */
    entity?: string;
    /** Visible filter state, as the query-parameter pairs the user can see. */
    filters?: Record<string, string>;
    /**
     * What the page shows and its address does not say, or says otherwise: a list
     * that opened on a default. Laid over the filters of the address, which stay;
     * `null` takes one of them away.
     */
    shown?: Record<string, string | null>;
    /** Ids the user has selected, when the surface supports selection. */
    selectedIds?: string[];
}

interface AssistantPageContextValue {
    facts: AssistantPageFacts;
    /**
     * Replace this page's contribution.
     *
     * Replace rather than merge: a filter the user has CLEARED must disappear
     * from the context, and a merge would keep reporting it. Stale context is
     * worse than none — it produces a confident answer about a filter that is
     * no longer applied.
     */
    setFacts: (facts: AssistantPageFacts) => void;
}

const AssistantPageContextCtx = createContext<AssistantPageContextValue | null>(null);

export function AssistantPageContextProvider({ children }: { children: React.ReactNode }) {
    const [facts, setFacts] = useState<AssistantPageFacts>({});
    const value = useMemo<AssistantPageContextValue>(() => ({ facts, setFacts }), [facts]);
    return (
        <AssistantPageContextCtx.Provider value={value}>
            {children}
        </AssistantPageContextCtx.Provider>
    );
}

/**
 * Register this page's contribution to the assistant's context.
 *
 * Returns a setter rather than taking the facts directly so the caller decides
 * when to report — a list page reports after its filters resolve, not on every
 * render while they are still undefined.
 */
export function useReportAssistantContext(): (facts: AssistantPageFacts) => void {
    // The setter alone, which never changes: the context's value does with every
    // report, so a callback that hung on it called an effect that reports again,
    // without end.
    const report = useContext(AssistantPageContextCtx)?.setFacts;
    // No provider is not an error: the assistant is feature-gated, and a page
    // rendered with the launcher switched off should not throw for calling a
    // hook that now has nowhere to report to.
    return useCallback(
        (facts: AssistantPageFacts) => {
            report?.(facts);
        },
        [report],
    );
}

/**
 * The context to send with a question, in the server's wire shape.
 *
 * Empty collections are OMITTED rather than sent as `{}` / `[]`: the server
 * distinguishes "no filters" from "filters, none of them set", and an empty
 * object reaching the prompt would read as the latter.
 */
/**
 * Keys and values the server's `PageContextSchema` will accept.
 *
 * Mirrored here so an unacceptable param is never sent as it is. The server
 * rejects the whole body on a schema violation, so one filter value containing
 * a comma would cost the user their entire turn. `filterValue` below says what
 * goes in its place.
 */
const FILTER_KEY_OK = /^[A-Za-z0-9_-]{1,40}$/;
const FILTER_VALUE_OK = /^[A-Za-z0-9 _.:+-]{1,80}$/;
const RECORD_ID_OK = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * Query params that are not filter state.
 *
 * `ids` is the selection and is reported as such. The rest are view
 * mechanics — reporting a page number as a "filter" would invite the model to
 * reason about it as one.
 */
const NOT_FILTERS = new Set(['ids', 'page', 'cursor', 'sort', 'dir', 'tab', 'view']);

/** How many filters are worth sending. Past this it is not filter state. */
const MAX_FILTERS = 20;

/**
 * What stands for a filter whose value is not sent (Islestone module 6.4a):
 * two or more values too long for the schema together, and one it does not
 * admit, such as a search in Bulgarian. The filter is named all the same. The
 * assistant then knows the list is narrower than what it reads, where a filter
 * left out would let it answer about a list nobody is looking at.
 */
const SEVERAL = 'several';
const NOT_SHOWN = 'not-shown';
/** Filters whose NAME the schema does not admit (a custom field's, `cf.<id>`), under one that it does. */
const OTHER_FILTERS = 'otherFilters';

/** A filter's value in the server's shape. A list page joins several with commas, which the schema has not. */
function filterValue(key: string, value: string): string {
    const values = key === 'q' ? [value] : value.split(',').filter(Boolean);
    const joined = values.join(' ');
    // A value with a space in it would read as two among several.
    if (FILTER_VALUE_OK.test(joined) && (values.length <= 1 || !values.some((v) => v.includes(' ')))) return joined;
    return values.length > 1 ? SEVERAL : NOT_SHOWN;
}
const MAX_SELECTED_IDS = 50;

const neverTells = (): (() => void) => () => {};

/**
 * The address as it is now, read again whenever the reader is drawn. Not
 * `useSearchParams`: a page that keeps its filters in the address with
 * `history.replaceState(history.state, …)` is not seen by the router, and some
 * thirty pages do (#6958). The question would name filters nobody has on.
 */
const useAddressQuery = (): string => useSyncExternalStore(neverTells, () => window.location.search, () => '');

export function useAssistantPageContext(): {
    route: string;
    entity?: string;
    filters?: Record<string, string>;
    selectedIds?: string[];
} {
    const pathname = usePathname();
    const query = useAddressQuery();
    const ctx = useContext(AssistantPageContextCtx);
    const facts = ctx?.facts ?? {};

    // The URL is the baseline source of filter state, not a per-page report.
    //
    // This product serialises filters into the query string —
    // `filterStateToUrlParams` in `src/components/ui/filter/filter-state.ts`,
    // and the controls list writes them with an `ids` param alongside. Reading
    // them here is the same move as reading the route from `usePathname`: it
    // makes the context correct on every list page with NO per-page wiring,
    // which is what stops the capability shipping with no caller.
    //
    // `useReportAssistantContext` remains for what the URL cannot carry — the
    // entity type, and a selection held only in component state. A page's own
    // report WINS over the URL, because a page that bothers to report knows
    // better than this generic reading does.
    const fromUrl = useMemo(() => {
        const filters: Record<string, string> = {};
        const ids: string[] = [];
        for (const [key, value] of new URLSearchParams(query).entries()) {
            if (key === 'ids') {
                for (const id of value.split(',')) {
                    if (RECORD_ID_OK.test(id) && ids.length < MAX_SELECTED_IDS) ids.push(id);
                }
                continue;
            }
            if (NOT_FILTERS.has(key)) continue;
            if (value.trim() === '') continue;
            const named = FILTER_KEY_OK.test(key);
            if (Object.keys(filters).length >= MAX_FILTERS) break;
            filters[named ? key : OTHER_FILTERS] = named ? filterValue(key, value) : SEVERAL;
        }
        return { filters, ids };
    }, [query]);

    return useMemo(() => {
        const filters = { ...(facts.filters ?? fromUrl.filters) };
        for (const [key, value] of Object.entries(facts.shown ?? {})) {
            if (value === null) delete filters[key];
            else filters[key] = value;
        }
        const selectedIds = facts.selectedIds ?? fromUrl.ids;
        return {
            route: pathname ?? '/',
            ...(facts.entity === undefined ? {} : { entity: facts.entity }),
            ...(Object.keys(filters).length === 0 ? {} : { filters }),
            ...(selectedIds.length === 0 ? {} : { selectedIds }),
        };
    }, [pathname, facts.entity, facts.filters, facts.shown, facts.selectedIds, fromUrl]);
}
