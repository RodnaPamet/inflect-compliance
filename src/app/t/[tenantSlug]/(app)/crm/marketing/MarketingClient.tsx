'use client';

/**
 * CRM marketing's hub (Inflect Business P09.1b): a marketer's lists and draft
 * campaigns, and the suppression list, one view at a time. The view, its
 * scope (in use or archived; for stops, in force or every fact) and the open
 * campaign live in the URL, written with `replaceState`, so a reload or a
 * shared link opens the same thing.
 *
 * A person who reads only the suppression list (a sales manager who is not a
 * marketer) sees that view alone, without the switch.
 */
import { useCallback, useEffect, useState } from 'react';
import { ToggleGroup } from '@/components/ui/toggle-group';
import type { CrmPage } from '../_shared/crm-ui';
import { useCrmT } from '../_shared/use-crm-ui';
import { CampaignsView } from './CampaignsView';
import { ListsView } from './ListsView';
import { SuppressionsView } from './SuppressionsView';
import {
    MARKETING_SCOPES,
    MARKETING_VIEWS,
    marketingRecordIdOf,
    marketingScopeOf,
    marketingViewOf,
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
    /** The campaign open in its sheet (campaigns view only). */
    campaign: string | null;
}

interface Props {
    initial: MarketingFirstPage;
    /** The API path the server read `initial` with. */
    initialPath: string;
    initialLocation: MarketingLocation;
    /** Holds `crm.campaigns_manage` in person: sees lists and campaigns. */
    marketer: boolean;
    /** Holds `crm.team_manage` in person: may lift a stop. */
    liftsSuppressions: boolean;
}

function readLocation(marketer: boolean): MarketingLocation {
    const params = new URLSearchParams(window.location.search);
    const view = marketingViewOf(params.get('view'), marketer);
    return {
        view,
        scope: marketingScopeOf(params.get('scope')),
        campaign: view === 'campaigns' ? marketingRecordIdOf(params.get('campaign')) : null,
    };
}

/** Writes the location back; the lists, records in use and no open campaign leave the URL bare. */
function writeLocation(next: MarketingLocation): void {
    const url = new URL(window.location.href);
    if (next.view !== 'lists') url.searchParams.set('view', next.view);
    else url.searchParams.delete('view');
    if (next.scope !== 'current') url.searchParams.set('scope', next.scope);
    else url.searchParams.delete('scope');
    if (next.campaign) url.searchParams.set('campaign', next.campaign);
    else url.searchParams.delete('campaign');
    window.history.replaceState(window.history.state, '', url.toString());
}

/** The page the server read, when it is for this view; otherwise nothing, so the view reads its own. */
export function firstPageFor<T>(initial: MarketingFirstPage, initialPath: string, view: MarketingView): { path: string; page: CrmPage<T> } {
    if (initial.view !== view) return { path: '', page: { items: [], nextCursor: null } };
    return { path: initialPath, page: { items: initial.items as unknown as T[], nextCursor: initial.nextCursor } };
}

export function MarketingClient({ initial, initialPath, initialLocation, marketer, liftsSuppressions }: Props) {
    const t = useCrmT();
    const [location, setLocation] = useState<MarketingLocation>(initialLocation);

    useEffect(() => {
        const sync = () => setLocation(readLocation(marketer));
        window.addEventListener('popstate', sync);
        return () => window.removeEventListener('popstate', sync);
    }, [marketer]);
    const go = useCallback((next: MarketingLocation) => {
        writeLocation(next);
        setLocation(next);
    }, []);

    const switches = (
        <div className="flex flex-wrap items-center gap-default">
            {marketer && (
                <ToggleGroup
                    size="sm"
                    ariaLabel={t('crm.marketing.view.label')}
                    selected={location.view}
                    selectAction={(value) => go({ view: marketingViewOf(value, marketer), scope: 'current', campaign: null })}
                    options={MARKETING_VIEWS.map((value) => ({ value, id: `crm-marketing-view-${value}`, label: t(`crm.marketing.view.${value}`) }))}
                />
            )}
            <ToggleGroup
                size="sm"
                ariaLabel={t('crm.marketing.scope.label')}
                selected={location.scope}
                selectAction={(value) => go({ ...location, scope: marketingScopeOf(value), campaign: null })}
                options={MARKETING_SCOPES.map((value) => ({
                    value,
                    id: `crm-marketing-scope-${value}`,
                    label: t(`crm.marketing.scope.${location.view === 'suppressions' ? 'stops' : 'records'}.${value}`),
                }))}
            />
        </div>
    );

    if (location.view === 'campaigns') {
        return (
            <CampaignsView
                scope={location.scope}
                initial={firstPageFor<CampaignWire>(initial, initialPath, 'campaigns')}
                switches={switches}
                openCampaign={location.campaign}
                onOpenCampaign={(campaign) => go({ ...location, campaign })}
            />
        );
    }
    if (location.view === 'suppressions') {
        return (
            <SuppressionsView
                scope={location.scope}
                initial={firstPageFor<SuppressionWire>(initial, initialPath, 'suppressions')}
                switches={switches}
                liftsSuppressions={liftsSuppressions}
            />
        );
    }
    return <ListsView scope={location.scope} initial={firstPageFor<MarketingListWire>(initial, initialPath, 'lists')} switches={switches} />;
}
