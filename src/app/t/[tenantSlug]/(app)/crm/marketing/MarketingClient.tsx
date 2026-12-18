'use client';

/**
 * CRM marketing's hub (Inflect Business P09.1b, P09.2b): a marketer's lists,
 * the campaigns, and the suppression list, one view at a time. The view and
 * its scope (in use or archived; for stops, in force or every fact) live in
 * the URL, written with `replaceState`, so a reload or a shared link opens the
 * same thing. A campaign opens on its own page.
 *
 * Each reader sees the views the server lets them open (`MarketingAccess`):
 * a sales manager who reads only the suppression list sees it alone, without
 * the switch. Above every view, the workspace's campaign hold, when there is
 * one, with its release for a sales manager.
 */
import { useCallback, useEffect, useState } from 'react';
import { ToggleGroup } from '@/components/ui/toggle-group';
import type { CrmPage } from '../_shared/crm-ui';
import { useCrmT } from '../_shared/use-crm-ui';
import { CampaignsView } from './CampaignsView';
import { DispatchHoldBanner } from './DispatchHoldBanner';
import { ListsView } from './ListsView';
import { SuppressionsView } from './SuppressionsView';
import {
    MARKETING_SCOPES,
    marketingScopeOf,
    marketingViewOf,
    marketingViewsFor,
    type MarketingAccess,
    type CampaignWire,
    type MarketingListWire,
    type MarketingScope,
    type MarketingView,
    type SuppressionWire,
} from './marketing-ui';

/** The first page the server read, for the view it read it for. */
export type MarketingFirstPage =
    | ({ view: 'lists' } & CrmPage<MarketingListWire>)
    | ({ view: 'campaigns' } & CrmPage<CampaignWire>)
    | ({ view: 'suppressions' } & CrmPage<SuppressionWire>);

export interface MarketingLocation {
    view: MarketingView;
    scope: MarketingScope;
}

interface Props {
    initial: MarketingFirstPage;
    /** The API path the server read `initial` with. */
    initialPath: string;
    initialLocation: MarketingLocation;
    /** Which views the reader may open. */
    access: MarketingAccess;
    /** Holds `crm.team_manage` in person: may lift a stop. */
    liftsSuppressions: boolean;
}

function readLocation(access: MarketingAccess): MarketingLocation {
    const params = new URLSearchParams(window.location.search);
    return { view: marketingViewOf(params.get('view'), access), scope: marketingScopeOf(params.get('scope')) };
}

/** Writes the location back; the lists and records in use leave the URL bare. */
function writeLocation(next: MarketingLocation): void {
    const url = new URL(window.location.href);
    if (next.view !== 'lists') url.searchParams.set('view', next.view);
    else url.searchParams.delete('view');
    if (next.scope !== 'current') url.searchParams.set('scope', next.scope);
    else url.searchParams.delete('scope');
    url.searchParams.delete('campaign');
    window.history.replaceState(window.history.state, '', url.toString());
}

/** The page the server read, when it is for this view; otherwise nothing, so the view reads its own. */
export function firstPageFor<T>(initial: MarketingFirstPage, initialPath: string, view: MarketingView): { path: string; page: CrmPage<T> } {
    if (initial.view !== view) return { path: '', page: { items: [], nextCursor: null } };
    return { path: initialPath, page: { items: initial.items as unknown as T[], nextCursor: initial.nextCursor } };
}

export function MarketingClient({ initial, initialPath, initialLocation, access, liftsSuppressions }: Props) {
    const t = useCrmT();
    const [location, setLocation] = useState<MarketingLocation>(initialLocation);
    const views = marketingViewsFor(access);

    useEffect(() => {
        const sync = () => setLocation(readLocation(access));
        window.addEventListener('popstate', sync);
        return () => window.removeEventListener('popstate', sync);
    }, [access]);
    const go = useCallback((next: MarketingLocation) => {
        writeLocation(next);
        setLocation(next);
    }, []);

    const switches = (
        <div className="flex flex-wrap items-center gap-default">
            {views.length > 1 && (
                <ToggleGroup
                    size="sm"
                    ariaLabel={t('crm.marketing.view.label')}
                    selected={location.view}
                    selectAction={(value) => go({ view: marketingViewOf(value, access), scope: 'current' })}
                    options={views.map((value) => ({ value, id: `crm-marketing-view-${value}`, label: t(`crm.marketing.view.${value}`) }))}
                />
            )}
            <ToggleGroup
                size="sm"
                ariaLabel={t('crm.marketing.scope.label')}
                selected={location.scope}
                selectAction={(value) => go({ ...location, scope: marketingScopeOf(value) })}
                options={MARKETING_SCOPES.map((value) => ({
                    value,
                    id: `crm-marketing-scope-${value}`,
                    label: t(`crm.marketing.scope.${location.view === 'suppressions' ? 'stops' : 'records'}.${value}`),
                }))}
            />
        </div>
    );
    const hold = <DispatchHoldBanner idPrefix="crm-marketing-hold" />;

    if (location.view === 'campaigns') {
        return (
            <CampaignsView
                scope={location.scope}
                initial={firstPageFor<CampaignWire>(initial, initialPath, 'campaigns')}
                switches={switches}
                hold={hold}
                creates={access.marketer}
            />
        );
    }
    if (location.view === 'suppressions') {
        return (
            <SuppressionsView
                scope={location.scope}
                initial={firstPageFor<SuppressionWire>(initial, initialPath, 'suppressions')}
                switches={switches}
                hold={hold}
                liftsSuppressions={liftsSuppressions}
            />
        );
    }
    return <ListsView scope={location.scope} initial={firstPageFor<MarketingListWire>(initial, initialPath, 'lists')} switches={switches} hold={hold} />;
}
