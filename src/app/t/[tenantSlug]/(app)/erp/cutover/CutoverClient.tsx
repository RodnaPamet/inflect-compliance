'use client';

/**
 * The move to ERP (Inflect Business P27), one book and one view at a time:
 *
 *   Restore      ERP on hold after a restore; only then, and then first
 *   Move         who writes each area now, and every planned move
 *   Unconfirmed  what went out and nobody has confirmed
 *   Readiness    what is met, what is missing, what is decided outside ERP
 *
 * The view and the book live in the URL.
 */
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { FilterProvider, useFilterContext, useFilters } from '@/components/ui/filter';
import { ToggleGroup } from '@/components/ui/toggle-group';
import { cutoverViewOf, cutoverViewsFor, RESTORE_HOLD_PATH, type CutoverListWire, type CutoverViewKey, type RestoreWire } from '@/lib/erp/cutover/cutover-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { buildErpCutoverFilters, ERP_CUTOVER_FILTER_KEYS, type CutoverBookOption } from './filter-defs';
import { MoveView } from './MoveView';
import { ReadinessView } from './ReadinessView';
import { RestoreView } from './RestoreView';
import { UnconfirmedView } from './UnconfirmedView';

/** What every view of the page is given. */
export interface CutoverViewProps {
    bookId: string | null;
    books: readonly CutoverBookOption[];
    userId: string | null;
    filterDefs: ReturnType<typeof buildErpCutoverFilters>;
    /** The switch between the views, for the top of each. */
    switcher: ReactNode;
}

interface Props {
    books: CutoverBookOption[];
    initialBookId: string | null;
    /** What the URL asked for; the views offered decide what it means. */
    initialView: string | null;
    serverFilters: Record<string, string>;
    cutovers: CutoverListWire | null;
    restore: RestoreWire;
    userId: string | null;
}

function useFilterDefs(books: readonly CutoverBookOption[]) {
    const tModules = useTranslations('modules');
    const tGroup = useTranslations('common.filterGroups');
    return useMemo(() => buildErpCutoverFilters((k, v) => tModules(k, v as never), (k) => tGroup(k as Parameters<typeof tGroup>[0]), books), [tModules, tGroup, books]);
}

export function CutoverClient(props: Props) {
    const defs = useFilterDefs(props.books);
    const filterCtx = useFilterContext(defs, [...ERP_CUTOVER_FILTER_KEYS], { serverFilters: props.serverFilters });
    return (
        <FilterProvider value={filterCtx}>
            <CutoverInner {...props} filterDefs={defs} />
        </FilterProvider>
    );
}

function writeView(view: CutoverViewKey, bare: boolean): void {
    const url = new URL(window.location.href);
    if (bare) url.searchParams.delete('view');
    else url.searchParams.set('view', view);
    window.history.replaceState(window.history.state, '', url.toString());
}

function CutoverInner({ books, initialBookId, initialView, cutovers, restore, userId, filterDefs }: Props & Pick<CutoverViewProps, 'filterDefs'>) {
    const t = useTranslations('modules');
    const { state } = useFilters();
    const [asked, setAsked] = useState(initialView);
    useEffect(() => {
        const sync = () => setAsked(new URLSearchParams(window.location.search).get('view'));
        window.addEventListener('popstate', sync);
        return () => window.removeEventListener('popstate', sync);
    }, []);
    const restoreRead = useTenantSWR<RestoreWire>(RESTORE_HOLD_PATH, { fallbackData: restore });
    const standing = restoreRead.data ?? restore;
    const view = cutoverViewOf(asked, standing.held);
    const views = cutoverViewsFor(standing.held);
    const go = useCallback(
        (next: string) => {
            const chosen = cutoverViewOf(next, standing.held);
            writeView(chosen, chosen === cutoverViewsFor(standing.held)[0]);
            setAsked(chosen);
        },
        [standing.held],
    );

    const onRestore = useCallback(() => go('restore'), [go]);

    const bookId = state.book?.[0] ?? initialBookId;
    const shared: CutoverViewProps = {
        bookId,
        books,
        userId,
        filterDefs,
        switcher: (
            <ToggleGroup
                size="sm"
                ariaLabel={t('erp.cutover.view.label')}
                selected={view}
                selectAction={go}
                options={views.map((value) => ({ value, id: `erp-cutover-view-${value}`, label: t(`erp.cutover.view.${value}`) }))}
            />
        ),
    };
    // A dialog belongs to the book it was opened for.
    if (view === 'restore') return <RestoreView {...shared} standing={standing} reread={() => void restoreRead.mutate()} />;
    if (view === 'unconfirmed') return <UnconfirmedView key={bookId} {...shared} onRestore={onRestore} />;
    if (view === 'readiness') return <ReadinessView key={bookId} {...shared} />;
    return <MoveView key={bookId} {...shared} initial={bookId === initialBookId ? cutovers : null} />;
}
