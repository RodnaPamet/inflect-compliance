'use client';

/**
 * The Forecast section of a scope's page (Islestone module A23c; Islestone's
 * `components/analytics/forecast/ForecastSection.tsx`, sub-phase 3.6c, same
 * licensor; its owner decision 324): the forecast of the scope's open items,
 * with "Details" opening the sheet. The person's choices (history, share,
 * basis) live here, so the summary and the sheet show one forecast.
 * `compact` keeps it to one line, for a page whose board or timeline needs
 * the height.
 */
import { useTranslations } from 'next-intl';
import { useId, useState } from 'react';

import { Heading } from '@inflect/ui/components/ui/typography';
import type { WorkItemListFilters } from '@/components/pm/work-items/data/list-filters';
import { Button } from '@/components/ui/button';

import { ForecastPanel } from './ForecastPanel';
import { ForecastSheet } from './ForecastSheet';
import type { ForecastChoices } from './use-forecast';

export function ForecastSection({ filters, compact = false }: { filters: WorkItemListFilters; compact?: boolean }) {
    const t = useTranslations('modules.pm.analytics.forecast');
    const id = useId();
    const [choices, setChoices] = useState<ForecastChoices>({});
    const [open, setOpen] = useState(false);
    // Once the details have been looked at, the summary behind them is the same read, so each choice asks once.
    const [looked, setLooked] = useState(false);
    const showDetails = () => {
        setLooked(true);
        setOpen(true);
    };
    return (
        <section
            aria-labelledby={`${id}-title`}
            className={`rounded-lg border border-border-subtle ${compact ? 'flex flex-wrap items-center gap-default px-4 py-2' : 'space-y-tight p-4'}`}
            data-testid="pm-forecast-section"
        >
            <div className={compact ? 'contents' : 'flex flex-wrap items-center justify-between gap-tight'}>
                <Heading level={3} as="h2" id={`${id}-title`}>
                    {t('title')}
                </Heading>
                {!compact && <Button variant="ghost" size="sm" text={t('details')} onClick={showDetails} />}
            </div>
            <ForecastPanel filters={filters} choices={choices} onChoices={setChoices} compact={compact} record={looked} />
            {compact && <Button variant="ghost" size="sm" text={t('details')} onClick={showDetails} />}
            <ForecastSheet open={open} onClose={() => setOpen(false)} filters={filters} choices={choices} onChoices={setChoices} />
        </section>
    );
}
