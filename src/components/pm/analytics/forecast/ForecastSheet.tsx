'use client';

/**
 * A forecast in full, in a sheet (Islestone module A23c; Islestone's
 * `components/analytics/forecast/ForecastSection.tsx`, sub-phase 3.6c, same
 * licensor; its owner decision 324). Read only while it is open.
 */
import { useTranslations } from 'next-intl';

import type { WorkItemListFilters } from '@/components/pm/work-items/data/list-filters';
import { Sheet } from '@/components/ui/sheet';

import { ForecastPanel } from './ForecastPanel';
import type { ForecastChoices } from './use-forecast';

export interface ForecastSheetProps {
    open: boolean;
    onClose: () => void;
    filters: WorkItemListFilters;
    choices: ForecastChoices;
    onChoices: (next: ForecastChoices) => void;
}

export function ForecastSheet({ open, onClose, filters, choices, onChoices }: ForecastSheetProps) {
    const t = useTranslations('modules.pm.analytics.forecast');
    return (
        <Sheet
            open={open}
            onOpenChange={(next: boolean) => {
                if (!next) onClose();
            }}
            title={t('title')}
            size="lg"
        >
            <Sheet.Header title={t('title')} />
            <Sheet.Body>
                <div data-testid="pm-forecast-sheet">{open && <ForecastPanel filters={filters} choices={choices} onChoices={onChoices} detailed />}</div>
            </Sheet.Body>
        </Sheet>
    );
}
