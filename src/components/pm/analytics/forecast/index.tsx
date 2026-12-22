'use client';

/**
 * What the module's pages show of a forecast (Islestone module A23c;
 * Islestone's `components/analytics/forecast/ForecastSection.tsx`, sub-phase
 * 3.6c, same licensor; its owner decision 324): the Forecast section of a
 * milestone's, a project's, a cycle's, a goal's and an initiative's page, and
 * the list's Forecast action, which opens the sheet for the current filters.
 * A page offers either only to a reader it asked `mayViewAnalytics` on the
 * server; the components never ask a role or a key.
 *
 * Both load on their own (`next/dynamic`), the action's sheet when it is
 * first opened, so no page's first load grows by the forecast.
 */
import dynamic from 'next/dynamic';
import { useTranslations } from 'next-intl';
import { useState } from 'react';

import type { WorkItemListFilters } from '@/components/pm/work-items/data/list-filters';
import { Button } from '@/components/ui/button';

import type { ForecastChoices } from './use-forecast';

export const ForecastSection = dynamic(() => import('./ForecastSection').then((m) => m.ForecastSection), { ssr: false });
const ForecastSheet = dynamic(() => import('./ForecastSheet').then((m) => m.ForecastSheet), { ssr: false });

/** The list's Forecast action: the sheet for the current filters. */
export function ForecastAction({ filters }: { filters: WorkItemListFilters }) {
    const t = useTranslations('modules.pm.analytics.forecast');
    const [choices, setChoices] = useState<ForecastChoices>({});
    // Asked for once, the sheet stays mounted, so it closes as every other sheet does.
    const [asked, setAsked] = useState(false);
    const [open, setOpen] = useState(false);
    return (
        <>
            <Button
                id="pm-forecast-btn"
                variant="secondary"
                text={t('open')}
                onClick={() => {
                    setAsked(true);
                    setOpen(true);
                }}
            />
            {asked && <ForecastSheet open={open} onClose={() => setOpen(false)} filters={filters} choices={choices} onChoices={setChoices} />}
        </>
    );
}
